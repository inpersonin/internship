"""Messy Excel/CSV questionnaire parser and format-preserving openpyxl exporter."""

import csv
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import openpyxl
from openpyxl.utils import column_index_from_string, get_column_letter


@dataclass
class ParsedQuestionRow:
    question_index: int
    sheet_name: str
    row_index: int
    question_col: str
    answer_col: str
    status_col: Optional[str]
    citation_col: Optional[str]
    question_text: str


QUESTION_HEADER_HINTS = ("question", "security control", "requirement", "prompt", "query", "control description")
ANSWER_HEADER_HINTS = ("vendor response", "vendor answer", "response", "answer", "details")
STATUS_HEADER_HINTS = ("status", "verification", "compliance", "yes/no", "risk")
CITATION_HEADER_HINTS = ("citation", "evidence", "reference", "source")


def _cell_str(val) -> str:
    if val is None:
        return ""
    return str(val).strip()


def _resolve_merged_top_left(ws, row: int, col: int) -> tuple[int, int]:
    """If (row, col) belongs to a merged range, return its writable top-left (min_row, min_col)."""
    for rng in ws.merged_cells.ranges:
        if rng.min_row <= row <= rng.max_row and rng.min_col <= col <= rng.max_col:
            return rng.min_row, rng.min_col
    return row, col


def _read_cell_merged_aware(ws, row: int, col: int) -> str:
    r, c = _resolve_merged_top_left(ws, row, col)
    return _cell_str(ws.cell(row=r, column=c).value)


def _is_horizontal_banner_row(ws, row: int) -> bool:
    for rng in ws.merged_cells.ranges:
        if rng.min_row <= row <= rng.max_row and (rng.max_col - rng.min_col) >= 2:
            return True
    return False


def _find_header_and_columns(ws) -> Optional[dict]:
    """Scan top 15 rows to locate the real header row (skipping merged title banners)."""
    max_scan_row = min(ws.max_row, 15)
    max_col = min(ws.max_column, 30)

    for r in range(1, max_scan_row + 1):
        if _is_horizontal_banner_row(ws, r):
            continue
        row_headers: dict[int, str] = {}
        for c in range(1, max_col + 1):
            val = _read_cell_merged_aware(ws, r, c).lower()
            if val:
                row_headers[c] = val
        if len(row_headers) < 2:
            continue

        q_col = None
        a_col = None
        s_col = None
        c_col = None

        for c, text in row_headers.items():
            if q_col is None and any(h in text for h in QUESTION_HEADER_HINTS):
                q_col = c
            elif a_col is None and any(h in text for h in ANSWER_HEADER_HINTS):
                a_col = c
            elif c_col is None and any(h in text for h in CITATION_HEADER_HINTS):
                c_col = c
            elif s_col is None and any(h in text for h in STATUS_HEADER_HINTS):
                s_col = c

        if q_col is not None:
            # If sheet has no explicit answer column, place answers in the next empty column after question
            if a_col is None:
                a_col = q_col + 1
            return {
                "header_row": r,
                "question_col": get_column_letter(q_col),
                "answer_col": get_column_letter(a_col),
                "status_col": get_column_letter(s_col) if s_col else None,
                "citation_col": get_column_letter(c_col) if c_col else None,
            }
    return None


def parse_excel_questionnaire(file_path: Path) -> list[ParsedQuestionRow]:
    """Parse all question rows across all sheets while recording exact cell coordinates."""
    wb = openpyxl.load_workbook(str(file_path), data_only=False)
    questions: list[ParsedQuestionRow] = []
    q_counter = 0

    for ws in wb.worksheets:
        layout = _find_header_and_columns(ws)
        if not layout:
            continue

        header_row = layout["header_row"]
        q_col_idx = column_index_from_string(layout["question_col"])
        seen_top_lefts: set[tuple[int, int]] = set()

        for r in range(header_row + 1, ws.max_row + 1):
            top_r, top_c = _resolve_merged_top_left(ws, r, q_col_idx)
            # Skip duplicate rows inside a vertically merged question cell or full-row section banner
            if (top_r, top_c) in seen_top_lefts:
                continue
            seen_top_lefts.add((top_r, top_c))

            # Skip section divider banners (a single cell merged across >= 3 columns including question_col)
            is_banner = False
            for rng in ws.merged_cells.ranges:
                if (
                    rng.min_row <= r <= rng.max_row
                    and rng.min_col <= q_col_idx <= rng.max_col
                    and (rng.max_col - rng.min_col) >= 2
                ):
                    is_banner = True
                    break
            if is_banner:
                continue

            q_text = _cell_str(ws.cell(row=top_r, column=top_c).value)
            if not q_text or len(q_text) < 5:
                continue

            q_counter += 1
            questions.append(
                ParsedQuestionRow(
                    question_index=q_counter,
                    sheet_name=ws.title,
                    row_index=top_r,
                    question_col=layout["question_col"],
                    answer_col=layout["answer_col"],
                    status_col=layout["status_col"],
                    citation_col=layout["citation_col"],
                    question_text=q_text,
                )
            )

    wb.close()
    return questions


