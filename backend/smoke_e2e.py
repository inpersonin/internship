"""End-to-end authenticated workflow smoke test for ProofGuard AI (Python stdlib only).

Usage:
    LLM_PROVIDER=mock AUDITOR_BACKEND=mock SEED_ADMIN_PASSWORD=... SEED_REVIEWER_PASSWORD=... \
      python backend/smoke_e2e.py [BASE_URL] [--cleanup]

When `.env` or `.env.local` exists locally, `dotenv` values are loaded automatically.
Never hardcodes credentials.
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

def _load_local_env() -> None:
    repo_root = Path(__file__).resolve().parents[1]
    for path in (repo_root / ".env", repo_root / ".env.local", Path.cwd() / ".env", Path.cwd() / ".env.local"):
        if not path.is_file():
            continue
        for raw_line in path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v


_load_local_env()


def http_json(url: str, *, method: str = "GET", body: dict | None = None, headers: dict | None = None):
    hdrs = dict(headers or {})
    data = None
    if body is not None:
        hdrs["Content-Type"] = "application/json"
        data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw = resp.read()
            ctype = resp.headers.get("Content-Type", "")
            if "application/json" in ctype:
                return resp.status, json.loads(raw.decode("utf-8"))
            return resp.status, raw
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode("utf-8", errors="replace")


def http_multipart(url: str, *, fields: dict[str, str], files: dict[str, tuple[str, bytes, str]], headers: dict | None = None):
    boundary = f"----ProofGuardSmoke{uuid.uuid4().hex}"
    chunks: list[bytes] = []
    for k, v in fields.items():
        chunks.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode("utf-8")
        )
    for field_name, (filename, content, ctype) in files.items():
        chunks.append(
            (
                f"--{boundary}\r\n"
                f"Content-Disposition: form-data; name=\"{field_name}\"; filename=\"{filename}\"\r\n"
                f"Content-Type: {ctype}\r\n\r\n"
            ).encode("utf-8")
            + content
            + b"\r\n"
        )
    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))
    payload = b"".join(chunks)

    hdrs = dict(headers or {})
    hdrs["Content-Type"] = f"multipart/form-data; boundary={boundary}"
    req = urllib.request.Request(url, data=payload, headers=hdrs, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode("utf-8", errors="replace")


def poll_job(base_url: str, headers: dict, job_id: str, timeout_s: int = 90) -> dict:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        status, data = http_json(f"{base_url}/api/jobs/{job_id}", headers=headers)
        assert status == 200, f"Poll job {job_id} returned {status}: {data}"
        if data["status"] in ("done", "failed", "cancelled"):
            return data
        time.sleep(0.5)
    raise TimeoutError(f"Job {job_id} did not finish within {timeout_s}s")


def main() -> int:
    args = [a for a in sys.argv[1:] if a != "--cleanup"]
    do_cleanup = "--cleanup" in sys.argv[1:]
    base_url = (args[0] if args else os.getenv("BASE_URL", "http://localhost:8000")).rstrip("/")
    admin_email = os.getenv("SEED_ADMIN_EMAIL", "admin@clouddesk.io")
    admin_password = os.getenv("SEED_ADMIN_PASSWORD", "")
    reviewer_email = os.getenv("SEED_REVIEWER_EMAIL", "reviewer@clouddesk.io")
    reviewer_password = os.getenv("SEED_REVIEWER_PASSWORD", "")

    if not admin_password or not reviewer_password:
        print("ERROR: Set SEED_ADMIN_PASSWORD and SEED_REVIEWER_PASSWORD before running smoke_e2e.py")
        return 1

    # 1. Health probe
    st, health = http_json(f"{base_url}/api/health")
    assert st == 200 and health.get("status") == "ok", f"Health check failed: {st} {health}"
    print("1. Health:", health)

    # 2. Admin login
    st, adm = http_json(
        f"{base_url}/api/auth/login",
        method="POST",
        body={"email": admin_email, "password": admin_password, "role": "admin"},
    )
    assert st == 200, f"Admin login failed: {st} {adm}"
    admin_h = {"Authorization": f"Bearer {adm['access_token']}"}
    print("2. Admin login OK:", adm["user"]["email"])

    # 3. Reviewer login + RBAC check
    st, rev = http_json(
        f"{base_url}/api/auth/login",
        method="POST",
        body={"email": reviewer_email, "password": reviewer_password, "role": "reviewer"},
    )
    assert st == 200, f"Reviewer login failed: {st} {rev}"
    reviewer_h = {"Authorization": f"Bearer {rev['access_token']}"}
    st, rbac_err = http_json(f"{base_url}/api/users", headers=reviewer_h)
    assert st == 403, f"Expected 403 for reviewer on /api/users, got {st}: {rbac_err}"
    print("3. Reviewer login + 403 RBAC check OK:", rev["user"]["email"])

    # 4. Admin uploads KB doc (async job) using a unique synthetic topic so seeded org policies don't conflict
    kb_md = (
        "# CloudDesk SmokeVault HSM Rotation Policy\n\n"
        "SmokeVault HSM keys are rotated quarterly using FIPS 140-3 Level 3 hardware modules across SmokeVault environments.\n"
    ).encode("utf-8")
    st, doc_res = http_multipart(
        f"{base_url}/api/documents",
        fields={"category": "security", "title": "SmokeVault HSM Rotation Policy"},
        files={"file": ("smoke_hsm_policy.txt", kb_md, "text/plain")},
        headers=admin_h,
    )
    assert st in (200, 202), f"Doc upload failed: {st} {doc_res}"
    doc_id = doc_res["document_id"]
    if doc_res.get("job_id"):
        doc_job = poll_job(base_url, admin_h, doc_res["job_id"])
        assert doc_job["status"] == "done", f"Doc job failed: {doc_job}"
    print("4. Knowledge document indexed via background job OK:", doc_id)

    # 5. Admin uploads 1-question .xlsx questionnaire & runs verification job
    import io
    import openpyxl

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Security"
    ws.append(["Question", "Answer", "Status", "Citations"])
    ws.append(["Does SmokeVault rotate HSM keys quarterly using FIPS 140-3 modules?", "", "", ""])
    buf = io.BytesIO()
    wb.save(buf)

    st, q_res = http_multipart(
        f"{base_url}/api/questionnaires",
        fields={"title": "Smoke Test Questionnaire"},
        files={
            "file": (
                "smoke_q.xlsx",
                buf.getvalue(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
        headers=admin_h,
    )
    assert st == 200, f"Questionnaire upload failed: {st} {q_res}"
    q_id = q_res["questionnaire_doc_id"]

    st, run_res = http_json(
        f"{base_url}/api/questionnaires/{q_id}/run?detail_mode=concise",
        method="POST",
        headers=admin_h,
    )
    assert st == 202, f"Expected 202 starting run job, got {st}: {run_res}"
    run_job = poll_job(base_url, admin_h, run_res["job_id"])
    assert run_job["status"] == "done", f"Run job failed: {run_job}"
    print("5. Questionnaire verification job done:", run_job["done"], "/", run_job["total"])

    # 6. Reviewer fetches slim answer list & approves (editing first if blocked in hash_test mock mode)
    st, ans_list = http_json(
        f"{base_url}/api/questionnaires/{q_id}/answers?limit=10",
        headers=reviewer_h,
    )
    assert st == 200 and ans_list["items"], f"No answers returned: {st} {ans_list}"
    ans_id = ans_list["items"][0]["id"]

    st, app_res = http_json(
        f"{base_url}/api/answers/{ans_id}/review",
        method="POST",
        headers=reviewer_h,
        body={"decision": "APPROVED"},
    )
    if st in (400, 403):
        st, ed_res = http_json(
            f"{base_url}/api/answers/{ans_id}",
            method="PATCH",
            headers=reviewer_h,
            body={"edited_text": "SmokeVault HSM keys are rotated quarterly using FIPS 140-3 Level 3 hardware modules."},
        )
        assert st in (200, 202), f"Reviewer PATCH edit failed: {st} {ed_res}"
        if ed_res.get("job_id"):
            ver_job = poll_job(base_url, reviewer_h, ed_res["job_id"])
            assert ver_job["status"] == "done", f"Edit verification job failed: {ver_job}"
        st, app_res = http_json(
            f"{base_url}/api/answers/{ans_id}/review",
            method="POST",
            headers=reviewer_h,
            body={"decision": "APPROVED"},
        )
    assert st == 200, f"Reviewer approve failed: {st} {app_res}"
    print("6. Reviewer approval OK:", ans_id, app_res.get("status"))

    # 7. Admin exports Excel workbook
    st, exp_bytes = http_json(f"{base_url}/api/questionnaires/{q_id}/export/excel", method="POST", headers=admin_h)
    assert st == 200 and isinstance(exp_bytes, (bytes, bytearray)) and exp_bytes[:2] == b"PK", (
        f"Excel export failed: {st}"
    )
    print(f"7. Admin Excel export OK ({len(exp_bytes)} bytes)")

    if do_cleanup and os.getenv("DATABASE_URL"):
        import psycopg
        with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
            with conn.cursor() as cur:
                smoke_titles = (
                    "Smoke Test Questionnaire",
                    "Smoke Test Encryption Policy",
                    "SmokeVault HSM Rotation Policy",
                )
                cur.execute(
                    "SELECT id::text AS id FROM documents WHERE org_id = 'clouddesk' AND title = ANY(%s)",
                    (list(smoke_titles),),
                )
                smoke_doc_ids = [r["id"] for r in cur.fetchall()] if hasattr(cur.fetchone, "__call__") else []
                # Re-query safely regardless of row_factory
                cur.execute(
                    "SELECT id::text FROM documents WHERE org_id = 'clouddesk' AND title = ANY(%s)",
                    (list(smoke_titles),),
                )
                smoke_doc_ids = [list(r.values())[0] if isinstance(r, dict) else r[0] for r in cur.fetchall()]
                if smoke_doc_ids:
                    cur.execute(
                        "DELETE FROM claim_evidence WHERE document_version_id IN (SELECT id FROM document_versions WHERE document_id = ANY(%s::uuid[]))",
                        (smoke_doc_ids,),
                    )
                    cur.execute(
                        "DELETE FROM claims WHERE answer_id IN (SELECT id FROM answers WHERE questionnaire_doc_id = ANY(%s::uuid[]))",
                        (smoke_doc_ids,),
                    )
                    cur.execute(
                        "DELETE FROM answers WHERE questionnaire_doc_id = ANY(%s::uuid[])",
                        (smoke_doc_ids,),
                    )
                cur.execute(
                    "DELETE FROM audit_log WHERE org_id = 'clouddesk' AND (entity_id IN (%s, %s, %s) OR payload::text LIKE '%%Smoke%%')",
                    (doc_id, q_id, ans_id),
                )
                cur.execute(
                    "DELETE FROM jobs WHERE org_id = 'clouddesk' AND (current_label LIKE 'Smoke%%' OR target_id IN (%s, %s))",
                    (doc_id, q_id),
                )
                cur.execute(
                    "UPDATE documents SET current_version_id = NULL WHERE org_id = 'clouddesk' AND title = ANY(%s)",
                    (list(smoke_titles),),
                )
                cur.execute(
                    "DELETE FROM documents WHERE org_id = 'clouddesk' AND title = ANY(%s)",
                    (list(smoke_titles),),
                )
            conn.commit()
        print("8. Cleaned up synthetic smoke rows from DB")

    print("SMOKE TEST PASSED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
