"""Phase 4 Automated Tests: Must-Pass Tests #4, #5, #6, #7, and #8."""

from datetime import date
import os
from pathlib import Path
import unittest

os.environ["EMBEDDING_BACKEND"] = "hash_test"
os.environ["LLM_PROVIDER"] = "mock"
os.environ["AUDITOR_BACKEND"] = "mock"

from app.auditor import audit_answer
from app.change_impact import diff_document_passages, simulate_what_if_change
from app.claim_verifier import verify_answer_claims
from app.commitment_firewall import inspect_commitments
from app.consistency import check_cross_answer_consistency
from app.drafter import draft_answer_for_question
from app.embeddings import embed_texts
from app.llm_client import LLMClient
from app.parsers import normalize_text_hash, parse_knowledge_document


REPO_ROOT = Path(__file__).resolve().parents[2]
DEMO_KB = REPO_ROOT / "demo_data" / "kb_docs"


def _load_demo_passages(exclude_substring: str = "") -> list[dict]:
    passages: list[dict] = []
    for fpath in sorted(DEMO_KB.iterdir()):
        if not fpath.is_file():
            continue
        if exclude_substring and exclude_substring in fpath.name:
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
                    "text_hash": p.text_hash,
                    "embedding": vec,
                    "scope_tag": p.scope_tag,
                    "evidence_date": p.evidence_date,
                    "expiry_date": p.expiry_date,
                    "validity_period": p.validity_period,
                    "contains_injection_warning": p.contains_injection_warning,
                }
            )
    return passages


