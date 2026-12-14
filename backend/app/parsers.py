"""Document parsers (PDF, DOCX, TXT, CSV) with logical chunking and regex metadata extraction."""

import csv
import hashlib
import io
import re
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path
from typing import Optional

from docx import Document as DocxDocument

from app.security import detect_prompt_injection

try:
    import fitz  # PyMuPDF (primary stack parser)
except ImportError:
    fitz = None

try:
    from pypdf import PdfReader
except ImportError:
    PdfReader = None


@dataclass
class ParsedPassage:
    passage_index: int
    page_or_section: str
    text: str
    text_hash: str
    scope_tag: Optional[str] = None
    evidence_date: Optional[date] = None
    expiry_date: Optional[date] = None
    validity_period: Optional[str] = None
    contains_injection_warning: bool = False


@dataclass
class ParsedDocument:
    passages: list[ParsedPassage]
    effective_date: Optional[date] = None
    expiry_date: Optional[date] = None
    validity_period: Optional[str] = None
    scope_tag: Optional[str] = None


def normalize_text_hash(text: str) -> str:
    norm = re.sub(r"\s+", " ", text.strip().lower())
    return hashlib.sha256(norm.encode("utf-8")).hexdigest()


_DATE_PATTERNS = [
    (r"\b(\d{4}-\d{2}-\d{2})\b", "%Y-%m-%d"),
    (r"\b(\d{2}/\d{2}/\d{4})\b", "%m/%d/%Y"),
    (
        r"\b((?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s+\d{4})\b",
        "%B %d, %Y",
    ),
    (
        r"\b((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},\s+\d{4})\b",
        "%b %d, %Y",
    ),
]


def _parse_first_date(snippet: str) -> Optional[date]:
    for pattern, fmt in _DATE_PATTERNS:
        m = re.search(pattern, snippet, re.I)
        if m:
            try:
                return datetime.strptime(m.group(1), fmt).date()
            except ValueError:
                continue
    return None


def extract_metadata_regex(text: str) -> dict:
    """Deterministically extract dates, validity period, and scope tags from document text.

    Python code (never the LLM) later enforces expiry and scope rules against these fields.
    """
    effective_date: Optional[date] = None
    expiry_date: Optional[date] = None
    validity_period: Optional[str] = None
    scope_tag: Optional[str] = None

    # 1. Effective / Issue / Test / Last Reviewed date
    eff_match = re.search(
        r"(?:effective\s+date|issue\s+date|issued\s+on|last\s+reviewed|test\s+date|date\s+of\s+test|document\s+date)\s*[:\-]\s*([^\n;]{4,45})",
        text,
        re.I,
    )
    if eff_match:
        effective_date = _parse_first_date(eff_match.group(1))

    # 2. Expiry / Valid Until date
    exp_match = re.search(
        r"(?:expiry\s+date|expiration\s+date|valid\s+until|valid\s+through|expires\s+on|expires)\s*[:\-]?\s*([^\n;]{4,45})",
        text,
        re.I,
    )
    if exp_match:
        expiry_date = _parse_first_date(exp_match.group(1))

    # 3. Validity period (explicit range or label)
    val_match = re.search(
        r"(?:validity\s+period|valid\s+from)\s*[:\-]?\s*([^\n]{5,80})",
        text,
        re.I,
    )
    if val_match:
        validity_period = val_match.group(1).strip().rstrip(".")
        dates_in_period = []
        for pattern, fmt in _DATE_PATTERNS:
            for m in re.finditer(pattern, validity_period, re.I):
                try:
                    dates_in_period.append(datetime.strptime(m.group(1), fmt).date())
                except ValueError:
                    pass
        if len(dates_in_period) >= 2:
            dates_in_period.sort()
            effective_date = effective_date or dates_in_period[0]
            expiry_date = expiry_date or dates_in_period[-1]

    # 4. Explicit Scope line
    scope_match = re.search(
        r"(?:^|\n)\s*(?:scope|applicable\s+scope|applies\s+to|tier\s+applicability)\s*[:\-]\s*([^\n]{3,120})",
        text,
        re.I,
    )
    if scope_match:
        scope_tag = scope_match.group(1).strip().rstrip(".")

    return {
        "effective_date": effective_date,
        "expiry_date": expiry_date,
        "validity_period": validity_period,
        "scope_tag": scope_tag,
    }


def _chunk_blocks(
    raw_sections: list[tuple[str, str]],
    max_chars: int = 900,
) -> list[tuple[str, str]]:
    """Split logical sections into readable, heading-anchored passages (no sliding-window drift)."""
    chunks: list[tuple[str, str]] = []
    for location, body in raw_sections:
        paragraphs = [p.strip() for p in re.split(r"\n\s*\n", body) if p.strip()]
        buf = ""
        part = 1
        for para in paragraphs:
            if buf and len(buf) + len(para) + 2 > max_chars:
                label = location if part == 1 else f"{location} (Part {part})"
                chunks.append((label, buf))
                buf = para
                part += 1
            else:
                buf = f"{buf}\n\n{para}" if buf else para
        if buf:
            label = location if part == 1 else f"{location} (Part {part})"
            chunks.append((label, buf))
    return chunks


