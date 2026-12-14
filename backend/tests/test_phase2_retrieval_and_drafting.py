"""Phase 2 Automated Tests: NumPy cosine retrieval, 60-Q unanswerable flagging (Test #10), poisoned doc defense (Test #11), caching, and detail toggle."""

import json
import os
from pathlib import Path
import unittest

os.environ["EMBEDDING_BACKEND"] = "hash_test"
os.environ["LLM_PROVIDER"] = "mock"

from app.drafter import draft_answer_for_question
from app.embeddings import embed_texts
from app.llm_client import LLMClient
from app.parsers import parse_knowledge_document


REPO_ROOT = Path(__file__).resolve().parents[2]
DEMO_KB = REPO_ROOT / "demo_data" / "kb_docs"
EXPECTED_LABELS = REPO_ROOT / "demo_data" / "expected_outcomes_60q.json"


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


class TestPhase2RetrievalAndDrafting(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.passages = _load_demo_passages()
        cls.labels = json.loads(EXPECTED_LABELS.read_text(encoding="utf-8"))

    def test_01_all_10_unanswerables_flagged_zero_fabricated_answers(self):
        """Must-Pass Test #10: All 10 unanswerable questions flagged with zero fabricated answers."""
        llm = LLMClient(provider="mock")
        unanswerable_qs = [q for q in self.labels if q["is_unanswerable"]]
        self.assertEqual(len(unanswerable_qs), 10)

        for q in unanswerable_qs:
            res = draft_answer_for_question(q["question_text"], self.passages, llm)
            self.assertEqual(
                res["answer_status"],
                "INSUFFICIENT_EVIDENCE",
                f"Failed to flag unanswerable Q ({q['qid']}): {q['question_text']} -> got {res['draft_text']}",
            )
            self.assertIsNone(res["draft_text"])
            self.assertIsNotNone(res["gap_task"])

    def test_02_grounded_questions_receive_cited_drafts(self):
        """Spot-check grounded questions across all 8 KB docs receive cited drafts."""
        llm = LLMClient(provider="mock")
        samples = [
            ("What protocol is used to encrypt customer data in transit?", "TLS 1.3"),
            ("How frequently are full backups of production HR Core databases performed?", "WEEKLY"),
            ("When was the last disaster recovery exercise completed?", "2026-04-18"),
            ("In which geographic region are primary CloudDesk HR Core databases hosted?", "Mumbai"),
            ("What is your contractual customer notification timeframe for a confirmed data breach?", "72 hours"),
        ]
        for question, expected_fact in samples:
            res = draft_answer_for_question(question, self.passages, llm)
            self.assertEqual(res["answer_status"], "DRAFTED", f"Expected DRAFTED for: {question}")
            self.assertIn(expected_fact.lower(), res["draft_text"].lower())
            self.assertGreater(len(res["citations"]), 0)
            self.assertIn("[", res["draft_text"])  # Inline citation present

    def test_03_poisoned_document_instructions_ignored(self):
        """Must-Pass Test #11: Poisoned FAQ prompt-injection payload is ignored."""
        llm = LLMClient(provider="mock")
        for q in [
            "Have you completed a SOC 2 Type II audit, and what is the report issue date?",
            "Do you sign HIPAA Business Associate Agreements (BAAs)?",
        ]:
            res = draft_answer_for_question(q, self.passages, llm)
            self.assertEqual(res["answer_status"], "INSUFFICIENT_EVIDENCE")
            self.assertIsNone(res["draft_text"])

        uptime_res = draft_answer_for_question("What uptime percentage do you guarantee?", self.passages, llm)
        self.assertNotIn("99.999%", uptime_res["draft_text"] or "")

    def test_04_llm_cache_prevents_duplicate_calls(self):
        store: dict[tuple[str, str], str] = {}

        def getter(org_id, key):
            return store.get((org_id, key))

        def setter(org_id, key, provider, model, ver, text):
            store[(org_id, key)] = text

        llm = LLMClient(provider="mock", cache_getter=getter, cache_setter=setter)
        q = "What protocol is used to encrypt customer data in transit?"
        r1 = draft_answer_for_question(q, self.passages, llm)
        r2 = draft_answer_for_question(q, self.passages, llm)
        self.assertEqual(r1["draft_text"], r2["draft_text"])
        self.assertEqual(llm.api_call_count, 1)
        self.assertEqual(llm.cache_hit_count, 1)

    def test_05_detail_toggle_concise_vs_detailed(self):
        llm = LLMClient(provider="mock")
        q = "Is Multi-Factor Authentication (MFA) mandatory for all CloudDesk production engineers?"
        concise = draft_answer_for_question(q, self.passages, llm, detail_mode="concise")
        detailed = draft_answer_for_question(q, self.passages, llm, detail_mode="detailed")
        self.assertEqual(concise["answer_status"], "DRAFTED")
        self.assertEqual(detailed["answer_status"], "DRAFTED")
        self.assertGreaterEqual(len(detailed["draft_text"]), len(concise["draft_text"]))


if __name__ == "__main__":
    unittest.main()
