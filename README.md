# ProofGuard AI

**Evidence-first RFP & Security Questionnaire Autofill Agent** built on one core rule: *never confuse a plausible answer with a verified answer.*

- **Live Frontend (GitHub Pages)**: <https://inpersonin.github.io/internship/>
- **Live Backend API (Hugging Face Space)**: <https://inpersonin-internship.hf.space> (`/api/health`, `/docs`)

---

## Judge / Demo Access (No Access Request Needed, Synthetic Data Only)

The live site boots into a separate, isolated **`demo`** workspace populated with fictional **CloudDesk** policies and a 60-question questionnaire (`ACME 60-Question Security Questionnaire (Demo)`):

| Sign-In Tab / Role | Demo Email | Password |
|---|---|---|
| **Admin sign-in** | `demo-admin@proofguard.demo` | `DemoAdmin!2026` |
| **Reviewer sign-in** | `demo-reviewer@proofguard.demo` | `DemoReviewer!2026` |

- On `#/login`, click **"Use demo admin"** or **"Use demo reviewer"** to prefill these credentials cleanly.
- Demo accounts belong strictly to `org_id = "demo"`, completely isolated from private `clouddesk` / `.env.local` credentials.
- In Admin **Home** (`#/dashboard`), **"Reset demo data"** (`POST /api/demo/reset`) restores all 9 synthetic KB files, 60 questions, baseline verifications, 2 pre-approved samples, and remediation tasks in ~6–7s while logging `DEMO_DATA_RESET` in `audit_log`.

---

## Architecture Overview

```mermaid
flowchart LR
    UI["React 19 + Vite + Tailwind v4 (Hash Router, GitHub Pages)"] --> API["FastAPI Backend (HF Spaces / Docker)"]
    API --> PG["PostgreSQL 12 Tables on Neon (Plain psycopg, No ORM)"]
    API --> EMB["Background-Warmed Local Embeddings (BAAI/bge-small-en-v1.5 + NumPy Cosine)"]
    API --> JOBS["Stdlib ThreadPoolExecutor + RateLimiter + Partial Unique Index"]
    API --> GEN["Generator LLM (Gemini / Groq via requests + llm_cache)"]
    API --> AUD["Independent Auditor (Gemini API default / Optional Local Qwen)"]
    API --> XLSX["openpyxl Format-Preserving Exporter"]
```

### Three Core Differentiators
1. **Claim-Level Verification (`backend/app/claim_verifier.py`)**: Decomposes drafts into atomic claims, retrieves each claim's best passage, and classifies `VERIFIED`, `PARTIALLY_SUPPORTED`, `UNSUPPORTED`, `CONTRADICTED`, `EXPIRED`, or `SCOPE_MISMATCH`. **Expiry dates and scope tags are enforced strictly in Python** so an LLM cannot override them. Risk is deterministic across 7 sub-scores.
2. **Commitment Firewall (`backend/app/commitment_firewall.py`)**: Flags guarantees, uptime SLAs, breach deadlines, RTO/RPO, data residency promises, certifications, and absolutes (`"Potential commitment for human review"`, not legal advice). **`CRITICAL` commitments cannot be overridden** even by an Admin.
3. **Change Impact (`backend/app/change_impact.py`)**:
   - **Document Re-Upload (`OBSERVED`)**: Creates an immutable `document_versions` row, diffs passages, and marks dependent approvals stale without overwriting historical `approvals`.
   - **What-If Simulator (`SIMULATED`)**: Evaluates hypothetical changes in read-only mode (`Simulated Only`).

---

## Database Schema (12 PostgreSQL Tables, Plain SQL)

`documents`, `document_versions`, `passages`, `answers`, `claims`, `claim_evidence`, `approvals`, `tasks`, `audit_log`, `llm_cache`, `users`, and `jobs` (`backend/app/schema.sql`). Includes composite indexes for hot filters and the DB-enforced partial unique index `uq_jobs_active_run_per_org` on `jobs(org_id)` (`WHERE kind = 'run_questionnaire' AND status IN ('queued', 'running')`).

---

## Setup & Environment Variables

```bash
cp .env.example .env
# Edit .env with your Neon Postgres URL, LLM keys, AUTH_SECRET (>=32 chars), and seed passwords.
```

