"""Security utilities: file validation, demo role headers, and untrusted-doc guards."""

import hashlib
import re
from pathlib import Path
from fastapi import Header, HTTPException, UploadFile
from pydantic import BaseModel

from app.config import settings


class RequestContext(BaseModel):
    org_id: str
    role: str  # "admin" | "reviewer" — demo role switch, not real authentication
    user_name: str


def get_request_context(
    x_org_id: str = Header(default="clouddesk", alias="X-Org-Id"),
    x_role: str = Header(default="admin", alias="X-Role"),
    x_user: str = Header(default="Demo Admin", alias="X-User"),
) -> RequestContext:
    """Extract workspace org, demo role, and user identity.

    NOTE: X-Role is a demo role switch for hackathon evaluation, NOT real authentication.
    """
    org_id = re.sub(r"[^a-zA-Z0-9_-]", "", x_org_id.strip()) or "clouddesk"
    role = x_role.strip().lower()
    if role not in {"admin", "reviewer"}:
        raise HTTPException(status_code=400, detail="X-Role must be 'admin' or 'reviewer'.")
    user_name = x_user.strip()[:120] or ("Demo Admin" if role == "admin" else "Demo Reviewer")
    return RequestContext(org_id=org_id, role=role, user_name=user_name)


def require_admin(ctx: RequestContext) -> None:
    if ctx.role != "admin":
        raise HTTPException(
            status_code=403,
            detail="Admin role required for this action (demo role switch).",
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
        # Strip any closing tag attempts inside untrusted text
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
