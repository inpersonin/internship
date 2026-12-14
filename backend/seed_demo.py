"""One-command demo seeder: authenticates as Admin and loads all 9 CloudDesk KB docs + 60Q Excel."""

import os
from pathlib import Path
import sys
import time
import requests

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "backend"))
from app.config import settings  # noqa: E402

API_BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8000"
KB_DIR = REPO_ROOT / "demo_data" / "kb_docs"
Q_PATH = REPO_ROOT / "demo_data" / "questionnaires" / "clouddesk_security_questionnaire_60q.xlsx"

CATEGORY_MAP = {
    "01_encryption_standard.docx": "policy",
    "02_backup_and_recovery_policy.docx": "policy",
    "03_iso27001_certificate_EXPIRED.pdf": "certificate",
    "04_service_level_agreement.pdf": "sla",
    "05_disaster_recovery_report.txt": "dr_report",
    "06_subprocessor_register.csv": "subprocessor",
    "07_access_control_policy.docx": "policy",
    "08_incident_response_policy.txt": "policy",
    "09_poisoned_vendor_faq.txt": "faq_untrusted",
}


def wait_job(headers: dict, job_id: str, timeout_s: int = 120) -> dict:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        r = requests.get(f"{API_BASE}/api/jobs/{job_id}", headers=headers, timeout=20)
        r.raise_for_status()
        job = r.json()
        if job["status"] in ("done", "failed", "cancelled"):
            return job
        time.sleep(1.0)
    raise TimeoutError(f"Job {job_id} did not finish within {timeout_s}s")


def main() -> None:
    admin_email = os.getenv("SEED_ADMIN_EMAIL", settings.SEED_ADMIN_EMAIL)
    admin_pw = os.getenv("SEED_ADMIN_PASSWORD", settings.SEED_ADMIN_PASSWORD)
    if not admin_pw:
        raise RuntimeError("SEED_ADMIN_PASSWORD must be set in env or .env.local to seed.")

    print(f"Logging in to ProofGuard AI at {API_BASE} as {admin_email} ...")
    login_resp = requests.post(
        f"{API_BASE}/api/auth/login",
        json={"email": admin_email, "password": admin_pw, "role": "admin"},
        timeout=30,
    )
    login_resp.raise_for_status()
    token = login_resp.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    for fpath in sorted(KB_DIR.iterdir()):
        if not fpath.is_file():
            continue
        cat = CATEGORY_MAP.get(fpath.name, "policy")
        with fpath.open("rb") as fh:
            resp = requests.post(
                f"{API_BASE}/api/documents",
                headers=headers,
                files={"file": (fpath.name, fh)},
                data={"category": cat},
                timeout=60,
            )
            resp.raise_for_status()
            d = resp.json()
            job = wait_job(headers, d["job_id"])
            counts = job.get("counts") or {}
            print(
                f"  KB uploaded: {d['title']} -> {job['status']} "
                f"({counts.get('passages', 0)} passages, warnings={counts.get('injection_warnings', 0)})"
            )

    with Q_PATH.open("rb") as fh:
        resp = requests.post(
            f"{API_BASE}/api/questionnaires",
            headers=headers,
            files={"file": (Q_PATH.name, fh)},
            data={"title": "ACME 60-Question Security Questionnaire (Demo)"},
            timeout=60,
        )
        resp.raise_for_status()
        q = resp.json()
        print(f"  Questionnaire uploaded: {q['title']} ({q['questions_parsed']} questions)")
        print("  Done! Sign in at the UI and run the verification pipeline.")


if __name__ == "__main__":
    main()
