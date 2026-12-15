"""LinuxSSH 云端同步后端安全与业务自动化测试。"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

SERVER_DIR = Path(__file__).resolve().parents[1]
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

from app import create_app
from config import Settings


@pytest.fixture()
def client(tmp_path: Path) -> TestClient:
    cfg = Settings(
        env="testing",
        host="127.0.0.1",
        port=18720,
        db_path=tmp_path / "test_sync.db",
        jwt_secret="test-secret-at-least-32-characters-long-123456",
        access_expire_minutes=15,
        refresh_expire_days=30,
        login_fail_limit=5,
        lock_minutes=10,
        rate_limit_window_sec=60,
        rate_limit_max=20,
        probe_ban_minutes=30,
        cors_origins=["http://localhost:5173"],
    )
    app = create_app(cfg)
    return TestClient(app)


def test_robots_and_anti_scanner(client: TestClient) -> None:
    # 1. robots.txt 正常返回禁用爬虫规则
    r_robots = client.get("/robots.txt", headers={"User-Agent": "Mozilla/5.0"})
    assert r_robots.status_code == 200
    assert "Disallow: /" in r_robots.text

    # 2. 首页包含防索引 meta 与 X-Robots-Tag
    r_home = client.get("/", headers={"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X)"})
    assert r_home.status_code == 200
    assert "noindex, nofollow, noarchive" in r_home.text
    assert r_home.headers.get("x-robots-tag") == "noindex, nofollow, noarchive"

    # 3. 拦截常见扫描器 UA 与空 UA
    for ua in ["CensysInspect/1.1", "Shodan", "Nuclei - Open-source", "sqlmap/1.7", ""]:
        r_bad = client.get("/api/health", headers={"User-Agent": ua})
        assert r_bad.status_code == 403

    # 4. 探测路径封禁（命中后同一公网 IP 持续拦截）
    pub_headers = {"User-Agent": "Mozilla/5.0", "X-Forwarded-For": "8.8.8.8"}
    r_probe = client.get("/.env", headers=pub_headers)
    assert r_probe.status_code == 403
    r_after = client.get("/api/health", headers=pub_headers)
    assert r_after.status_code == 403


def test_auth_argon2_refresh_logout_and_lockout(client: TestClient) -> None:
    ua = {"User-Agent": "LinuxSSH-Desktop/0.4.5", "X-Forwarded-For": "198.51.100.10"}

    # 未登录访问鉴权接口应被拦截
    assert client.get("/api/auth/me", headers=ua).status_code == 401
    assert client.get("/api/vault", headers=ua).status_code == 401

    # 注册账号
    r_reg = client.post(
        "/api/auth/register",
        json={"username": "alice_dev", "password": "StrongPassword!123"},
        headers=ua,
    )
    assert r_reg.status_code == 200
    data = r_reg.json()
    access1 = data["access_token"]
    refresh1 = data["refresh_token"]

    # 静默续期（RefreshToken 轮转）
    r_ref = client.post("/api/auth/refresh", json={"refresh_token": refresh1}, headers=ua)
    assert r_ref.status_code == 200
    ref_data = r_ref.json()
    refresh2 = ref_data["refresh_token"]
    access2 = ref_data["access_token"]
    assert refresh2 != refresh1

    # 旧 RefreshToken 已被吊销，不可复用
    r_reuse = client.post("/api/auth/refresh", json={"refresh_token": refresh1}, headers=ua)
    assert r_reuse.status_code == 401

    # 上传加密 Vault 并校验乐观锁
    r_push1 = client.put(
        "/api/vault",
        json={"expected_version": 0, "cipher_blob": "YmFzZTY0LWNpcGhlcg==", "salt": "c2FsdDEyMzQ=", "nonce": "bm9uY2UxMjM0"},
        headers={**ua, "Authorization": f"Bearer {access2}"},
    )
    assert r_push1.status_code == 200
    assert r_push1.json()["version"] == 1

    # 用过期版本号推送应返回 409 冲突
    r_conflict = client.put(
        "/api/vault",
        json={"expected_version": 0, "cipher_blob": "Y29uZmxpY3Q=", "salt": "c2FsdDEyMzQ=", "nonce": "bm9uY2UxMjM0"},
        headers={**ua, "Authorization": f"Bearer {access2}"},
    )
    assert r_conflict.status_code == 409

    # 拉取密文确认一致
    r_pull = client.get("/api/vault", headers={**ua, "Authorization": f"Bearer {access2}"})
    assert r_pull.status_code == 200
    assert r_pull.json()["version"] == 1
    assert r_pull.json()["cipher_blob"] == "YmFzZTY0LWNpcGhlcg=="

    # 注销全部设备（递增 device_version）
    r_out = client.post(
        "/api/auth/logout",
        json={"refresh_token": refresh2, "all_devices": True},
        headers={**ua, "Authorization": f"Bearer {access2}"},
    )
    assert r_out.status_code == 200
    # 原 AccessToken 立即失效
    assert client.get("/api/auth/me", headers={**ua, "Authorization": f"Bearer {access2}"}).status_code == 401
    assert access1 != access2

    # 连续 5 次密码错误锁定账号
    for i in range(4):
        r_bad = client.post(
            "/api/auth/login",
            json={"username": "alice_dev", "password": f"wrong_{i}"},
            headers=ua,
        )
        assert r_bad.status_code == 401
    r_lock = client.post(
        "/api/auth/login",
        json={"username": "alice_dev", "password": "wrong_5"},
        headers=ua,
    )
    assert r_lock.status_code == 423
