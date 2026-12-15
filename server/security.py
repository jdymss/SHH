"""安全核心模块：Argon2id 密码哈希、双令牌签发与验证、限流、反爬虫与探测路径封禁。"""

from __future__ import annotations

import ipaddress
import time
import uuid
from collections import defaultdict, deque
from threading import Lock
from typing import Any

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError

# 使用 Argon2id 默认高安全参数（内置随机盐）
_PH = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=2, hash_len=32, salt_len=16)

# 公网常见爬虫与漏洞扫描器 UA 关键字（小写匹配）
BLOCKED_UA_TOKENS = (
    "censysinspect",
    "shodan",
    "zgrab",
    "nuclei",
    "sqlmap",
    "gptbot",
    "bytespider",
    "scrapy",
    "nikto",
    "nmap",
    "masscan",
    "dirbuster",
    "gobuster",
)

# 典型漏洞探测路径前缀/关键字
PROBE_PATH_PREFIXES = (
    "/.env",
    "/.git",
    "/wp-admin",
    "/wp-login",
    "/phpmyadmin",
    "/get_webdavinfo.asp",
    "/cgi-bin",
    "/actuator",
    "/solr",
)
PROBE_EXTENSIONS = (".php", ".asp", ".aspx", ".jsp", ".cgi")


def hash_password(password: str) -> str:
    """使用 Argon2id 对明文密码进行单向加盐哈希。"""
    return _PH.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    """校验明文密码与 Argon2id 哈希是否匹配。"""
    try:
        return _PH.verify(password_hash, password)
    except (VerifyMismatchError, Exception):
        return False


def create_token_pair(
    *,
    user_id: int,
    username: str,
    device_version: int,
    secret: str,
    access_expire_minutes: int,
    refresh_expire_days: int,
) -> dict[str, Any]:
    """签发 AccessToken 与 RefreshToken（含 jti 与设备版本标记）。"""
    now = int(time.time())
    access_exp = now + access_expire_minutes * 60
    refresh_exp = now + refresh_expire_days * 86400
    access_jti = uuid.uuid4().hex
    refresh_jti = uuid.uuid4().hex

    access_payload = {
        "sub": str(user_id),
        "usr": username,
        "dv": device_version,
        "typ": "access",
        "jti": access_jti,
        "iat": now,
        "exp": access_exp,
    }
    refresh_payload = {
        "sub": str(user_id),
        "usr": username,
        "dv": device_version,
        "typ": "refresh",
        "jti": refresh_jti,
        "iat": now,
        "exp": refresh_exp,
    }
    return {
        "access_token": jwt.encode(access_payload, secret, algorithm="HS256"),
        "refresh_token": jwt.encode(refresh_payload, secret, algorithm="HS256"),
        "access_expires_at": access_exp,
        "refresh_expires_at": refresh_exp,
        "refresh_jti": refresh_jti,
    }


def decode_token(token: str, secret: str, expected_type: str) -> dict[str, Any] | None:
    """解码并校验令牌签名、有效期与令牌类型。"""
    try:
        payload = jwt.decode(token, secret, algorithms=["HS256"])
    except jwt.PyJWTError:
        return None
    if payload.get("typ") != expected_type:
        return None
    if "sub" not in payload or "jti" not in payload or "dv" not in payload:
        return None
    return payload


def is_trusted_internal_ip(ip: str) -> bool:
    """判断是否为本地回环或可信内网 IP，避免误伤本地测试与内网服务。"""
    if not ip or ip == "testclient":
        return False
    try:
        addr = ipaddress.ip_address(ip)
        return addr.is_loopback or addr.is_private
    except ValueError:
        return False


def is_scanner_ua(user_agent: str) -> bool:
    """拦截空 UA 或已知扫描器/爬虫 UA。"""
    ua = (user_agent or "").strip().lower()
    if not ua:
        return True
    return any(tok in ua for tok in BLOCKED_UA_TOKENS)


def is_probe_path(path: str) -> bool:
    """判断请求路径是否为常见漏洞探针路径。"""
    p = (path or "").lower()
    if any(p == prefix or p.startswith(prefix + "/") or p.startswith(prefix + "?") for prefix in PROBE_PATH_PREFIXES):
        return True
    return any(p.endswith(ext) for ext in PROBE_EXTENSIONS)


class SecurityGuard:
    """内存态高频限流器与探测 IP 黑名单管理器。"""

    def __init__(self) -> None:
        self._lock = Lock()
        self._rate_buckets: dict[str, deque[float]] = defaultdict(deque)
        self._banned_ips: dict[str, float] = {}

    def check_rate_limit(self, key: str, window_sec: int, max_requests: int) -> bool:
        """滑动窗口限流：允许返回 True，超限返回 False。"""
        now = time.monotonic()
        with self._lock:
            bucket = self._rate_buckets[key]
            cutoff = now - window_sec
            while bucket and bucket[0] < cutoff:
                bucket.popleft()
            if len(bucket) >= max_requests:
                return False
            bucket.append(now)
            return True

    def ban_ip(self, ip: str, ban_minutes: int) -> None:
        if not ip:
            return
        until = time.time() + ban_minutes * 60
        with self._lock:
            self._banned_ips[ip] = until

    def is_ip_banned(self, ip: str) -> bool:
        if not ip:
            return False
        now = time.time()
        with self._lock:
            until = self._banned_ips.get(ip)
            if until is None:
                return False
            if now >= until:
                del self._banned_ips[ip]
                return False
            return True
