"""Phase 3 Automated Tests: Must-Pass Tests #1, #2, #3, 3-claim compound split, and non-overridable CRITICAL rule."""

from datetime import date
import os
from pathlib import Path
import unittest

os.environ["EMBEDDING_BACKEND"] = "hash_test"
os.environ["LLM_PROVIDER"] = "mock"

from app.claim_verifier import decompose_into_atomic_claims, verify_answer_claims
from app.commitment_firewall import inspect_commitments
from app.embeddings import embed_texts
from app.parsers import parse_knowledge_document
from app.risk_engine import compute_risk_assessment


REPO_ROOT = Path(__file__).resolve().parents[2]
DEMO_KB = REPO_ROOT / "demo_data" / "kb_docs"


def _load_demo_passages() -> list[dict]:
    passages: list[dict] = []
    for fpath in sorted(DEMO_KB.iterdir()):
        if not fpath.is_file():
            continue
        parsed = parse_knowledge_document(fpath)
        vecs = embed_texts([f"{p.page_or_section}\n{p.text}" for p in parsed.passages])
        title = fpath.stem.replace("_", " ").title()
        for p, vec in zip(parsed.passages, vecs):
            passages.append(
                {
                    "id": f"{fpath.stem}-p{p.passage_index}",
                    "document_version_id": f"ver-{fpath.stem}",
                    "doc_title": title,
                    "page_or_section": p.page_or_section,
                    "text": p.text,
                    "embedding": vec,
                    "scope_tag": p.scope_tag,
                    "evidence_date": p.evidence_date,
                    "expiry_date": p.expiry_date,
                    "validity_period": p.validity_period,
                    "contains_injection_warning": p.contains_injection_warning,
                }
            )
    return passages


class TestPhase3VerificationAndFirewall(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.passages = _load_demo_passages()
        cls.today = date(2026, 12, 14)

    def test_01_aes256_scope_overgeneralization_flagged_and_restricted_verified(self):
        """Must-Pass Test #1: Overgeneralized AES-256 claim -> SCOPE_MISMATCH; production-DB-only -> VERIFIED."""
        overbroad = "We encrypt all customer information with AES-256 at rest."
        claims_bad = verify_answer_claims(overbroad, self.passages, today=self.today)
        self.assertEqual(len(claims_bad), 1)
        self.assertEqual(claims_bad[0]["status"], "SCOPE_MISMATCH")
        self.assertIn("production databases only", (claims_bad[0]["applicable_scope"] or "").lower())

        risk_bad = compute_risk_assessment("DRAFTED", 0.6, claims_bad, [])
        self.assertEqual(risk_bad["risk_level"], "HIGH")
        self.assertTrue(risk_bad["blocks_auto_approval"])

        restricted = "CloudDesk encrypts customer HR records at rest using AES-256 strictly on production databases."
        claims_good = verify_answer_claims(restricted, self.passages, today=self.today)
        self.assertEqual(claims_good[0]["status"], "VERIFIED")

    def test_02_expired_iso27001_flagged_by_python_date_check(self):
        """Must-Pass Test #2: Expired ISO 27001 certificate forced to EXPIRED/CONTRADICTED + CRITICAL commitment."""
        draft = "CloudDesk maintains active ISO 27001 certification for the HR Core platform."
        claims = verify_answer_claims(draft, self.passages, today=self.today)
        self.assertIn(claims[0]["status"], ("EXPIRED", "CONTRADICTED"))
        self.assertFalse(claims[0]["evidence"]["evidence_valid_at_check"])

        commitments = inspect_commitments(draft, self.passages)
        self.assertTrue(any(f["commitment_type"] == "CERTIFICATION" and f["risk_class"] == "CRITICAL" for f in commitments))

        risk = compute_risk_assessment("DRAFTED", 0.7, claims, commitments)
        self.assertEqual(risk["risk_level"], "CRITICAL")
        self.assertFalse(risk["can_admin_override"])

    def test_03_uptime_9999_blocked_by_commitment_firewall_non_overridable(self):
        """Must-Pass Test #3: Unsupported 99.99% uptime promise blocked as CRITICAL with tier mismatch & legal routing."""
        draft = "CloudDesk guarantees 99.99% monthly uptime for all customers."
        claims = verify_answer_claims(draft, self.passages, today=self.today)
        self.assertEqual(claims[0]["status"], "CONTRADICTED")

        flags = inspect_commitments(draft, self.passages)
        sla_flags = [f for f in flags if f["commitment_type"] == "SLA_UPTIME"]
        self.assertEqual(len(sla_flags), 1)
        f = sla_flags[0]
        self.assertEqual(f["label"], "Potential commitment for human review")
        self.assertIn("not legal advice", f["disclaimer"].lower())
        self.assertTrue(f["expands_existing_commitment"])
        self.assertEqual(f["risk_class"], "CRITICAL")
        self.assertFalse(f["override_allowed"])
        self.assertEqual(f["recommended_reviewer"], "legal")
        self.assertIn("99.9%", f["explanation"])

        risk = compute_risk_assessment("DRAFTED", 0.7, claims, flags)
        self.assertEqual(risk["risk_level"], "CRITICAL")
        self.assertTrue(risk["blocks_auto_approval"])
        self.assertFalse(risk["can_admin_override"])

    def test_04_compound_three_claim_example_checked_independently(self):
        """Prompt's exact 3-claim example splits and verifies each claim against its own passage."""
        compound = (
            "We encrypt all customer data with AES-256, run daily backups and hold ISO 27001 certification."
        )
        parts = decompose_into_atomic_claims(compound)
        self.assertEqual(len(parts), 3, f"Expected 3 atomic claims, got: {parts}")

        verified = verify_answer_claims(compound, self.passages, today=self.today)
        self.assertEqual(len(verified), 3)
        self.assertEqual(verified[0]["status"], "SCOPE_MISMATCH")  # AES-256 prod DBs only
        self.assertEqual(verified[1]["status"], "CONTRADICTED")    # Weekly backups, not daily
        self.assertIn(verified[2]["status"], ("EXPIRED", "CONTRADICTED"))  # ISO 27001 expired

        # Verify each claim cited its OWN distinct document (never one citation for the whole paragraph)
        docs = [c["evidence"]["doc_title"] for c in verified]
        self.assertEqual(len(set(docs)), 3, f"Expected 3 distinct source docs, got {docs}")

    def test_05_non_critical_high_risk_allows_admin_override_but_critical_blocks(self):
        """Admin override allowed on non-critical HIGH risk, disallowed on CRITICAL commitment."""
        overbroad = "We encrypt all customer information with AES-256 at rest."
        claims = verify_answer_claims(overbroad, self.passages, today=self.today)
        flags = inspect_commitments(overbroad, self.passages)
        risk = compute_risk_assessment("DRAFTED", 0.65, claims, flags)
        self.assertEqual(risk["risk_level"], "HIGH")
        self.assertTrue(risk["can_admin_override"])

        # Now test CRITICAL commitment
        bad_sla = "We guarantee 99.99% uptime."
        c2 = verify_answer_claims(bad_sla, self.passages, today=self.today)
        f2 = inspect_commitments(bad_sla, self.passages)
        r2 = compute_risk_assessment("DRAFTED", 0.65, c2, f2)
        self.assertEqual(r2["risk_level"], "CRITICAL")
        self.assertFalse(r2["can_admin_override"])


if __name__ == "__main__":
    unittest.main()