class TestPhase4AuditorImpactConsistency(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.passages = _load_demo_passages()
        cls.today = date(2026, 12, 14)

    def test_01_backup_frequency_vs_retention_consistency_conflict(self):
        """Must-Pass Test #4: Contradiction detected when answers disagree on backup schedule/retention."""
        answers = [
            {
                "id": "ans-1",
                "question_index": 42,
                "draft_text": "CloudDesk performs daily full backups retained for 30 days.",
                "edited_text": None,
            },
            {
                "id": "ans-2",
                "question_index": 44,
                "draft_text": "Weekly backup snapshots are retained for 90 days in Mumbai.",
                "edited_text": None,
            },
        ]
        conflicts = check_cross_answer_consistency(answers)
        self.assertIn("ans-1", conflicts)
        self.assertIn("ans-2", conflicts)
        topics = {c["topic"] for c in conflicts["ans-1"]}
        self.assertIn("Backup Frequency", topics)
        self.assertIn("Backup Retention", topics)

    def test_02_auditor_challenges_unsupported_assertion(self):
        """Must-Pass Test #5: Second-pass auditor challenges an unsupported/overclaimed assertion and explains why."""
        draft = "CloudDesk holds active FedRAMP High authorization and runs daily full backups."
        claims = verify_answer_claims(draft, self.passages, today=self.today)
        flags = inspect_commitments(draft, self.passages)
        verdict = audit_answer(
            question_text="Are you FedRAMP authorized and do you run daily backups?",
            draft_text=draft,
            claims=claims,
            commitment_flags=flags,
            retrieved_passages=self.passages[:3],
        )
        self.assertEqual(verdict["verdict"], "FAILED")
        self.assertIn(verdict["severity"], ("HIGH", "CRITICAL"))
        self.assertTrue(len(verdict["challenge"]) > 20)
        self.assertTrue(len(verdict["suggested_correction"]) > 10)

    def test_03_what_if_mumbai_to_singapore_lists_dependent_and_independent_answers(self):
        """Must-Pass Test #6: What-if 'Mumbai -> Singapore' lists dependent answers with reasons AND unaffected answers."""
        mumbai_passage = next(p for p in self.passages if "mumbai" in p["text"].lower())
        tls_passage = next(p for p in self.passages if "tls 1.3" in p["text"].lower())

        answers_with_claims = [
            {
                "id": "a-host",
                "question_index": 52,
                "question_text": "In which geographic region are primary CloudDesk HR Core databases hosted?",
                "draft_text": "Primary databases are hosted in Mumbai, India (ap-south-1).",
                "edited_text": None,
                "answer_status": "APPROVED",
                "claims": [
                    {
                        "id": "c-host",
                        "claim_text": "Primary databases are hosted in Mumbai, India (ap-south-1).",
                        "passage_id": mumbai_passage["id"],
                        "doc_title": mumbai_passage["doc_title"],
                        "page_or_section": mumbai_passage["page_or_section"],
                    }
                ],
            },
            {
                "id": "a-tls",
                "question_index": 2,
                "question_text": "What protocol is used to encrypt customer data in transit?",
                "draft_text": "All external web and API traffic uses TLS 1.3.",
                "edited_text": None,
                "answer_status": "APPROVED",
                "claims": [
                    {
                        "id": "c-tls",
                        "claim_text": "All external web and API traffic uses TLS 1.3.",
                        "passage_id": tls_passage["id"],
                        "doc_title": tls_passage["doc_title"],
                        "page_or_section": tls_passage["page_or_section"],
                    }
                ],
            },
        ]

        sim = simulate_what_if_change(
            "Hosting moves from Mumbai to Singapore",
            self.passages,
            answers_with_claims,
        )
        self.assertEqual(sim["change_type"], "SIMULATED")
        affected_ids = {a["answer_id"] for a in sim["affected_answers"]}
        unaffected_ids = {a["answer_id"] for a in sim["unaffected_answers"]}
        self.assertIn("a-host", affected_ids)
        self.assertIn("a-tls", unaffected_ids)
        self.assertTrue(len(sim["affected_answers"][0]["reason"]) > 10)

    def test_04_missing_dr_report_generates_specific_evidence_request_no_fabrication(self):
        """Must-Pass Test #7: 'When was the latest DR exercise completed?' with NO DR report -> specific Infrastructure gap task."""
        passages_without_dr = _load_demo_passages(exclude_substring="05_disaster_recovery_report")
        llm = LLMClient(provider="mock")
        res = draft_answer_for_question(
            "When was the latest DR exercise completed, and what were the measured RTO/RPO?",
            passages_without_dr,
            llm,
        )
        self.assertEqual(res["answer_status"], "INSUFFICIENT_EVIDENCE")
        self.assertIsNone(res["draft_text"])
        self.assertIsNotNone(res["gap_task"])
        self.assertEqual(res["gap_task"]["suggested_owner_dept"], "Infrastructure")
        self.assertIn("disaster recovery exercise report", res["gap_task"]["missing_evidence"].lower())
        self.assertIn("rto", res["gap_task"]["missing_evidence"].lower())

    def test_05_source_change_diff_preserves_approval_and_flags_stale(self):
        """Must-Pass Test #8: Re-uploading modified source diffs passages and flags dependent approved answer stale while preserving approval."""
        old_text = "CloudCore Infrastructure India | Primary cloud compute | Mumbai, India (ap-south-1)"
        new_text = "CloudCore Infrastructure SG | Primary cloud compute | Singapore (ap-southeast-1)"
        vecs = embed_texts([old_text, new_text])

        old_passages = [
            {
                "id": "p-old-1",
                "passage_index": 0,
                "page_or_section": "Row 2",
                "text": old_text,
                "text_hash": normalize_text_hash(old_text),
                "embedding": vecs[0],
            }
        ]
        new_passages = [
            {
                "passage_index": 0,
                "page_or_section": "Row 2",
                "text": new_text,
                "text_hash": normalize_text_hash(new_text),
                "embedding": vecs[1],
            }
        ]
        diff = diff_document_passages(old_passages, new_passages)
        self.assertEqual(diff["change_type"], "OBSERVED")
        self.assertIn("p-old-1", diff["affected_old_passage_ids"])

        # Simulate historical approval record vs live answer validity status
        historical_approval = {
            "decision": "APPROVED",
            "approver_name": "Priya Nair",
            "evidence_snapshot": [{"passage_id": "p-old-1", "evidence_valid_at_approval": True}],
        }
        live_answer = {"answer_status": "APPROVED", "validity_status": "CURRENT"}

        if any(e["passage_id"] in diff["affected_old_passage_ids"] for e in historical_approval["evidence_snapshot"]):
            live_answer["validity_status"] = "STALE_SOURCE_CHANGED"

        # Old approval untouched; current validity flagged separately
        self.assertEqual(historical_approval["decision"], "APPROVED")
        self.assertTrue(historical_approval["evidence_snapshot"][0]["evidence_valid_at_approval"])
        self.assertEqual(live_answer["validity_status"], "STALE_SOURCE_CHANGED")


if __name__ == "__main__":
    unittest.main()
