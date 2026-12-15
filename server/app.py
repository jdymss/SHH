"""LinuxSSH 云端账号与端到端加密配置同步服务。"""

from __future__ import annotations

import re
import time
from typing import Annotated

from fastapi import Depends, FastAPI, Header, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse
from pydantic import BaseModel, Field

from config import Settings, get_settings
from database import Database
from security import (
    SecurityGuard,
    create_token_pair,
    decode_token,
    hash_password,
    is_probe_path,
    is_scanner_ua,
    is_trusted_internal_ip,
    verify_password,
)

USERNAME_RE = re.compile(r"^[a-zA-Z0-9_.\-@]{3,64}$")


class RegisterReq(BaseModel):
    username: str = Field(..., min_length=3, max_length=64)
    password: str = Field(..., min_length=8, max_length=128)


class LoginReq(BaseModel):
    username: str = Field(..., min_length=3, max_length=64)
    password: str = Field(..., min_length=1, max_length=128)
    single_session: bool = False


class RefreshReq(BaseModel):
    refresh_token: str = Field(..., min_length=16)


class LogoutReq(BaseModel):
    refresh_token: str | None = None
    all_devices: bool = False


class ChangePasswordReq(BaseModel):
    old_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=8, max_length=128)


class VaultPushReq(BaseModel):
    expected_version: int = Field(..., ge=0)
    cipher_blob: str = Field(..., min_length=1, max_length=8_388_608)
    salt: str = Field(..., min_length=8, max_length=256)
    nonce: str = Field(..., min_length=8, max_length=256)


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    if forwarded:
        return forwarded
    return request.client.host if request.client else "unknown"


