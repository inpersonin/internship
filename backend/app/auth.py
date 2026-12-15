"""Simple, interview-explainable authentication using Python stdlib only.

- Passwords hashed with hashlib.scrypt + per-user random 16-byte salt.
- Bearer tokens signed with HMAC-SHA256 using AUTH_SECRET (no JWT library).
- In-memory IP + email rate limiter for failed login attempts.
"""

import base64
from collections import defaultdict
import hashlib
import hmac
import json
import secrets
import threading
import time
from typing import Optional

from app.config import settings

SCRYPT_N = 16384
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_DKLEN = 32

# Pre-computed dummy scrypt hash used to equalize login timing when email is unknown.
_DUMMY_SCRYPT_SALT = b"proofguard_dummy"
_DUMMY_SCRYPT_HASH = hashlib.scrypt(
    b"dummy-timing-equalizer-password",
    salt=_DUMMY_SCRYPT_SALT,
    n=SCRYPT_N,
    r=SCRYPT_R,
    p=SCRYPT_P,
    dklen=SCRYPT_DKLEN,
).hex()
_DUMMY_STORED_HASH = f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${_DUMMY_SCRYPT_SALT.hex()}${_DUMMY_SCRYPT_HASH}"

# In-memory failed login tracker: (ip, email_lower) -> list[monotonic_timestamp]
_FAILED_LOGINS: dict[tuple[str, str], list[float]] = defaultdict(list)
_RATE_LOCK = threading.Lock()
_MAX_FAILURES = 5
_WINDOW_SECONDS = 300.0

# In-memory active user cache to avoid DB round-trips on every authenticated request,
# invalidated immediately whenever an admin creates or deactivates a user.
_USER_CACHE_LOCK = threading.Lock()
_USER_ACTIVE_CACHE: dict[str, tuple[bool, str, str, float]] = {}
_USER_CACHE_TTL = 60.0


