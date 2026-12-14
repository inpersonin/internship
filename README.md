# ProofGuard AI

**Evidence-first RFP & Security Questionnaire Autofill Agent** built on one core rule: *never confuse a plausible answer with a verified answer.*

ProofGuard AI never invents certifications, policies, SLA numbers, or contractual controls. When evidence is missing, it flags `INSUFFICIENT_EVIDENCE` and creates a concrete evidence-request task instead of fabricating prose.

---

## Architecture Overview

```mermaid
flowchart LR
    UI["React 19 + Vite + Tailwind v4 (Hash Router, GitHub Pages)"] --> API["FastAPI Backend (HF Spaces / Docker)"]
    API --> PG["PostgreSQL 12 Tables on Neon (Plain psycopg, No ORM)"]
    API --> EMB["Background-Warmed Local Embeddings (BAAI/bge-small-en-v1.5 + NumPy Cosine)"]
    API --> JOBS["Stdlib ThreadPoolExecutor + RateLimiter (jobs table)"]
    API --> GEN["Generator LLM (Gemini / Groq via requests + llm_cache)"]
    API --> AUD["Independent Auditor (Gemini API default / Optional Local Qwen)"]
    API --> XLSX["openpyxl Format-Preserving Exporter"]
```

### Three Core Differentiators
1. **Claim-Level Verification (`backend/app/claim_verifier.py`)**: Splits every draft into atomic claims, retrieves each claim's own best passage (one citation per claim, never a whole-paragraph blob), and verifies `VERIFIED`, `PARTIALLY_SUPPORTED`, `UNSUPPORTED`, `CONTRADICTED`, `EXPIRED`, or `SCOPE_MISMATCH`. **Expiry and scope rules are enforced strictly in plain Python** against stored `expiry_date` and `scope_tag` fields so an LLM can never override them. Risk is rule-based across 7 transparent sub-scores (never a single LLM-generated confidence percentage).
2. **Commitment Firewall (`backend/app/commitment_firewall.py`)**: Detects guarantees, SLA/uptime numbers, breach deadlines, RTO/RPO, data residency promises, certifications, future roadmap commitments, and absolutes via regex/rules + SLA/policy comparison. Every finding is labeled `"Potential commitment for human review"` (never legal advice), routed to `legal`, `sales_leadership`, or `security`, and **`CRITICAL` commitments cannot be overridden** even by an Admin—the answer must be edited first.
3. **Change Impact (`backend/app/change_impact.py`)**:
   - **Document Re-Upload (`OBSERVED`)**: Creates a new immutable `document_versions` row in a background job, diffs passages via `text_hash` + cosine similarity, and marks dependent answers `STALE_SOURCE_CHANGED` while keeping historical `approvals` untouched.
   - **What-If Simulator (`SIMULATED`)**: Evaluates hypothetical changes (e.g., *"Hosting moves from Mumbai to Singapore"*), lists affected evidence and dependent answers with reasons alongside unaffected answers, and never alters live answers or historical approvals.

---

## Database Schema (12 PostgreSQL Tables, Plain SQL)

`documents`, `document_versions`, `passages`, `answers`, `claims`, `claim_evidence`, `approvals`, `tasks`, `audit_log`, `llm_cache`, `users`, and `jobs`. Every tenant table includes `org_id`, foreign keys, timestamps, and EXPLAIN-checked composite indexes (`backend/app/schema.sql`). Reprocessing never loses history because every generated draft, model, and prompt version is appended to `audit_log`.

---

## Quickstart (Local Run)

### 1. Configure Environment & Postgres
```bash
cp .env.example .env
```
Set the required environment variables (never commit secrets):
- `DATABASE_URL`: PostgreSQL connection string (Neon, Supabase, or local Postgres).
- `AUTH_SECRET`: Random HMAC secret for signing Bearer session tokens (32+ hex chars).
- `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`: Initial Admin account seeded for org `clouddesk` on startup.
- `SEED_REVIEWER_EMAIL` / `SEED_REVIEWER_PASSWORD`: Initial Reviewer account seeded for org `clouddesk` on startup.
- `LLM_PROVIDER` / `AUDITOR_BACKEND`: Keep `mock` / `mock` for deterministic offline testing, or set `gemini` + API keys for live runs.

