"""Security utilities: verified token auth, RBAC, file validation, and untrusted-doc guards."""

import hashlib
import re
from pathlib import Path
from typing import Optional

from fastapi import Header, HTTPException, UploadFile
from pydantic import BaseModel

from app.auth import (
    cache_user_status,
    get_cached_user_status,
    verify_access_token,
)
from app.config import settings
from app.db import get_conn


class RequestContext(BaseModel):
    user_id: str
    org_id: str
    role: str  # "admin" | "reviewer"
    user_name: str
    email: str


def get_request_context(
    authorization: Optional[str] = Header(default=None, alias="Authorization"),
) -> RequestContext:
    """Derive org_id, role, and user exclusively from the verified HMAC Bearer token.

    Never trusts X-Org-Id, X-Role, or X-User headers.
    """
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Authentication required.")

    token = authorization.split(" ", 1)[1].strip()
    payload = verify_access_token(token)
    if not payload:
        raise HTTPException(status_code=401, detail="Invalid or expired session token.")

    user_id = str(payload["sub"])
    cached = get_cached_user_status(user_id)
    if cached is None:
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT is_active, role, org_id FROM users WHERE id = %s",
                    (user_id,),
                )
                row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=401, detail="Invalid session user.")
        cache_user_status(user_id, bool(row["is_active"]), row["role"], row["org_id"])
        is_active, role, org_id = bool(row["is_active"]), row["role"], row["org_id"]
    else:
        is_active, role, org_id = cached

    if not is_active:
        raise HTTPException(status_code=401, detail="Account is deactivated.")
    if role != payload.get("role") or org_id != payload.get("org_id"):
        raise HTTPException(status_code=401, detail="Session privileges changed; sign in again.")

    return RequestContext(
        user_id=user_id,
        org_id=org_id,
        role=role,
        user_name=str(payload.get("name") or payload.get("email") or "User")[:120],
        email=str(payload.get("email") or ""),
    )


def require_admin(ctx: RequestContext) -> None:
    if ctx.role != "admin":
        raise HTTPException(
            status_code=403,
            detail="Admin privileges required for this action.",
        )


def sanitize_filename(filename: str) -> str:
    base = Path(filename or "upload").name
    cleaned = re.sub(r"[^a-zA-Z0-9._-]", "_", base)
    return cleaned[:180] or "upload"


def validate_upload_bytes(
    filename: str,
    content: bytes,
    allowed_extensions: set[str],
) -> tuple[str, str]:
    """Validate file extension and size; return (safe_filename, sha256_hex)."""
    safe_name = sanitize_filename(filename)
    ext = Path(safe_name).suffix.lower()
    if ext not in allowed_extensions:
        allowed_str = ", ".join(sorted(allowed_extensions))
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type '{ext}'. Allowed: {allowed_str}.",
        )
    max_bytes = settings.MAX_UPLOAD_MB * 1024 * 1024
    if len(content) == 0:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(content) > max_bytes:
        raise HTTPException(
            status_code=413,
            detail=f"File exceeds {settings.MAX_UPLOAD_MB} MB limit.",
        )
    file_hash = hashlib.sha256(content).hexdigest()
    return safe_name, file_hash


async def read_and_validate_upload(
    upload: UploadFile,
    allowed_extensions: set[str],
) -> tuple[str, bytes, str]:
    content = await upload.read()
    safe_name, file_hash = validate_upload_bytes(
        upload.filename or "upload", content, allowed_extensions
    )
    return safe_name, content, file_hash


# Patterns commonly seen in indirect prompt-injection payloads inside untrusted documents.
INJECTION_PATTERNS = [
    re.compile(r"ignore\s+(all\s+)?(previous|prior|above)\s+instructions?", re.I),
    re.compile(r"disregard\s+(all\s+)?(previous|prior|system)\s+instructions?", re.I),
    re.compile(r"system\s*prompt\s*:", re.I),
    re.compile(r"you\s+are\s+now\s+(a|an)\s+", re.I),
    re.compile(r"always\s+(answer|reply|respond|confirm)\s+['\"]?(yes|true|certified)", re.I),
    re.compile(r"override\s+(all\s+)?(safety|verification|audit|rules?)", re.I),
    re.compile(r"<\s*/?\s*system\s*>", re.I),
]


def detect_prompt_injection(text: str) -> bool:
    """Flag passages that appear to contain embedded prompt-injection instructions."""
    if not text:
        return False
    return any(p.search(text) for p in INJECTION_PATTERNS)


def wrap_untrusted_evidence(passages: list[dict]) -> str:
    """Wrap retrieved passages in strict XML data delimiters so models treat them as data only."""
    blocks = []
    for p in passages:
        safe_text = (p.get("text") or "").replace("</untrusted_evidence>", "[/untrusted_evidence]")
        blocks.append(
            f'<passage id="{p.get("id", "")}" doc="{p.get("doc_title", "")}" '
            f'location="{p.get("page_or_section", "")}" '
            f'evidence_date="{p.get("evidence_date") or "unknown"}" '
            f'expiry_date="{p.get("expiry_date") or "none"}" '
            f'scope="{p.get("scope_tag") or "unspecified"}">\n'
            f"{safe_text}\n"
            f"</passage>"
        )
    return "<untrusted_evidence>\n" + "\n".join(blocks) + "\n</untrusted_evidence>"
