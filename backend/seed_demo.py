"""One-command demo seeder: loads all 9 CloudDesk KB docs + the 60-question Excel into Postgres via the live API."""

import sys
from pathlib import Path
import requests

API_BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8000"
REPO_ROOT = Path(__file__).resolve().parent.parent
KB_DIR = REPO_ROOT / "demo_data" / "kb_docs"
Q_PATH = REPO_ROOT / "demo_data" / "questionnaires" / "clouddesk_security_questionnaire_60q.xlsx"

HEADERS = {
    "X-Org-Id": "clouddesk",
    "X-Role": "admin",
    "X-User": "Demo Seeder",
}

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


def main() -> None:
    print(f"Seeding ProofGuard AI at {API_BASE} ...")
    for fpath in sorted(KB_DIR.iterdir()):
        if not fpath.is_file():
            continue
        cat = CATEGORY_MAP.get(fpath.name, "policy")
        with fpath.open("rb") as fh:
            resp = requests.post(
                f"{API_BASE}/api/documents",
                headers=HEADERS,
                files={"file": (fpath.name, fh)},
                data={"category": cat},
                timeout=60,
            )
            resp.raise_for_status()
            d = resp.json()
            print(f"  KB uploaded: {d['title']} ({d['passage_count']} passages, warnings={d['injection_warnings']})")

    with Q_PATH.open("rb") as fh:
        resp = requests.post(
            f"{API_BASE}/api/questionnaires",
            headers=HEADERS,
            files={"file": (Q_PATH.name, fh)},
            data={"title": "ACME 60-Question Security Questionnaire (Demo)"},
            timeout=60,
        )
        resp.raise_for_status()
        q = resp.json()
        print(f"  Questionnaire uploaded: {q['title']} ({q['questions_parsed']} questions)")
        print(f"  Done! Open the UI and click 'Run Full Verification Pipeline'.")


if __name__ == "__main__":
    main()