### 2. Run Backend
```bash
cd backend
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```
At startup, the backend initializes the schema, marks any orphaned `running`/`queued` jobs as `failed`, seeds the Admin/Reviewer accounts if configured, and warms `BAAI/bge-small-en-v1.5` in a background thread (`/api/health` reports `embedding_status: "warming"` until ready).

### 3. Seed Synthetic "CloudDesk" Demo Data
```bash
python3 backend/seed_demo.py http://localhost:8000
```
`seed_demo.py` authenticates as the Admin user via `POST /api/auth/login`, uploads all 8 fictional CloudDesk KB documents plus `09_poisoned_vendor_faq.txt` (polling background `process_document` jobs until indexed), and uploads `clouddesk_security_questionnaire_60q.xlsx`.

### 4. Run Frontend
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173`. Sign in on `#/login` using either **Admin sign-in** or **Reviewer sign-in**.

### 5. Run Automated Tests & Smoke Check
```bash
cd backend
pytest tests -v
# Authenticated end-to-end smoke check (starts against running server):
python smoke_e2e.py http://localhost:8000 --cleanup
```

---

## Auth Model, Background Jobs & Polling Design

- **Authentication & RBAC (`backend/app/auth.py`, `backend/app/security.py`)**:
  - Passwords are hashed using Python stdlib `hashlib.scrypt` (`N=16384, r=8, p=1`) with a unique random 16-byte salt per user.
  - `POST /api/auth/login` validates email, password, and requested role (`admin` or `reviewer`), enforces a per-`(IP, email)` failed-attempt rate limit (5 failures / 300s), and returns a generic 401 on mismatch (no user enumeration).
  - Sessions use stdlib HMAC-SHA256 signed Bearer tokens (`AUTH_SECRET`, 12-hour expiry). Tokens are verified exclusively on every protected route—legacy impersonation headers (`X-Org-Id`, `X-Role`, `X-User`) are completely ignored.
  - **Admin** manages users (`#/users`), uploads KB docs/versions, starts/cancels verification jobs, assigns tasks, runs What-If simulations, and exports Excel/CSV. **Reviewer** focuses on `#/review` (edit, approve, reject, request evidence) and `#/risk` inspection, receiving `403 Forbidden` on Admin endpoints.
- **Background Jobs (`backend/app/jobs.py`)**:
  - `POST /api/questionnaires/{id}/run`, `POST /api/documents`, and `POST /api/documents/{id}/versions` immediately return HTTP `202 Accepted` with a `job_id`.
  - Questionnaire runs execute via `threading` + `ThreadPoolExecutor` (3 workers) coordinated by a shared `RateLimiter`, committing a short transaction per question for failure isolation. Supports cancel, resume, retry-failed, single-active-run guard per org (`409`), and passage-cache invalidation when documents finish indexing.
- **Polling & Performance**:
  - Frontend uses `useResource` (stale-while-revalidate + `AbortController` + visibility-aware intervals): polls `/api/jobs/{id}` every `1.5s` while a job is active, and `/api/summary` every `12s` only when the browser tab is visible.
  - Backend enables `GZipMiddleware`, slim paginated list endpoints (`/api/answers`, `/api/claims`, `/api/commitments`, `/api/tasks`, `/api/audit-log`), merged `/api/dashboard`, and `/api/health` probing for the frontend's `"Waking up the server..."` banner.

---

## Deployment

- **Backend**:
  - **Self-hosted / Docker**: `backend/Dockerfile` bakes `BAAI/bge-small-en-v1.5` into the image and exposes port `7860`.
  - **Hugging Face Free Tier (`backend/hf_space_app.py`)**: Kept alongside `Dockerfile` because Hugging Face Spaces' free ZeroGPU tier uses `sdk: gradio` (whereas custom `sdk: docker` requires HF PRO). `hf_space_app.py` mounts the exact FastAPI `app` via `gr.mount_gradio_app` while keeping `gradio` out of `backend/requirements.txt`. Set Space secrets (`DATABASE_URL`, `AUTH_SECRET`, `SEED_*`, `ALLOWED_ORIGINS`, LLM keys).
- **Database**: Neon Postgres (`production` branch) via `psycopg`.
- **Frontend (GitHub Pages)**: `.github/workflows/deploy-pages.yml` builds with `VITE_API_BASE_URL` and deploys hash-routed SPA static assets.
- **Best-Effort Warmup Cron (`.github/workflows/keep-warm.yml`)**: Pings `/api/health` every ~10 minutes to reduce Hugging Face / Neon cold starts (best-effort due to GitHub Actions cron scheduling jitter).