| Variable | Purpose |
|---|---|
| `DATABASE_URL` / `DATABASE_URL_UNPOOLED` | Neon Postgres pooled & direct migration connection strings |
| `ALLOWED_ORIGINS` | Comma-separated CORS origins (local Vite + `https://<user>.github.io`) |
| `AUTH_SECRET` | **Required >=32 chars in non-test mode** (server refuses startup if missing/short) |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` | Private workspace (`clouddesk`) Admin credentials (never committed) |
| `SEED_REVIEWER_EMAIL` / `SEED_REVIEWER_PASSWORD` | Private workspace (`clouddesk`) Reviewer credentials (never committed) |
| `DEMO_ADMIN_EMAIL` / `DEMO_ADMIN_PASSWORD` | Public sandbox `demo` Admin (defaults above) |
| `DEMO_REVIEWER_EMAIL` / `DEMO_REVIEWER_PASSWORD` | Public sandbox `demo` Reviewer (defaults above) |
| `LLM_PROVIDER` / `GENERATOR_API_KEY` / `GENERATOR_MODEL` | Generator backend (`mock`, `gemini`, `groq`) |
| `AUDITOR_BACKEND` / `AUDITOR_API_KEY` / `AUDITOR_MODEL` | Second-pass auditor (`mock`, `gemini`, `local_qwen`) |

```bash
# 1. Backend
cd backend && pip install -r requirements.txt && uvicorn app.main:app --reload --port 8000

# 2. Frontend
cd frontend && npm install && npm run dev