def hash_password(password: str, salt: Optional[bytes] = None) -> str:
    """Hash a password with per-user random salt using stdlib hashlib.scrypt."""
    if not password:
        raise ValueError("Password cannot be empty.")
    salt_bytes = salt if salt is not None else secrets.token_bytes(16)
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt_bytes,
        n=SCRYPT_N,
        r=SCRYPT_R,
        p=SCRYPT_P,
        dklen=SCRYPT_DKLEN,
    )
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${salt_bytes.hex()}${derived.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Verify a password against a stored scrypt hash in constant time."""
    if not password or not stored_hash:
        return False
    try:
        algo, n_s, r_s, p_s, salt_hex, hash_hex = stored_hash.split("$", 5)
        if algo != "scrypt":
            return False
        derived = hashlib.scrypt(
            password.encode("utf-8"),
            salt=bytes.fromhex(salt_hex),
            n=int(n_s),
            r=int(r_s),
            p=int(p_s),
            dklen=len(bytes.fromhex(hash_hex)),
        )
        return hmac.compare_digest(derived.hex(), hash_hex)
    except Exception:
        return False


def run_dummy_scrypt(password: str) -> None:
    """Perform constant-cost dummy scrypt verification when an account email is missing."""
    verify_password(password or "dummy-password", _DUMMY_STORED_HASH)


def get_client_ip(request) -> str:
    """Extract client IP using X-Forwarded-For (first hop) behind reverse proxies, else peer IP."""
    if request is None:
        return "unknown"
    xff = ""
    if hasattr(request, "headers") and request.headers is not None:
        xff = request.headers.get("x-forwarded-for") or request.headers.get("X-Forwarded-For") or ""
    if xff.strip():
        first = xff.split(",", 1)[0].strip()
        if first:
            return first[:64]
    if getattr(request, "client", None) and getattr(request.client, "host", None):
        return str(request.client.host)[:64]
    return "unknown"


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(text: str) -> bytes:
    pad = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode((text + pad).encode("ascii"))


def create_access_token(
    *,
    user_id: str,
    org_id: str,
    role: str,
    user_name: str,
    email: str,
    ttl_seconds: Optional[int] = None,
) -> tuple[str, int]:
    """Create an HMAC-SHA256 signed token with user id, org id, role, and expiry."""
    ttl = settings.TOKEN_TTL_SECONDS if ttl_seconds is None else ttl_seconds
    now = int(time.time())
    payload = {
        "sub": user_id,
        "org_id": org_id,
        "role": role,
        "name": user_name,
        "email": email,
        "iat": now,
        "exp": now + ttl,
    }
    secret = settings.validate_auth_secret()
    body = _b64url_encode(json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8"))
    sig = hmac.new(
        secret.encode("utf-8"),
        body.encode("ascii"),
        hashlib.sha256,
    ).digest()
    return f"{body}.{_b64url_encode(sig)}", ttl


def verify_access_token(token: str) -> Optional[dict]:
    """Verify HMAC signature and expiry. Returns decoded payload dict or None."""
    if not token or "." not in token:
        return None
    try:
        secret = settings.validate_auth_secret()
        body, sig_b64 = token.split(".", 1)
        expected_sig = hmac.new(
            secret.encode("utf-8"),
            body.encode("ascii"),
            hashlib.sha256,
        ).digest()
        provided_sig = _b64url_decode(sig_b64)
        if not hmac.compare_digest(expected_sig, provided_sig):
            return None
        payload = json.loads(_b64url_decode(body).decode("utf-8"))
        if int(payload.get("exp", 0)) <= int(time.time()):
            return None
        if payload.get("role") not in ("admin", "reviewer"):
            return None
        if not payload.get("sub") or not payload.get("org_id"):
            return None
        return payload
    except Exception:
        return None


def is_demo_email(email: str) -> bool:
    norm = (email or "").strip().lower()
    return norm in {
        settings.DEMO_ADMIN_EMAIL.strip().lower(),
        settings.DEMO_REVIEWER_EMAIL.strip().lower(),
    }


def is_login_rate_limited(client_ip: str, email: str) -> bool:
    # Exempt public sandbox demo buttons so judges never get locked out of shared demo accounts.
    if is_demo_email(email):
        return False
    key = (client_ip or "unknown", (email or "").strip().lower())
    now = time.monotonic()
    with _RATE_LOCK:
        attempts = [t for t in _FAILED_LOGINS[key] if now - t < _WINDOW_SECONDS]
        _FAILED_LOGINS[key] = attempts
        return len(attempts) >= _MAX_FAILURES


def record_login_failure(client_ip: str, email: str) -> None:
    if is_demo_email(email):
        return
    key = (client_ip or "unknown", (email or "").strip().lower())
    now = time.monotonic()
    with _RATE_LOCK:
        attempts = [t for t in _FAILED_LOGINS[key] if now - t < _WINDOW_SECONDS]
        attempts.append(now)
        _FAILED_LOGINS[key] = attempts


def clear_login_failures(client_ip: str, email: str) -> None:
    key = (client_ip or "unknown", (email or "").strip().lower())
    with _RATE_LOCK:
        _FAILED_LOGINS.pop(key, None)


def reset_rate_limiter() -> None:
    with _RATE_LOCK:
        _FAILED_LOGINS.clear()


def cache_user_status(user_id: str, is_active: bool, role: str, org_id: str) -> None:
    with _USER_CACHE_LOCK:
        _USER_ACTIVE_CACHE[user_id] = (is_active, role, org_id, time.monotonic())


def get_cached_user_status(user_id: str) -> Optional[tuple[bool, str, str]]:
    with _USER_CACHE_LOCK:
        entry = _USER_ACTIVE_CACHE.get(user_id)
        if not entry:
            return None
        is_active, role, org_id, ts = entry
        if time.monotonic() - ts > _USER_CACHE_TTL:
            _USER_ACTIVE_CACHE.pop(user_id, None)
            return None
        return is_active, role, org_id


def invalidate_user_cache(user_id: Optional[str] = None) -> None:
    with _USER_CACHE_LOCK:
        if user_id is None:
            _USER_ACTIVE_CACHE.clear()
        else:
            _USER_ACTIVE_CACHE.pop(user_id, None)


def seed_default_users(get_conn_fn) -> None:
    """Seed clouddesk accounts from env vars plus clearly labeled synthetic demo-org accounts."""
    seeds = [
        (
            "demo",
            settings.DEMO_ADMIN_EMAIL.strip().lower(),
            "Demo Admin (Judge)",
            "admin",
            settings.DEMO_ADMIN_PASSWORD,
        ),
        (
            "demo",
            settings.DEMO_REVIEWER_EMAIL.strip().lower(),
            "Demo Reviewer (Judge)",
            "reviewer",
            settings.DEMO_REVIEWER_PASSWORD,
        ),
    ]
    if settings.SEED_ADMIN_PASSWORD:
        seeds.append(
            (
                "clouddesk",
                settings.SEED_ADMIN_EMAIL.strip().lower(),
                "Priya Nair",
                "admin",
                settings.SEED_ADMIN_PASSWORD,
            )
        )
    if settings.SEED_REVIEWER_PASSWORD:
        seeds.append(
            (
                "clouddesk",
                settings.SEED_REVIEWER_EMAIL.strip().lower(),
                "Arjun Mehta",
                "reviewer",
                settings.SEED_REVIEWER_PASSWORD,
            )
        )
    if not seeds:
        return

    with get_conn_fn() as conn:
        with conn.cursor() as cur:
            for org_id, email, name, role, raw_pw in seeds:
                cur.execute(
                    "SELECT id FROM users WHERE LOWER(email) = %s",
                    (email,),
                )
                if cur.fetchone():
                    continue
                pw_hash = hash_password(raw_pw)
                cur.execute(
                    """
                    INSERT INTO users (org_id, email, name, role, password_hash, is_active)
                    VALUES (%s, %s, %s, %s, %s, TRUE)
                    ON CONFLICT (email) DO NOTHING
                    """,
                    (org_id, email, name, role, pw_hash),
                )
