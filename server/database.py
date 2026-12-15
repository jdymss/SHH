"""SQLite 数据访问层（WAL 模式，线程安全，零明文存储业务密码）。"""

from __future__ import annotations

import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator


class Database:
    """轻量级 SQLite 封装，管理用户账号、RefreshToken 黑名单、设备版本及加密配置库。"""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.db_path), timeout=15.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _init_schema(self) -> None:
        with self.connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    username TEXT NOT NULL UNIQUE,
                    password_hash TEXT NOT NULL,
                    device_version INTEGER NOT NULL DEFAULT 1,
                    failed_attempts INTEGER NOT NULL DEFAULT 0,
                    locked_until INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS revoked_tokens (
                    jti TEXT PRIMARY KEY,
                    expires_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS vaults (
                    user_id INTEGER PRIMARY KEY,
                    version INTEGER NOT NULL DEFAULT 0,
                    cipher_blob TEXT NOT NULL,
                    salt TEXT NOT NULL,
                    nonce TEXT NOT NULL,
                    updated_at INTEGER NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_revoked_exp ON revoked_tokens(expires_at);
                """
            )

    def create_user(self, username: str, password_hash: str) -> int:
        now = int(time.time())
        with self.connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO users (username, password_hash, device_version, failed_attempts, locked_until, created_at, updated_at)
                VALUES (?, ?, 1, 0, 0, ?, ?)
                """,
                (username, password_hash, now, now),
            )
            return int(cur.lastrowid)

    def get_user_by_username(self, username: str) -> dict | None:
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
            return dict(row) if row else None

    def get_user_by_id(self, user_id: int) -> dict | None:
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            return dict(row) if row else None

    def record_login_failure(self, user_id: int, fail_limit: int, lock_seconds: int) -> tuple[int, int]:
        now = int(time.time())
        with self.connect() as conn:
            row = conn.execute("SELECT failed_attempts FROM users WHERE id = ?", (user_id,)).fetchone()
            attempts = (int(row["failed_attempts"]) + 1) if row else 1
            locked_until = now + lock_seconds if attempts >= fail_limit else 0
            conn.execute(
                "UPDATE users SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?",
                (attempts, locked_until, now, user_id),
            )
            return attempts, locked_until

    def reset_login_success(self, user_id: int, bump_device: bool = False) -> int:
        now = int(time.time())
        with self.connect() as conn:
            if bump_device:
                conn.execute(
                    """
                    UPDATE users
                    SET failed_attempts = 0, locked_until = 0, device_version = device_version + 1, updated_at = ?
                    WHERE id = ?
                    """,
                    (now, user_id),
                )
            else:
                conn.execute(
                    "UPDATE users SET failed_attempts = 0, locked_until = 0, updated_at = ? WHERE id = ?",
                    (now, user_id),
                )
            row = conn.execute("SELECT device_version FROM users WHERE id = ?", (user_id,)).fetchone()
            return int(row["device_version"])

    def bump_device_version(self, user_id: int) -> int:
        """踢下线/注销全部设备时递增设备版本号，使旧令牌立即失效。"""
        now = int(time.time())
        with self.connect() as conn:
            conn.execute(
                "UPDATE users SET device_version = device_version + 1, updated_at = ? WHERE id = ?",
                (now, user_id),
            )
            row = conn.execute("SELECT device_version FROM users WHERE id = ?", (user_id,)).fetchone()
            return int(row["device_version"])

    def update_password_hash(self, user_id: int, new_hash: str) -> int:
        now = int(time.time())
        with self.connect() as conn:
            conn.execute(
                """
                UPDATE users
                SET password_hash = ?, device_version = device_version + 1, updated_at = ?
                WHERE id = ?
                """,
                (new_hash, now, user_id),
            )
            row = conn.execute("SELECT device_version FROM users WHERE id = ?", (user_id,)).fetchone()
            return int(row["device_version"])

    def revoke_token(self, jti: str, expires_at: int) -> None:
        now = int(time.time())
        with self.connect() as conn:
            # 顺带清理已过期的黑名单记录，避免无限膨胀
            conn.execute("DELETE FROM revoked_tokens WHERE expires_at < ?", (now,))
            conn.execute(
                "INSERT OR IGNORE INTO revoked_tokens (jti, expires_at) VALUES (?, ?)",
                (jti, expires_at),
            )

    def is_token_revoked(self, jti: str) -> bool:
        with self.connect() as conn:
            row = conn.execute("SELECT 1 FROM revoked_tokens WHERE jti = ?", (jti,)).fetchone()
            return row is not None

    def get_vault(self, user_id: int) -> dict | None:
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM vaults WHERE user_id = ?", (user_id,)).fetchone()
            return dict(row) if row else None

    def upsert_vault(self, user_id: int, expected_version: int, cipher_blob: str, salt: str, nonce: str) -> tuple[bool, dict]:
        """乐观锁更新加密配置库，防止多设备覆盖冲突。"""
        now = int(time.time())
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM vaults WHERE user_id = ?", (user_id,)).fetchone()
            current_version = int(row["version"]) if row else 0
            if expected_version != current_version:
                return False, dict(row) if row else {"version": 0, "updated_at": 0}
            new_version = current_version + 1
            conn.execute(
                """
                INSERT INTO vaults (user_id, version, cipher_blob, salt, nonce, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    version = excluded.version,
                    cipher_blob = excluded.cipher_blob,
                    salt = excluded.salt,
                    nonce = excluded.nonce,
                    updated_at = excluded.updated_at
                """,
                (user_id, new_version, cipher_blob, salt, nonce, now),
            )
            return True, {"version": new_version, "updated_at": now}