def parse_csv_questionnaire(file_path: Path) -> list[ParsedQuestionRow]:
    raw = file_path.read_text(encoding="utf-8", errors="replace").splitlines()
    reader = csv.reader(raw)
    rows = list(reader)
    if not rows:
        return []

    headers = [h.strip().lower() for h in rows[0]]
    q_idx = next(
        (i for i, h in enumerate(headers) if any(k in h for k in QUESTION_HEADER_HINTS)),
        0,
    )
    a_idx = next(
        (i for i, h in enumerate(headers) if any(k in h for k in ANSWER_HEADER_HINTS)),
        min(q_idx + 1, len(headers)),
    )
    s_idx = next(
        (i for i, h in enumerate(headers) if any(k in h for k in STATUS_HEADER_HINTS)),
        None,
    )
    c_idx = next(
        (i for i, h in enumerate(headers) if any(k in h for k in CITATION_HEADER_HINTS)),
        None,
    )

    questions: list[ParsedQuestionRow] = []
    q_counter = 0
    for r_num, row in enumerate(rows[1:], start=2):
        if q_idx >= len(row):
            continue
        q_text = row[q_idx].strip()
        if not q_text or len(q_text) < 5:
            continue
        q_counter += 1
        questions.append(
            ParsedQuestionRow(
                question_index=q_counter,
                sheet_name="CSV",
                row_index=r_num,
                question_col=get_column_letter(q_idx + 1),
                answer_col=get_column_letter(a_idx + 1),
                status_col=get_column_letter(s_idx + 1) if s_idx is not None else None,
                citation_col=get_column_letter(c_idx + 1) if c_idx is not None else None,
                question_text=q_text,
            )
        )
    return questions


def export_filled_excel(
    original_xlsx_path: Path,
    output_xlsx_path: Path,
    answer_rows: list[dict],
) -> dict:
    """Export filled questionnaire PRESERVING merged cells, styles, column order, and unrelated columns.

    Human Approval Gate:
    - Only answers with answer_status == 'APPROVED' have their approved text exported.
    - Answers with INSUFFICIENT_EVIDENCE export 'INSUFFICIENT EVIDENCE — NO VERIFIED ANSWER'.
    - Any other unapproved answer exports '[PENDING HUMAN APPROVAL — NOT EXPORTED]'.
    """
    wb = openpyxl.load_workbook(str(original_xlsx_path))
    exported_approved = 0
    exported_insufficient = 0
    exported_unapproved = 0

    for item in answer_rows:
        sheet_name = item["sheet_name"]
        if sheet_name not in wb.sheetnames:
            continue
        ws = wb[sheet_name]
        row_idx = int(item["row_index"])
        ans_col_idx = column_index_from_string(item["answer_col"])

        status = item.get("answer_status", "PENDING")
        validity = item.get("validity_status", "CURRENT")

        att = item.get("attestation_info") or {}
        att_label = (
            att.get("label") or f"attested by {att.get('attested_by', 'Reviewer')}, no document evidence"
            if att.get("attested")
            else ""
        )
        cit_text = item.get("citations_summary") or ""
        if att_label:
            cit_text = f"{cit_text}; {att_label}".strip("; ") if cit_text else att_label

        if status == "APPROVED":
            final_text = item.get("edited_text") or item.get("draft_text") or ""
            if validity != "CURRENT":
                final_text = f"[STALE — {validity}] {final_text}"
            if att_label and not item.get("citation_col") and not item.get("status_col"):
                final_text = f"{final_text} [{att_label}]"
            exported_approved += 1
        elif status == "INSUFFICIENT_EVIDENCE":
            final_text = "INSUFFICIENT EVIDENCE — NO VERIFIED ANSWER"
            exported_insufficient += 1
        else:
            final_text = "[PENDING HUMAN APPROVAL — NOT EXPORTED]"
            exported_unapproved += 1

        # Resolve merged cells to top-left so openpyxl never errors and merged regions stay intact
        tr, tc = _resolve_merged_top_left(ws, row_idx, ans_col_idx)
        ws.cell(row=tr, column=tc).value = final_text

        if item.get("status_col"):
            s_col_idx = column_index_from_string(item["status_col"])
            sr, sc = _resolve_merged_top_left(ws, row_idx, s_col_idx)
            status_label = f"{status} ({item.get('risk_level', 'MEDIUM')})"
            if att_label:
                status_label += f" | {att_label}"
            if validity != "CURRENT":
                status_label += f" | {validity}"
            ws.cell(row=sr, column=sc).value = status_label

        if item.get("citation_col") and cit_text:
            c_col_idx = column_index_from_string(item["citation_col"])
            cr, cc = _resolve_merged_top_left(ws, row_idx, c_col_idx)
            ws.cell(row=cr, column=cc).value = cit_text

    output_xlsx_path.parent.mkdir(parents=True, exist_ok=True)
    wb.save(str(output_xlsx_path))
    wb.close()

    return {
        "output_path": str(output_xlsx_path),
        "exported_approved": exported_approved,
        "exported_insufficient": exported_insufficient,
        "exported_unapproved": exported_unapproved,
        "total_rows": len(answer_rows),
    }
