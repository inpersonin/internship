# ProofGuard AI — Dependencies Disclosure

Every runtime dependency is documented honestly with its purpose, origin, and simplest alternative. Zero routing, state-management, chart, animation, or ORM libraries are used.

## Backend (Python 3.11+)

| Package | Why It Is Needed | Simplest Alternative | Status / Reason |
|---|---|---|---|
| `fastapi` | REST API framework with OpenAPI docs, `GZipMiddleware`, and Pydantic validation | Flask / stdlib `http.server` | Core stack |
| `pydantic` | Strict request/response validation and settings schemas | Python `dataclasses` + manual checks | Core stack |
| `uvicorn` | ASGI server running FastAPI locally and in HF Spaces | `hypercorn` | Core stack |
| `python-multipart` | Required by FastAPI for multipart/form-data file uploads | Base64 JSON payloads | Core stack |
| `psycopg[binary]` | Plain SQL PostgreSQL driver (no ORM) | `psycopg2-binary` | Core stack |
| `requests` | Synchronous HTTP client for provider-agnostic LLM API calls | stdlib `urllib.request` | Core stack |
| `numpy` | Exact cosine similarity retrieval over stored Postgres float arrays | Pure Python dot-product loop | Core stack |
| `sentence-transformers` | Local Hugging Face embedding model (`BAAI/bge-small-en-v1.5`) | Raw `transformers` + manual pooling | Core stack |
| `pymupdf` (`fitz`) | Page-accurate PDF text extraction | `pdfplumber` / `pypdf` | Core stack |
| `python-docx` | Extract paragraphs and tables from `.docx` files | `zipfile` + `xml.etree` | Core stack |
| `openpyxl` | Parse and format-preserving export of `.xlsx` workbooks | None for in-place `.xlsx` styles | Core stack |
| `pandas` | CSV ingestion and evaluation metrics tabulation | stdlib `csv` | Core stack |
| `pytest` | Automated backend test runner | stdlib `unittest` | Core stack |
| `gradio` | Required (`gr.mount_gradio_app`) by Hugging Face Spaces free personal tier (`sdk: gradio`), because Docker Spaces (`sdk: docker`) require a paid PRO plan | Self-hosted `backend/Dockerfile` (`uvicorn` direct) | **New to me (Approved)** — HF free account hosting requirement |
| `spaces` | `@spaces.GPU` decorator used in `backend/hf_space_app.py` for ZeroGPU Space compatibility | None on `sdk: gradio` ZeroGPU Spaces | **New to me (Approved)** — HF free ZeroGPU runtime integration |
| Python stdlib (`hashlib.scrypt`, `hmac`, `secrets`, `threading`, `concurrent.futures`, `urllib.request`) | Salted password hashing, HMAC-SHA256 Bearer tokens, background worker pools + rate limiter, `smoke_e2e.py` | External JWT / Celery packages | Built into Python |

## Frontend (Plain JavaScript — No TypeScript, No Router/State/Chart Libraries)

> **UI Revamp Note**: **No new dependencies were added.** All charts (`src/components/charts/`), icons (`src/components/ui/icons.jsx`), count-up hooks, tabs, tooltips, drawers, and focus-trapped dialogs are hand-written in plain JavaScript + CSS + inline SVG. Open-license fonts (`Chakra Petch` OFL-1.1, `Roboto Mono` Apache-2.0, `Inter` OFL-1.1) are self-hosted in `frontend/public/fonts/` alongside their license files.

| Package | Why It Is Needed | Simplest Alternative | Status / Reason |
|---|---|---|---|
| `react` (19) & `react-dom` (19) | Component UI with `React.lazy`, hand-written hash router (`useHashRoute`), and SWR hook (`useResource`) | Vanilla DOM JS | Core stack |
| `vite` | Fast dev server, code-split chunks, and static bundle build | Parcel / webpack | Core stack |
| `tailwindcss` (v4) & `@tailwindcss/vite` | CSS utility styling and oklch `@theme` design tokens | Plain CSS | Core stack |

## Optional / Dev-Only

| Component | Why It Is Needed | Simplest Alternative | Status / Reason |
|---|---|---|---|
| `transformers` / `torch` | Pulled by `sentence-transformers`; used optionally if `AUDITOR_BACKEND=local_qwen` | Default Gemini API auditor | Core stack (optional flag) |
| `fpdf2` | Used only inside `demo_data/generate_demo_data.py` to build synthetic PDF fixtures | Hand-crafted `.txt`/`.docx` fixtures | Dev fixture generator only |
| `playwright` (ephemeral check / dev) | Used locally to verify real `document.documentElement.scrollWidth <= clientWidth` across breakpoints when sandboxed browser `page.evaluate` is disabled | Manual DevTools viewport checks | Ephemeral local QA only (not in `package.json`) |
