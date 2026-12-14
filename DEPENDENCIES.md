# ProofGuard AI — Dependencies Disclosure

Every dependency is listed honestly with its purpose, whether it was part of the initial stack or added with approval, and the simplest alternative.

## Backend (Python 3.11+)

| Package | Why It Is Needed | Simplest Alternative | New / Approved |
|---|---|---|---|
| `fastapi` | REST API framework with automatic OpenAPI docs and Pydantic validation | Flask / stdlib `http.server` | Core stack |
| `pydantic` | Strict request/response validation and settings schemas | Python `dataclasses` + manual checks | Core stack |
| `uvicorn` | ASGI server to run FastAPI in local dev and Docker/HF Spaces | `hypercorn` | Approved in Phase 0 |
| `python-multipart` | Required by FastAPI to accept multipart/form-data file uploads | Base64 JSON upload payloads | Approved in Phase 0 |
| `psycopg[binary]` | Plain SQL PostgreSQL driver (no ORM) | `psycopg2-binary` | Core stack |
| `requests` | Synchronous HTTP client for provider-agnostic LLM API calls | stdlib `urllib.request` | Approved in Phase 0 |
| `numpy` | Exact cosine similarity retrieval over stored Postgres float arrays | Pure Python dot-product loop | Core stack |
| `sentence-transformers` | Local Hugging Face embedding model (`BAAI/bge-small-en-v1.5`) | Raw `transformers` + manual mean pooling | Core stack |
| `pymupdf` (`fitz`) | Fast page-accurate PDF text extraction | `pdfplumber` / `pypdf` | Core stack |
| `python-docx` | Extract paragraphs and tables from `.docx` files | `zipfile` + `xml.etree` | Core stack |
| `openpyxl` | Parse and format-preserving export of `.xlsx` workbooks (merged cells, styles) | None for in-place `.xlsx` preservation | Core stack |
| `pandas` | Convenient CSV ingestion and evaluation metrics tabulation | stdlib `csv` | Core stack |
| `pytest` | Automated backend test runner for all 11 must-pass tests | stdlib `unittest` | Core stack |

## Frontend (JavaScript — No TypeScript)

| Package | Why It Is Needed | Simplest Alternative | New / Approved |
|---|---|---|---|
| `react` (19) & `react-dom` (19) | Component-based enterprise UI with state-based navigation (no router) | Vanilla DOM JS | Core stack |
| `vite` | Fast dev server and static build for GitHub Pages | Parcel / webpack | Core stack |
| `tailwindcss` (v4) & `@tailwindcss/vite` | Utility-first styling, simple bar/count visuals (no chart/animation libs) | Plain CSS | Core stack |

## Optional / Dev-Only

| Package | Why It Is Needed | Simplest Alternative | New / Approved |
|---|---|---|---|
| `transformers` / `torch` | Already pulled by `sentence-transformers`; used optionally if `AUDITOR_BACKEND=local_qwen` | Default Gemini API auditor | Core stack (optional flag) |
| `fpdf2` | Used only inside `demo_data/generate_demo_data.py` to generate synthetic CloudDesk PDF fixtures | Hand-crafted `.txt`/`.docx` demo files | Dev fixture generator only |
