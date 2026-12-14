# ProofGuard AI — Dependencies Disclosure

Every dependency is listed honestly with its purpose, whether it was part of the initial stack, and the simplest alternative. Zero third-party dependencies were added for authentication, job execution, routing, state management, charts, or UI components.

## Backend (Python 3.11+)

| Package | Why It Is Needed | Simplest Alternative | Origin / Note |
|---|---|---|---|
| `fastapi` | REST API framework with OpenAPI docs, `GZipMiddleware`, and Pydantic validation | Flask / stdlib `http.server` | Core stack |
| `pydantic` | Strict request/response validation and settings schemas | Python `dataclasses` + manual checks | Core stack |
| `uvicorn` | ASGI server to run FastAPI in local dev and Docker/HF Spaces | `hypercorn` | Core stack |
| `python-multipart` | Required by FastAPI to accept multipart/form-data file uploads | Base64 JSON upload payloads | Core stack |
| `psycopg[binary]` | Plain SQL PostgreSQL driver (no ORM) | `psycopg2-binary` | Core stack |
| `requests` | Synchronous HTTP client for provider-agnostic LLM API calls | stdlib `urllib.request` | Core stack |
| `numpy` | Exact cosine similarity retrieval over stored Postgres float arrays | Pure Python dot-product loop | Core stack |
| `sentence-transformers` | Local Hugging Face embedding model (`BAAI/bge-small-en-v1.5`) | Raw `transformers` + manual mean pooling | Core stack |
| `pymupdf` (`fitz`) | Fast page-accurate PDF text extraction | `pdfplumber` / `pypdf` | Core stack |
| `python-docx` | Extract paragraphs and tables from `.docx` files | `zipfile` + `xml.etree` | Core stack |
| `openpyxl` | Parse and format-preserving export of `.xlsx` workbooks (merged cells, styles) | None for in-place `.xlsx` preservation | Core stack |
| `pandas` | CSV ingestion and evaluation metrics tabulation | stdlib `csv` | Core stack |
| `pytest` | Automated backend test runner | stdlib `unittest` | Core stack |
| Python stdlib (`hashlib.scrypt`, `hmac`, `secrets`, `threading`, `concurrent.futures`, `urllib.request`) | Salted password hashing, HMAC-SHA256 Bearer tokens, background worker pool + rate limiter, `smoke_e2e.py` HTTP checks | External JWT/Celery packages | Built into Python |

## Frontend (Plain JavaScript — No TypeScript, No Router/State/Chart Libraries)

| Package | Why It Is Needed | Simplest Alternative | Origin / Note |
|---|---|---|---|
| `react` (19) & `react-dom` (19) | Component UI with hand-written hash router (`useHashRoute`) and SWR resource hook (`useResource`) | Vanilla DOM JS | Core stack |
| `vite` | Fast dev server and static bundle build for GitHub Pages | Parcel / webpack | Core stack |
| `tailwindcss` (v4) & `@tailwindcss/vite` | CSS utility styling and design tokens (no external component/chart/animation libs) | Plain CSS | Core stack |

## Hosting / Dev-Only

| Component | Why It Is Needed | Simplest Alternative | Origin / Note |
|---|---|---|---|
| `backend/hf_space_app.py` (`gradio` / `spaces` provided by HF runtime) | Adapts FastAPI via `gr.mount_gradio_app` for Hugging Face Spaces free tier (`sdk: gradio`, since `sdk: docker` requires HF PRO) | Self-hosted `backend/Dockerfile` | HF Space runtime only (not in `requirements.txt`) |
| `transformers` / `torch` | Already pulled by `sentence-transformers`; used optionally if `AUDITOR_BACKEND=local_qwen` | Default Gemini API auditor | Core stack (optional flag) |
| `fpdf2` | Used only inside `demo_data/generate_demo_data.py` to generate synthetic CloudDesk PDF fixtures | Hand-crafted `.txt`/`.docx` demo files | Dev fixture generator only |