def create_app(custom_settings: Settings | None = None) -> FastAPI:
    cfg = custom_settings or get_settings()
    db = Database(cfg.db_path)
    guard = SecurityGuard()

    app = FastAPI(
        title="LinuxSSH 云端同步服务",
        version="0.4.5",
        docs_url=None if cfg.env == "production" else "/docs",
        redoc_url=None,
        openapi_url=None if cfg.env == "production" else "/openapi.json",
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )

    @app.middleware("http")
    async def anti_scan_and_headers(request: Request, call_next):
        ip = _client_ip(request)
        path = request.url.path
        ua = request.headers.get("user-agent", "")

        # 放行本地/内网可信请求；公网请求执行探测封禁与扫描器 UA 拦截
        trusted = is_trusted_internal_ip(ip)
        if not trusted:
            if guard.is_ip_banned(ip):
                return JSONResponse(status_code=403, content={"detail": "请求已被安全策略拦截"})
            if is_probe_path(path):
                guard.ban_ip(ip, cfg.probe_ban_minutes)
                return JSONResponse(status_code=403, content={"detail": "请求已被安全策略拦截"})
            if path != "/robots.txt" and is_scanner_ua(ua):
                return JSONResponse(status_code=403, content={"detail": "请求已被安全策略拦截"})

        response = await call_next(request)
        response.headers["X-Robots-Tag"] = "noindex, nofollow, noarchive"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    def _auth_user(authorization: Annotated[str | None, Header()] = None) -> tuple[dict, dict]:
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="未登录或登录凭证无效")
        token = authorization[7:].strip()
        payload = decode_token(token, cfg.jwt_secret, expected_type="access")
        if not payload:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="登录凭证已过期或无效")
        user = db.get_user_by_id(int(payload["sub"]))
        if not user:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="账号不存在或已失效")
        if int(payload["dv"]) != int(user["device_version"]):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="当前设备会话已失效，请重新登录")
        return user, payload

    @app.get("/robots.txt", response_class=PlainTextResponse)
    async def robots_txt() -> str:
        return "User-agent: *\nDisallow: /\n"

    @app.get("/", response_class=HTMLResponse)
    async def index() -> str:
        return (
            "<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'>"
            "<meta name='robots' content='noindex, nofollow, noarchive' />"
            "<title>LinuxSSH 云端同步服务</title></head>"
            "<body><h3>LinuxSSH 云端同步服务运行中</h3></body></html>"
        )

    @app.get("/api/health")
    async def health() -> dict:
        return {"ok": True, "service": "linuxssh-sync", "time": int(time.time())}

    @app.post("/api/auth/register")
    async def register(req: RegisterReq, request: Request) -> dict:
        ip = _client_ip(request)
        username = req.username.strip()
        if not guard.check_rate_limit(f"reg:ip:{ip}", cfg.rate_limit_window_sec, cfg.rate_limit_max):
            raise HTTPException(status_code=429, detail="操作过于频繁，请稍后再试")
        if not USERNAME_RE.match(username):
            raise HTTPException(status_code=400, detail="账号仅支持 3-64 位字母、数字或 _ . - @")
        if db.get_user_by_username(username):
            raise HTTPException(status_code=409, detail="该账号已被注册")

        pw_hash = hash_password(req.password)
        user_id = db.create_user(username, pw_hash)
        tokens = create_token_pair(
            user_id=user_id,
            username=username,
            device_version=1,
            secret=cfg.jwt_secret,
            access_expire_minutes=cfg.access_expire_minutes,
            refresh_expire_days=cfg.refresh_expire_days,
        )
        return {
            "user": {"id": user_id, "username": username},
            "access_token": tokens["access_token"],
            "refresh_token": tokens["refresh_token"],
            "access_expires_at": tokens["access_expires_at"],
        }

    @app.post("/api/auth/login")
    async def login(req: LoginReq, request: Request) -> dict:
        ip = _client_ip(request)
        username = req.username.strip()

        # 账号 + IP 双维度限流
        if not guard.check_rate_limit(f"login:ip:{ip}", cfg.rate_limit_window_sec, cfg.rate_limit_max):
            raise HTTPException(status_code=429, detail="登录尝试过于频繁，请稍后再试")
        if not guard.check_rate_limit(f"login:usr:{username}", cfg.rate_limit_window_sec, cfg.rate_limit_max):
            raise HTTPException(status_code=429, detail="登录尝试过于频繁，请稍后再试")

        user = db.get_user_by_username(username)
        now = int(time.time())
        if user and int(user["locked_until"]) > now:
            raise HTTPException(status_code=423, detail="账号已暂时锁定，请 10 分钟后再试")

        if not user or not verify_password(req.password, user["password_hash"]):
            if user:
                _, locked_until = db.record_login_failure(user["id"], cfg.login_fail_limit, cfg.lock_minutes * 60)
                if locked_until > now:
                    raise HTTPException(status_code=423, detail="连续密码错误次数过多，账号已锁定 10 分钟")
            # 统一错误提示，避免暴露账号是否存在
            raise HTTPException(status_code=401, detail="账号或密码错误")

        dv = db.reset_login_success(user["id"], bump_device=req.single_session)
        tokens = create_token_pair(
            user_id=user["id"],
            username=user["username"],
            device_version=dv,
            secret=cfg.jwt_secret,
            access_expire_minutes=cfg.access_expire_minutes,
            refresh_expire_days=cfg.refresh_expire_days,
        )
        return {
            "user": {"id": user["id"], "username": user["username"]},
            "access_token": tokens["access_token"],
            "refresh_token": tokens["refresh_token"],
            "access_expires_at": tokens["access_expires_at"],
        }

    @app.post("/api/auth/refresh")
    async def refresh_token(req: RefreshReq, request: Request) -> dict:
        ip = _client_ip(request)
        if not guard.check_rate_limit(f"refresh:ip:{ip}", cfg.rate_limit_window_sec, cfg.rate_limit_max * 2):
            raise HTTPException(status_code=429, detail="请求过于频繁，请稍后再试")

        payload = decode_token(req.refresh_token, cfg.jwt_secret, expected_type="refresh")
        if not payload:
            raise HTTPException(status_code=401, detail="登录状态已过期，请重新登录")

        jti = str(payload["jti"])
        if db.is_token_revoked(jti):
            raise HTTPException(status_code=401, detail="登录状态已失效，请重新登录")

        user = db.get_user_by_id(int(payload["sub"]))
        if not user or int(payload["dv"]) != int(user["device_version"]):
            raise HTTPException(status_code=401, detail="当前设备登录已失效，请重新登录")

        # RefreshToken 轮转：吊销旧 RefreshToken，签发新双令牌
        db.revoke_token(jti, int(payload["exp"]))
        tokens = create_token_pair(
            user_id=user["id"],
            username=user["username"],
            device_version=int(user["device_version"]),
            secret=cfg.jwt_secret,
            access_expire_minutes=cfg.access_expire_minutes,
            refresh_expire_days=cfg.refresh_expire_days,
        )
        return {
            "user": {"id": user["id"], "username": user["username"]},
            "access_token": tokens["access_token"],
            "refresh_token": tokens["refresh_token"],
            "access_expires_at": tokens["access_expires_at"],
        }

    @app.post("/api/auth/logout")
    async def logout(req: LogoutReq, auth: tuple[dict, dict] = Depends(_auth_user)) -> dict:
        user, _ = auth
        if req.refresh_token:
            payload = decode_token(req.refresh_token, cfg.jwt_secret, expected_type="refresh")
            if payload and int(payload["sub"]) == int(user["id"]):
                db.revoke_token(str(payload["jti"]), int(payload["exp"]))
        if req.all_devices:
            db.bump_device_version(user["id"])
        return {"ok": True, "message": "已安全退出登录"}

    @app.post("/api/auth/password")
    async def change_password(req: ChangePasswordReq, auth: tuple[dict, dict] = Depends(_auth_user)) -> dict:
        user, _ = auth
        if not verify_password(req.old_password, user["password_hash"]):
            raise HTTPException(status_code=400, detail="原密码不正确")
        new_hash = hash_password(req.new_password)
        db.update_password_hash(user["id"], new_hash)
        return {"ok": True, "message": "账号密码已更新，请重新登录"}

    @app.get("/api/auth/me")
    async def me(auth: tuple[dict, dict] = Depends(_auth_user)) -> dict:
        user, _ = auth
        vault = db.get_vault(user["id"])
        return {
            "id": user["id"],
            "username": user["username"],
            "vault_version": int(vault["version"]) if vault else 0,
            "vault_updated_at": int(vault["updated_at"]) if vault else 0,
        }

    @app.get("/api/vault")
    async def pull_vault(auth: tuple[dict, dict] = Depends(_auth_user)) -> dict:
        user, _ = auth
        vault = db.get_vault(user["id"])
        if not vault:
            return {"version": 0, "cipher_blob": "", "salt": "", "nonce": "", "updated_at": 0}
        return {
            "version": int(vault["version"]),
            "cipher_blob": vault["cipher_blob"],
            "salt": vault["salt"],
            "nonce": vault["nonce"],
            "updated_at": int(vault["updated_at"]),
        }

    @app.put("/api/vault")
    async def push_vault(req: VaultPushReq, auth: tuple[dict, dict] = Depends(_auth_user)) -> dict:
        user, _ = auth
        ok, info = db.upsert_vault(
            user_id=user["id"],
            expected_version=req.expected_version,
            cipher_blob=req.cipher_blob,
            salt=req.salt,
            nonce=req.nonce,
        )
        if not ok:
            raise HTTPException(
                status_code=409,
                detail=f"云端配置存在更新版本（v{info['version']}），请先拉取合并后再上传",
            )
        return {"ok": True, "version": info["version"], "updated_at": info["updated_at"]}

    return app


app = create_app()

if __name__ == "__main__":
    import uvicorn

    s = get_settings()
    uvicorn.run("app:app", host=s.host, port=s.port, reload=False)