def parse_pdf(file_path: Path) -> list[tuple[str, str]]:
    sections: list[tuple[str, str]] = []
    if fitz is not None:
        with fitz.open(str(file_path)) as doc:
            for idx, page in enumerate(doc, start=1):
                txt = (page.get_text("text") or "").strip()
                if txt:
                    sections.append((f"Page {idx}", txt))
        return sections

    if PdfReader is not None:
        reader = PdfReader(str(file_path))
        for idx, page in enumerate(reader.pages, start=1):
            txt = (page.extract_text() or "").strip()
            if txt:
                sections.append((f"Page {idx}", txt))
        return sections

    raise RuntimeError("No PDF parser installed. Install pymupdf (`pip install pymupdf`).")


def parse_docx(file_path: Path) -> list[tuple[str, str]]:
    doc = DocxDocument(str(file_path))
    sections: list[tuple[str, str]] = []
    current_heading = "Section 1"
    current_lines: list[str] = []

    for para in doc.paragraphs:
        text = para.text.strip()
        if not text:
            continue
        style_name = (para.style.name or "").lower() if para.style else ""
        if "heading" in style_name or re.match(r"^\d+(\.\d+)*\s+[A-Z]", text):
            if current_lines:
                sections.append((current_heading, "\n\n".join(current_lines)))
                current_lines = []
            current_heading = text[:120]
        else:
            current_lines.append(text)

    if current_lines:
        sections.append((current_heading, "\n\n".join(current_lines)))

    # Also extract tables so policy/subprocessor matrices are never missed
    for t_idx, table in enumerate(doc.tables, start=1):
        rows_txt = []
        headers = [cell.text.strip() for cell in table.rows[0].cells] if table.rows else []
        for r_idx, row in enumerate(table.rows[1:], start=1):
            vals = [cell.text.strip() for cell in row.cells]
            if any(vals):
                pairs = [
                    f"{headers[i] if i < len(headers) and headers[i] else f'Col{i+1}'}: {v}"
                    for i, v in enumerate(vals)
                    if v
                ]
                rows_txt.append(" | ".join(pairs))
        if rows_txt:
            sections.append((f"Table {t_idx}", "\n\n".join(rows_txt)))

    return sections


def parse_txt(file_path: Path) -> list[tuple[str, str]]:
    raw = file_path.read_text(encoding="utf-8", errors="replace")
    sections: list[tuple[str, str]] = []
    current_heading = "Section 1"
    current_lines: list[str] = []

    for line in raw.splitlines():
        stripped = line.strip()
        if re.match(r"^(#{1,3}\s+|\d+\.\s+[A-Z])", stripped):
            if current_lines:
                sections.append((current_heading, "\n".join(current_lines).strip()))
                current_lines = []
            current_heading = stripped.lstrip("# ").strip()[:120]
        else:
            current_lines.append(line)

    if current_lines and "\n".join(current_lines).strip():
        sections.append((current_heading, "\n".join(current_lines).strip()))

    return sections


def parse_csv_kb(file_path: Path) -> list[tuple[str, str]]:
    raw = file_path.read_text(encoding="utf-8", errors="replace")
    reader = csv.DictReader(io.StringIO(raw))
    sections: list[tuple[str, str]] = []
    for idx, row in enumerate(reader, start=2):
        parts = [f"{k.strip()}: {(v or '').strip()}" for k, v in row.items() if k and (v or "").strip()]
        if parts:
            sections.append((f"Row {idx}", " | ".join(parts)))
    return sections


def parse_knowledge_document(file_path: Path) -> ParsedDocument:
    """Parse PDF/DOCX/TXT/CSV into passages + extracted document/passage metadata."""
    ext = file_path.suffix.lower()
    if ext == ".pdf":
        raw_sections = parse_pdf(file_path)
    elif ext == ".docx":
        raw_sections = parse_docx(file_path)
    elif ext == ".txt":
        raw_sections = parse_txt(file_path)
    elif ext == ".csv":
        raw_sections = parse_csv_kb(file_path)
    else:
        raise ValueError(f"Unsupported knowledge document extension: {ext}")

    full_text = "\n\n".join(body for _, body in raw_sections)
    doc_meta = extract_metadata_regex(full_text)

    chunked = _chunk_blocks(raw_sections)
    passages: list[ParsedPassage] = []
    for idx, (loc, txt) in enumerate(chunked):
        p_meta = extract_metadata_regex(txt)
        passages.append(
            ParsedPassage(
                passage_index=idx,
                page_or_section=loc,
                text=txt,
                text_hash=normalize_text_hash(txt),
                scope_tag=p_meta["scope_tag"] or doc_meta["scope_tag"],
                evidence_date=p_meta["effective_date"] or doc_meta["effective_date"],
                expiry_date=p_meta["expiry_date"] or doc_meta["expiry_date"],
                validity_period=p_meta["validity_period"] or doc_meta["validity_period"],
                contains_injection_warning=detect_prompt_injection(txt),
            )
        )

    return ParsedDocument(
        passages=passages,
        effective_date=doc_meta["effective_date"],
        expiry_date=doc_meta["expiry_date"],
        validity_period=doc_meta["validity_period"],
        scope_tag=doc_meta["scope_tag"],
    )
