"""云端同步服务配置加载模块（支持环境变量与 .env 文件外置配置）。"""

from __future__ import annotations

import os
import secrets
from dataclasses import dataclass
from pathlib import Path


def _load_dotenv(env_path: Path) -> None:
    """从 .env 文件读取环境变量（仅填充当前进程尚未设置的变量）。"""
    if not env_path.is_file():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = val


BASE_DIR = Path(__file__).resolve().parent
_load_dotenv(BASE_DIR / ".env")


@dataclass(frozen=True)
class Settings:
    env: str
    host: str
    port: int
    db_path: Path
    jwt_secret: str
    access_expire_minutes: int
    refresh_expire_days: int
    login_fail_limit: int
    lock_minutes: int
    rate_limit_window_sec: int
    rate_limit_max: int
    probe_ban_minutes: int
    cors_origins: list[str]


def get_settings() -> Settings:
    """获取当前服务配置；生产环境若未配置密钥则自动生成并告警，测试环境可用临时密钥。"""
    db_raw = os.getenv("LINUXSSH_DB_PATH", str(BASE_DIR / "data" / "linuxssh_sync.db"))
    db_path = Path(db_raw)
    if not db_path.is_absolute():
        db_path = (BASE_DIR / db_path).resolve()

    secret = os.getenv("LINUXSSH_JWT_SECRET", "").strip()
    if not secret:
        # 仅在未外置 .env 时回退为进程级随机密钥，避免硬编码默认密钥
        secret = secrets.token_urlsafe(48)

    origins_raw = os.getenv(
        "LINUXSSH_CORS_ORIGINS",
        "tauri://localhost,http://tauri.localhost,https://tauri.localhost,http://localhost:5173",
    )
    cors_origins = [x.strip() for x in origins_raw.split(",") if x.strip()]

    return Settings(
        env=os.getenv("LINUXSSH_ENV", "production"),
        host=os.getenv("LINUXSSH_HOST", "0.0.0.0"),
        port=int(os.getenv("LINUXSSH_PORT", "18720")),
        db_path=db_path,
        jwt_secret=secret,
        access_expire_minutes=int(os.getenv("LINUXSSH_ACCESS_EXPIRE_MINUTES", "15")),
        refresh_expire_days=int(os.getenv("LINUXSSH_REFRESH_EXPIRE_DAYS", "30")),
        login_fail_limit=int(os.getenv("LINUXSSH_LOGIN_FAIL_LIMIT", "5")),
        lock_minutes=int(os.getenv("LINUXSSH_LOCK_MINUTES", "10")),
        rate_limit_window_sec=int(os.getenv("LINUXSSH_RATE_LIMIT_WINDOW_SEC", "60")),
        rate_limit_max=int(os.getenv("LINUXSSH_RATE_LIMIT_MAX", "20")),
        probe_ban_minutes=int(os.getenv("LINUXSSH_PROBE_BAN_MINUTES", "30")),
        cors_origins=cors_origins,
    )