# 3. Tests & End-to-End Smoke Check
cd backend && pytest tests -v
LLM_PROVIDER=mock AUDITOR_BACKEND=mock python smoke_e2e.py http://localhost:8000 --cleanup
```

---

## Auth Model, Background Jobs & Polling Design

- **Auth Hardening (`backend/app/auth.py`, `backend/app/security.py`)**:
  - Passwords hashed with `hashlib.scrypt` (`N=16384, r=8, p=1`, unique 16-byte salt). Unknown-email logins execute constant-cost dummy `scrypt` verification to equalize timing.
  - HMAC-SHA256 Bearer tokens signed with `AUTH_SECRET` (12h TTL; startup fails fast if `<32` chars). Legacy impersonation headers (`X-Org-Id`, `X-Role`, `X-User`) are ignored.
  - Failed-login rate limiting (`5` failures / `300s`) keys by `(client_ip, email)` where `client_ip` reads the first hop of `X-Forwarded-For` behind proxies (falling back to `request.client.host`).
  - Last-admin protection prevents deactivating or demoting the final active Admin in an organization.
- **Background Jobs & Non-Blocking Edits (`backend/app/jobs.py`)**:
  - `POST /api/questionnaires/{id}/run`, `POST /api/documents`, `POST /api/documents/{id}/versions`, and `PATCH /api/answers/{id}` return HTTP `202` immediately.
  - Questionnaire runs execute via 3 worker threads + `RateLimiter` with short per-question transactions, cancel/resume/retry-failed, and `uq_jobs_active_run_per_org` DB uniqueness (`409` on concurrent active runs).
  - Reviewer answer edits save `edited_text` immediately with status `VERIFYING`, run the exact same claim/firewall/auditor checks (including short edits like `"no"`), block approval (`409`) while verifying, let reviewers navigate queue items freely, and surface verification errors with a **Retry Verification** control.
  - **Reviewer Attestation (`HUMAN_ATTESTED`)**: When an answer lacks KB evidence, checking **"Attest without document evidence"** with a required written reason marks unbacked claims `HUMAN_ATTESTED` (never `VERIFIED`), enforces risk at least `MEDIUM`, labels `"attested by <name>, no document evidence"` in UI/Excel/audit CSV, logs `HUMAN_ATTESTED` in `audit_log`, and requires **Admin** approval for compliance topics (certifications, FedRAMP, ISO, SOC 2, residency, SLA numbers). Without attestation or KB evidence, ungrounded factual edits remain blocked.
  - In-memory `_ORG_INDEX_CACHE` uses a `30s` TTL plus automatic cache invalidation if a referenced `passage_id` is absent (`ForeignKeyViolation` guard).

---

## Secrets & Key Rotation

`.env`, `.env.local`, and `.neon` are gitignored and confirmed absent from git history. Never commit real tokens or passwords. To rotate credentials cleanly:
1. **`DATABASE_URL` / `DATABASE_URL_UNPOOLED`**: Reset role password or create a new Neon role in the Neon Console -> update `.env.local` and Hugging Face Space Secrets -> restart the Space.
2. **Gemini API keys (`GENERATOR_API_KEY`, `AUDITOR_API_KEY`)**: Revoke the old key in Google AI Studio -> generate a replacement -> update `.env.local` and Space Secrets -> restart the Space.
3. **`AUTH_SECRET`**: Generate a fresh `openssl rand -hex 32` value -> update `.env.local` and Space Secrets (existing sessions are invalidated cleanly and users sign in again).
4. **`SEED_ADMIN_PASSWORD` / `SEED_REVIEWER_PASSWORD`**: Update Space Secrets / `.env.local` and rotate the stored user `password_hash` in Postgres (or create a replacement Admin before deactivating the old one).

---

## Deployment Path (Dockerfile + HF Gradio Free Tier)

- **Self-Hosted / PRO Container**: `backend/Dockerfile` builds the pure FastAPI + `uvicorn` image (port `7860`) with `BAAI/bge-small-en-v1.5` baked in.
- **Hugging Face Free Tier (`backend/hf_space_app.py`)**: According to Hugging Face documentation ([Spaces Overview](https://huggingface.co/docs/hub/en/spaces-overview), [Pricing](https://huggingface.co/pricing)), although `cpu-basic` carries no hourly compute fee, creating custom **`sdk: docker` Spaces requires a paid PRO (\$9/mo) or Team/Enterprise account**. Free personal accounts are restricted to Static Spaces and up to 2 **ZeroGPU Gradio Spaces**. To keep the live API on a free Space, `hf_space_app.py` mounts the FastAPI `app` via `gr.mount_gradio_app(..., ssr_mode=False)` (so `gradio` and `spaces` are documented in `requirements.txt` and `DEPENDENCIES.md`).
- **Keep-Warm Cron (`.github/workflows/keep-warm.yml`)**: Pings `/api/health` every ~10 minutes (best-effort due to GitHub Actions cron jitter).

---

## Measured Neon Free-Tier API Timings

Measured on **Neon free tier (`ap-southeast-1` Singapore)** from Windows local dev client (`2026-12-14`, 60-question dataset, GZip enabled):

| Endpoint / Action | Measured Latency | Compressed Size |
|---|---|---|
| `GET /api/summary` | `277.2 ms` avg | `180 bytes` |
| `GET /api/dashboard` | `196.1 ms` avg | `907 bytes` |
| `GET /api/questionnaires/{id}/answers?limit=50` (slim) | `289.5 ms` avg | `22,366 bytes` |
| `GET /api/answers/{id}` (full detail) | `368.0 ms` avg | `8,497 bytes` |
| `reset_demo_org()` batched seed/reset (9 KB docs + 60 Qs) | `6.70 s` | N/A |

---

## Evaluation: Plain-RAG Baseline vs. Full ProofGuard Pipeline

Re-run on the current codebase (`2026-12-14`) against all **60 labeled synthetic CloudDesk questions** (`demo_data/expected_outcomes_60q.json`, `evaluation/eval_results.json`) plus 5 adversarial commitment probes:

| Metric | Plain-RAG Baseline | ProofGuard AI (Deterministic Mock) | ProofGuard AI (Live Gemini API) |
|---|---|---|---|
| Unanswerables correctly flagged (`INSUFFICIENT_EVIDENCE`) | `0 / 10` | `10 / 10` | `10 / 10` |
| Expired evidence caught (Python date gate) | `0 / 4` | `4 / 4` | `4 / 4` |
| Risky scope / commitment / expired questions flagged | `0 / 12` | `8 / 12` | `8 / 12` |
| Adversarial commitment probes blocked as `CRITICAL` | `0 / 5` | `4 / 5` | `4 / 5` |
| Commitment-detection precision | N/A | `1.000` | `1.000` |
| False-positive rate on clean `ANSWERABLE` questions | N/A | `2 / 36` (`5.6%`) | `4 / 36` (`11.1%`) |
| Messy 60-Q Excel format preservation (`openpyxl` round-trip) | `False` | `True` | `True` |

> **Honesty Note**: Both local evaluation runs above executed on Windows where Application Control blocks `sklearn.utils.sparsefuncs_fast`, so retrieval used the deterministic 384-d hash embedding fallback locally (`EMBEDDING_BACKEND=sentence_transformers` runs full `BAAI/bge-small-en-v1.5` inside the Linux HF Space container), while the **Live Gemini** column used real Gemini API calls (`gemini-3.5-flash-lite` generator + `gemini-3.5-flash` auditor).

---

## Assumptions, Trade-Offs, Pricing Idea & Disclosures

- **Plain SQL (`psycopg`) over ORM**: Keeps multi-table lineage joins and partial unique constraints direct and interview-explainable.
- **In-Process Workers vs. Distributed Broker**: Zero Redis/RabbitMQ operational overhead for a hackathon/single-instance deployment; trade-off is that container restarts fail in-flight jobs for manual resume.
- **Post-Hackathon Pricing Concept**: Starter (\$149/mo: 1 workspace, 250 Qs/mo, claim verification + `.xlsx` round-trip), Growth (\$499/mo: Commitment Firewall, Change Impact + What-If Simulator, audit CSV), Enterprise (Custom VPC LLM + OIDC SSO + Jira/Linear sync).
- **AI-Tools & External Data Handling Disclosure**: AI coding assistance helped accelerate scaffolding, synthetic fixture generation, and test authoring; all verification gates, auth hardening, DB constraints, and pipeline rules were engineered and verified directly. When `LLM_PROVIDER` or `AUDITOR_BACKEND` is set to **Google Gemini** (default live backend) or **Groq**, retrieved KB passages and question text are sent to those third-party providers—use synthetic data only.
- **Limitations & Roadmap**: In-process rate limiting/workers (replace with Postgres SKIP LOCKED / Redis queue when scaling horizontally), rule+LLM commitment heuristics, OIDC/SSO integration, and bi-directional Jira/Linear remediation task sync.