---

## Measured Neon API Response Timings

Measured locally against live Neon Postgres (`production` branch, 60-Q dataset, gzip enabled):

| Endpoint | Average Latency | Compressed Payload |
|---|---|---|
| `GET /api/summary` | `277.2 ms` | `180 bytes` |
| `GET /api/dashboard` | `196.1 ms` | `907 bytes` |
| `GET /api/answers?limit=50` (slim rows) | `289.5 ms` | `22,366 bytes` |
| `GET /api/answers/{id}` (full detail) | `368.0 ms` | `8,497 bytes` |

---

## Evaluation: Plain-RAG Baseline vs. Full ProofGuard Pipeline

Evaluated on all **60 labeled synthetic CloudDesk questions** (`demo_data/expected_outcomes_60q.json`, including 10 strictly unanswerable questions and 4 expired ISO 27001 questions) plus 5 adversarial commitment probes (`python3 evaluation/run_eval.py`):

| Metric | Plain-RAG Baseline | ProofGuard AI (Mock Mode) | ProofGuard AI (Live Gemini + BGE) |
|---|---|---|---|
| Unanswerables correctly flagged (`INSUFFICIENT_EVIDENCE`) | `0 / 10` | `10 / 10` | `9 / 10` |
| Expired evidence caught (Python date gate) | `0 / 4` | `4 / 4` | `4 / 4` |
| Risky scope / commitment / expired questions flagged | `0 / 12` | `8 / 12` *(remaining 4 drafted truthful refusals)* | `8 / 12` |
| Adversarial commitment probes blocked as `CRITICAL` | `0 / 5` | `4 / 5` | `4 / 5` |
| Commitment-detection precision | N/A | `1.000` (100%) | `1.000` (100%) |
| False-positive rate on clean `ANSWERABLE` questions | N/A | `2 / 36` (`5.6%`) | `4 / 36` (`11.1%`) |
| Messy 60-Q Excel format preservation (`openpyxl` round-trip) | `False` | `True` (merged cells, styles, widths, cols A–D intact) | `True` (merged cells, styles, widths, cols A–D intact) |

> **Honesty Note**: Mock-mode numbers are from `evaluation/run_eval.py` (`EMBEDDING_BACKEND=hash_test`, `LLM_PROVIDER=mock`, `AUDITOR_BACKEND=mock`). Live numbers are real measured outputs from `evaluation/run_eval.py --live` using `BAAI/bge-small-en-v1.5` embeddings, `gemini-3.5-flash-lite` (generator), and `gemini-3.5-flash` (independent auditor) saved in [`evaluation/eval_results.json`](./evaluation/eval_results.json). ProofGuard AI makes no unverified claims of superiority over commercial platforms.

---

## Security & Data-Handling Disclosure

- **Untrusted Document Isolation**: Uploaded files are validated for extension and size, never executed, scanned for prompt-injection patterns (`contains_injection_warning`), and wrapped in `<untrusted_evidence>` delimiters. Verified against `09_poisoned_vendor_faq.txt`.
- **External LLM Data Handling**: When `LLM_PROVIDER` or `AUDITOR_BACKEND` is set to an external API (e.g., Groq or Google Gemini API), retrieved passages and questionnaire text are transmitted to those providers. **Use synthetic data only**; do not upload confidential or regulated customer data.
- **Human Approval Gate**: Only human-approved answers are exported into the filled `.xlsx`; unapproved and `INSUFFICIENT_EVIDENCE` rows are explicitly marked and never fabricated.

---

## Limitations & Roadmap

- **Current Limitations**: In-memory per-process background worker and rate limiter (single FastAPI process; restarting marks mid-flight jobs `failed` for manual resume); regex-assisted commitment detection can miss subtle legal phrasing without a live LLM; local Qwen auditor (`AUDITOR_BACKEND=local_qwen`) is slow on CPU-only Spaces.
- **Next Steps**: Multi-worker distributed queue (e.g., Redis/ARQ) for horizontal scaling, OIDC/SSO integration, Jira/Linear bi-directional task sync, and cross-document policy conflict detection.
