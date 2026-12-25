"""Public deployment safeguards; local developer mode remains unchanged."""
import hashlib
import hmac
import os
import re
import secrets
import time
from datetime import datetime, timezone
from urllib.parse import urlsplit

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.orm import Session

PUBLIC_MODE = os.getenv("AFTERBADGE_PUBLIC_MODE") == "1"
PUBLIC_ORIGIN = os.getenv("AFTERBADGE_PUBLIC_ORIGIN", "").rstrip("/")
SESSION_SECRET = os.getenv("AFTERBADGE_SESSION_SECRET", "")
COOKIE_NAME = "__Host-afterbadge-session"
SESSION_SECONDS = 30 * 24 * 60 * 60
MAX_REVIEW_BODY = 16_384

# The shared counters are deliberately small for a free, public portfolio.
# Each tuple is (global per minute, global per UTC day, visitor per UTC day).
LIMITS = {
    "read": (180, 6000, 300),
    "catalog": (30, 500, 100),
    "sync": (8, 100, 20),
    "ai": (3, 20, 5),
    "review": (12, 200, 20),
}


def validate_public_config():
    if not PUBLIC_MODE:
        return
    parsed = urlsplit(PUBLIC_ORIGIN)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username or
            parsed.password or parsed.path or parsed.query or parsed.fragment):
        raise RuntimeError("AFTERBADGE_PUBLIC_ORIGIN must be one HTTPS origin.")
    if len(SESSION_SECRET.encode()) < 32:
        raise RuntimeError("Set a separate random AFTERBADGE_SESSION_SECRET (at least 32 bytes).")


def sign(payload: str) -> str:
    return hmac.new(SESSION_SECRET.encode(), payload.encode(), hashlib.sha256).hexdigest()


def valid_token(value: str | None) -> bool:
    if not value or not re.fullmatch(r"[A-Za-z0-9_-]{43}\.\d{10}\.[a-f0-9]{64}", value):
        return False
    payload, signature = value.rsplit(".", 1)
    expires = int(payload.rsplit(".", 1)[1])
    return int(time.time()) < expires and hmac.compare_digest(sign(payload), signature)


def new_token() -> str:
    payload = f"{secrets.token_urlsafe(32)}.{int(time.time()) + SESSION_SECONDS}"
    return f"{payload}.{sign(payload)}"


def visitor_scope(request: Request) -> str | None:
    return getattr(request.state, "visitor_scope", None)


async def public_middleware(request: Request, call_next):
    if not PUBLIC_MODE:
        return await call_next(request)
    # Check browser POST origin independently of CORS, including simple requests.
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        if request.headers.get("origin") != PUBLIC_ORIGIN:
            return JSONResponse({"detail": "Request origin is not allowed."}, status_code=403)
        if request.url.path.rstrip("/") == "/api/import":
            return JSONResponse({"detail": "File import is not available on the public site."}, status_code=403)
        length = request.headers.get("content-length", "0")
        if (request.headers.get("transfer-encoding") or not length.isdecimal()
                or len(length) > 6 or int(length) > MAX_REVIEW_BODY):
            return JSONResponse({"detail": "Request body is too large."}, status_code=413)
    token = request.cookies.get(COOKIE_NAME)
    created = not valid_token(token)
    if created:
        token = new_token()
    # Store only a digest of the opaque, signed browser token in database rows.
    request.state.visitor_scope = hashlib.sha256(token.encode()).hexdigest()
    response = await call_next(request)
    if created:
        response.set_cookie(COOKIE_NAME, token, max_age=SESSION_SECONDS,
                            secure=True, httponly=True, samesite="strict", path="/")
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    response.headers["Content-Security-Policy"] = ("default-src 'self'; script-src 'self'; "
        "style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; "
        "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'")
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "private, no-store"
    return response


def consume_quota(db: Session, scope: str | None, action: str):
    """Atomic, database-backed counters survive restarts and multiple workers."""
    if scope is None:
        return
    minute, day, visitor = LIMITS[action]
    now = datetime.now(timezone.utc)
    day_key = now.strftime("%Y-%m-%d")
    minute_key = now.strftime("%Y-%m-%dT%H:%M")
    counters = [
        (f"{action}:global:day", day_key, day),
        (f"{action}:global:minute", minute_key, minute),
        (f"{action}:visitor:{scope}", day_key, visitor),
    ]
    statement = text("""
        INSERT INTO public_quota (bucket, window_key, used) VALUES (:bucket, :window, 1)
        ON CONFLICT (bucket, window_key) DO UPDATE SET used = public_quota.used + 1
        WHERE public_quota.used < :limit
        RETURNING used
    """)
    try:
        for bucket, window, limit in counters:
            count = db.execute(statement, {"bucket": bucket, "window": window, "limit": limit}).scalar()
            if count is None:
                db.rollback()
                raise HTTPException(429, "Public demo usage limit reached. Try again later.")
        db.commit()
    except Exception:
        db.rollback()
        raise
