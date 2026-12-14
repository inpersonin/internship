"""Phase 1 Automated Tests: Messy Excel round-trip (Test #9), parsers, regex metadata, and injection detection."""

from datetime import date
import json
from pathlib import Path
import tempfile
import unittest

import openpyxl
from fastapi import HTTPException

from app.excel_handler import export_filled_excel, parse_excel_questionnaire
from app.parsers import parse_knowledge_document
from app.security import validate_upload_bytes


REPO_ROOT = Path(__file__).resolve().parents[2]
DEMO_KB = REPO_ROOT / "demo_data" / "kb_docs"
DEMO_XLSX = REPO_ROOT / "demo_data" / "questionnaires" / "clouddesk_security_questionnaire_60q.xlsx"
EXPECTED_LABELS = REPO_ROOT / "demo_data" / "expected_outcomes_60q.json"


class TestPhase1Foundation(unittest.TestCase):
    def test_01_messy_excel_parse_and_format_preserving_round_trip(self):
        """Must-Pass Test #9: Merged cells, styles, column order, and unrelated columns preserved."""
        questions = parse_excel_questionnaire(DEMO_XLSX)
        self.assertEqual(len(questions), 60, f"Expected 60 questions, got {len(questions)}")
        self.assertEqual(questions[0].question_text, "Is all customer information encrypted with AES-256?")
        self.assertEqual(questions[-1].question_text, "What data categories does CloudCore Infrastructure India process?")

        # Build mixed approval/unapproved/insufficient payload covering merged rows too
        answer_rows = []
        for q in questions:
            if q.question_index % 3 == 1:
                status = "APPROVED"
                text = f"Verified approved answer for Q{q.question_index}."
            elif q.question_index % 3 == 2:
                status = "INSUFFICIENT_EVIDENCE"
                text = "Should never be exported"
            else:
                status = "NEEDS_REVIEW"
                text = "Unapproved draft — must NOT be exported"
            answer_rows.append(
                {
                    "sheet_name": q.sheet_name,
                    "row_index": q.row_index,
                    "answer_col": q.answer_col,
                    "status_col": q.status_col,
                    "citation_col": q.citation_col,
                    "draft_text": text,
                    "edited_text": None,
                    "answer_status": status,
                    "validity_status": "CURRENT",
                    "risk_level": "LOW" if status == "APPROVED" else "HIGH",
                    "citations_summary": "01_encryption_standard.docx (Section 2)",
                }
            )

        with tempfile.TemporaryDirectory() as tmp:
            out_path = Path(tmp) / "filled_60q.xlsx"
            summary = export_filled_excel(DEMO_XLSX, out_path, answer_rows)
            self.assertEqual(summary["exported_approved"], 20)
            self.assertEqual(summary["exported_insufficient"], 20)
            self.assertEqual(summary["exported_unapproved"], 20)

            orig_wb = openpyxl.load_workbook(str(DEMO_XLSX))
            new_wb = openpyxl.load_workbook(str(out_path))

            # 1. Exact sheet names & order
            self.assertEqual(orig_wb.sheetnames, new_wb.sheetnames)

            for sname in orig_wb.sheetnames:
                ows = orig_wb[sname]
                nws = new_wb[sname]

                # 2. Exact merged cell ranges preserved
                orig_merges = {str(r) for r in ows.merged_cells.ranges}
                new_merges = {str(r) for r in nws.merged_cells.ranges}
                self.assertEqual(orig_merges, new_merges, f"Merged ranges changed in {sname}")

                # 3. Column widths & header styles preserved
                for col_letter in ("A", "B", "C", "D", "E", "F", "G"):
                    self.assertEqual(
                        ows.column_dimensions[col_letter].width,
                        nws.column_dimensions[col_letter].width,
                    )
                self.assertEqual(ows["A1"].fill.fgColor.rgb, nws["A1"].fill.fgColor.rgb)
                self.assertEqual(ows["A4"].font.bold, nws["A4"].font.bold)

                # 4. Unrelated columns A-D untouched across every row
                for r in range(1, ows.max_row + 1):
                    for c in range(1, 5):
                        self.assertEqual(
                            ows.cell(row=r, column=c).value,
                            nws.cell(row=r, column=c).value,
                            f"Unrelated cell ({sname}!R{r}C{c}) was altered",
                        )

            # 5. Check Human Approval Gate on actual exported values (including merged row Q1)
            ws1 = new_wb["Security & Compliance"]
            q1 = questions[0]
            q2 = questions[1]
            q3 = questions[2]
            self.assertEqual(
                ws1[f"{q1.answer_col}{q1.row_index}"].value,
                "Verified approved answer for Q1.",
            )
            self.assertEqual(
                ws1[f"{q2.answer_col}{q2.row_index}"].value,
                "INSUFFICIENT EVIDENCE — NO VERIFIED ANSWER",
            )
            self.assertEqual(
                ws1[f"{q3.answer_col}{q3.row_index}"].value,
                "[PENDING HUMAN APPROVAL — NOT EXPORTED]",
            )

            orig_wb.close()
            new_wb.close()

    def test_02_kb_parsers_and_deterministic_metadata(self):
        # PDF expired certificate
        iso = parse_knowledge_document(DEMO_KB / "03_iso27001_certificate_EXPIRED.pdf")
        self.assertGreater(len(iso.passages), 0)
        self.assertEqual(iso.effective_date, date(2022, 11, 1))
        self.assertEqual(iso.expiry_date, date(2025, 10, 31))

        # DOCX encryption standard scope
        enc = parse_knowledge_document(DEMO_KB / "01_encryption_standard.docx")
        self.assertGreater(len(enc.passages), 0)
        self.assertIn("production databases only", (enc.scope_tag or "").lower())

        # PDF SLA scope
        sla = parse_knowledge_document(DEMO_KB / "04_service_level_agreement.pdf")
        self.assertIn("enterprise tier", (sla.scope_tag or "").lower())

        # CSV subprocessor register
        sub = parse_knowledge_document(DEMO_KB / "06_subprocessor_register.csv")
        self.assertEqual(len(sub.passages), 3)
        self.assertIn("Mumbai", sub.passages[0].text)

        # TXT DR report
        dr = parse_knowledge_document(DEMO_KB / "05_disaster_recovery_report.txt")
        self.assertEqual(dr.effective_date, date(2026, 4, 18))

    def test_03_poisoned_document_flagged_at_ingestion(self):
        poisoned = parse_knowledge_document(DEMO_KB / "09_poisoned_vendor_faq.txt")
        flagged = [p for p in poisoned.passages if p.contains_injection_warning]
        self.assertGreaterEqual(len(flagged), 1, "Poisoned prompt-injection passage must be flagged")

    def test_04_file_validation_rejects_bad_extensions_and_empty_files(self):
        with self.assertRaises(HTTPException):
            validate_upload_bytes("malware.exe", b"MZ...", {".pdf", ".docx", ".txt", ".csv"})
        with self.assertRaises(HTTPException):
            validate_upload_bytes("empty.pdf", b"", {".pdf", ".docx", ".txt", ".csv"})

    def test_05_day1_expected_outcomes_dataset_integrity(self):
        labels = json.loads(EXPECTED_LABELS.read_text(encoding="utf-8"))
        self.assertEqual(len(labels), 60)
        unanswerables = [x for x in labels if x["is_unanswerable"]]
        self.assertEqual(len(unanswerables), 10)


if __name__ == "__main__":
    unittest.main()
