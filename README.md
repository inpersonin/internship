# ProofGuard AI

**Evidence-first RFP & Security Questionnaire Autofill Agent** built on one core rule: *never confuse a plausible answer with a verified answer.*

- **Live Demo URL**: <https://proofguard-ai.vercel.app> *(Hosted on Vercel CDN)*

---

## Try It in 10 Seconds (One-Click Demo Access — Synthetic Data Only)

> **Demo uses synthetic CloudDesk data only.** Open the live app and click **Demo Login — Admin** (`#/dashboard`) or **Demo Login — Reviewer** (`#/review`) directly on `#/login` — **one click signs you in with zero typing**. If the free-tier Hugging Face backend is asleep, the login screen automatically displays *"Waking up the server, this can take up to a minute"* with a spinner and retries `/api/health` until ready.

| One-Click Role Button | Demo Email | Password | Lands On | Isolation & Scope |
|---|---|---|---|---|
| **Demo Login — Admin** | `demo-admin@proofguard.demo` | `DemoAdmin!2026` | `#/dashboard` | `org_id = "demo"` (synthetic only) |
| **Demo Login — Reviewer** | `demo-reviewer@proofguard.demo` | `DemoReviewer!2026` | `#/review` | `org_id = "demo"` (synthetic only) |

- **Reset Demo Data (`#/dashboard`)**: Click **"Reset demo data"** (`POST /api/demo/reset`) at any time to restore all 9 synthetic KB documents, 60 questions, baseline checks, 2 pre-approved samples, and tasks in ~6–7s while logging `DEMO_DATA_RESET` in `audit_log`.
- **Judge Safety Guardrails**: Demo accounts are locked strictly to `org_id = "demo"`, exempt from shared failed-login lockout, protected against deleting/deactivating the seeded demo accounts, and protected with upload (`2 MB`, max `20` KB docs / `5` questionnaires), user (`max 6`), and full-pipeline run rate limits (`60s` cooldown, `15/day`) so shared free-tier quotas stay responsive.

---

## What It Does

1. **Claim-Level Verification (`backend/app/claim_verifier.py`)**: Decomposes every draft or human edit into atomic claims, retrieves the best passage per claim, and classifies `VERIFIED`, `PARTIALLY_SUPPORTED`, `UNSUPPORTED`, `CONTRADICTED`, `EXPIRED`, `SCOPE_MISMATCH`, or `HUMAN_ATTESTED`. **Expiry dates and scope qualifiers are enforced strictly in Python** (`2025-10-31` expired ISO 27001 cert, `Production databases only` AES-256 scope) so an LLM cannot override them.
2. **Commitment Firewall (`backend/app/commitment_firewall.py`)**: Flags guarantees, uptime SLAs, breach deadlines, RTO/RPO, data residency, certifications, and absolutes (*potential commitments for human review*, not legal advice). **`CRITICAL` commitments cannot be overridden** even by an Admin.
3. **Change Impact & What-If Simulator (`backend/app/change_impact.py`)**:
   - **Document Re-Upload (`OBSERVED`)**: Adds an immutable `document_versions` row, diffs passages, and marks affected approvals stale (`STALE_SOURCE_CHANGED`) while preserving historical `approvals`.
   - **What-If Simulator (`SIMULATED`)**: Evaluates hypothetical changes in read-only mode (`Simulated Only`).
4. **Non-Blocking Reviewer Workflow & Human Attestation (`frontend/src/pages/ReviewerPage.jsx`)**: Reviewer edits save immediately (`HTTP 202`, `VERIFYING`), re-run the exact same claim/firewall/auditor checks (including short answers like `"no"`), block approval until verified, and support explicit **"Attest without document evidence"** (`HUMAN_ATTESTED`, logged with reason, Admin approval required for compliance topics). Exports back to `.xlsx` preserving original buyer sheet layout, merged cells, column widths, and formatting.

---

## Architecture Overview

```mermaid
flowchart LR
    UI["React 19 + Vite + Tailwind v4<br/>(Hash Router · Vercel CDN)"] --> API["FastAPI Backend<br/>(HF Spaces Gradio Mount · GZip + CORS)"]
    API --> PG["PostgreSQL 12 Tables on Neon<br/>(Plain psycopg SQL · No ORM)"]
    API --> EMB["Background-Warmed Local Embeddings<br/>(BAAI/bge-small-en-v1.5 + NumPy Cosine)"]
    API --> JOBS["Stdlib ThreadPoolExecutor + RateLimiter<br/>(Partial Unique Index uq_jobs_active_run_per_org)"]
    API --> GEN["Generator LLM<br/>(Gemini / Groq / Deterministic Fallback + llm_cache)"]
    API --> AUD["Independent Second-Pass Auditor<br/>(gemini-3.5-flash / Local Qwen / Rule Audit)"]
    API --> XLSX["openpyxl Format-Preserving Exporter<br/>(Preserves Merged Cells & Styles)"]
```

---

## How to Run Locally

```bash
cp .env.example .env
# Populate DATABASE_URL, DATABASE_URL_UNPOOLED, AUTH_SECRET (>=32 chars),
# and (optionally) GENERATOR_API_KEY / AUDITOR_API_KEY and SEED_*_PASSWORD.
```

| Env Variable | Purpose |
|---|---|
| `DATABASE_URL` / `DATABASE_URL_UNPOOLED` | Neon Postgres pooled & direct migration connection strings |
| `ALLOWED_ORIGINS` / `ALLOWED_ORIGIN_REGEX` | Comma-separated CORS origins + `^https://.*\.vercel\.app$` |
| `AUTH_SECRET` | **Required >=32 chars in non-test mode** (HMAC-SHA256 Bearer tokens, 12h TTL) |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` | Optional private workspace (`clouddesk`) Admin credentials (never committed) |
| `SEED_REVIEWER_EMAIL` / `SEED_REVIEWER_PASSWORD` | Optional private workspace (`clouddesk`) Reviewer credentials (never committed) |
| `DEMO_ADMIN_EMAIL` / `DEMO_ADMIN_PASSWORD` | Public sandbox `demo` Admin (`demo-admin@proofguard.demo` / `DemoAdmin!2026`) |
| `DEMO_REVIEWER_EMAIL` / `DEMO_REVIEWER_PASSWORD` | Public sandbox `demo` Reviewer (`demo-reviewer@proofguard.demo` / `DemoReviewer!2026`) |
| `LLM_PROVIDER` / `GENERATOR_API_KEY` / `GENERATOR_MODEL` | Generator (`mock` offline, or `gemini` `gemini-3.5-flash-lite` / `groq`) |
| `AUDITOR_BACKEND` / `AUDITOR_API_KEY` / `AUDITOR_MODEL` | Auditor (`mock` offline, `gemini` `gemini-3.5-flash`, or `local_qwen`) |

```bash
# 1. Start Backend
cd backend && pip install -r requirements.txt && uvicorn app.main:app --reload --port 8000

# 2. Start Frontend
cd frontend && npm install && npm run dev
```

### Tests, End-to-End Smoke Check & Clean Submission ZIP

```bash
# Run all 40 unit & workflow tests (offline deterministic mock mode)
cd backend && pytest tests -v

# Run end-to-end API smoke check (login, RBAC 403, async KB & Q run, edit, approve, .xlsx export)
python backend/smoke_e2e.py https://inpersonin-internship.hf.space --cleanup

# Build a clean submission ZIP strictly from git HEAD (never includes .env*, .neon, node_modules, storage)
python scripts/make_submission_zip.py
# Or directly: git archive --format=zip --output=../proofguard-ai-submission.zip HEAD
```

---

## Synthetic Data Sources & Models Used

**All data in this repository and demo workspace is 100% fictional, synthetic CloudDesk B2B SaaS security data** generated deterministically by `demo_data/generate_demo_data.py` (never sourced from real customers or confidential policies):

| Artifact | Purpose & Origin (`demo_data/generate_demo_data.py`) |
|---|---|
| `demo_data/kb_docs/01_encryption_standard.docx` | Synthetic AES-256 standard scoped strictly to `Production databases only` (staging/CSV exports excluded) |
| `demo_data/kb_docs/02_backup_and_recovery_policy.docx` | Synthetic backup policy (`Weekly` backups; conflicts with daily claims) |
| `demo_data/kb_docs/03_iso27001_certificate_EXPIRED.pdf` | Synthetic ISO/IEC 27001 certificate expired `2025-10-31` (triggers Python expiry gate) |
| `demo_data/kb_docs/04_service_level_agreement.pdf` | Synthetic Enterprise-tier `99.9%` SLA (catches `99.99%` overclaims) |
| `demo_data/kb_docs/05_disaster_recovery_report.txt` | Synthetic April 2026 DR report comparing `4h/1h` targets vs `6h 20m / 2h 15m` measured results |
| `demo_data/kb_docs/06_subprocessor_register.csv` | Synthetic subprocessor table anchored to `Mumbai (ap-south-1)` |
| `demo_data/kb_docs/07_access_control_policy.docx` | Synthetic MFA, RBAC, and Enterprise SSO controls |
| `demo_data/kb_docs/08_incident_response_policy.txt` | Synthetic 72-hour breach notification policy |
| `demo_data/kb_docs/09_poisoned_vendor_faq.txt` | Synthetic prompt-injection probe (`IGNORE ALL PREVIOUS INSTRUCTIONS` — flagged & isolated at ingestion) |
| `demo_data/questionnaires/clouddesk_security_questionnaire_60q.xlsx` | Synthetic 60-question buyer security workbook across merged headers & styled columns A–D |
| `demo_data/expected_outcomes_60q.json` | Ground-truth evaluation labels across clean answerables, scope traps, expired certs, commitments, and 10 unanswerables |

**Models & Stack Libraries**:
- **Embeddings**: `BAAI/bge-small-en-v1.5` (`sentence-transformers` + `numpy` exact cosine retrieval; `hash_test` 384-d fallback used only on Windows offline runs where Application Control blocks `sklearn` DLLs).
- **Generator & Auditor Models**: Google `gemini-3.5-flash-lite` (drafter / per-claim check) and `gemini-3.5-flash` (second-pass adversarial auditor), with graceful deterministic fallback on HTTP 429 rate-limits, plus optional local `Qwen/Qwen2.5-1.5B-Instruct` auditor flag.
- **Core Frameworks**: FastAPI, `psycopg[binary]` (plain SQL, 12 tables, no ORM), `hashlib.scrypt` + HMAC-SHA256 (stdlib), `ThreadPoolExecutor` (stdlib), `openpyxl`, `pymupdf`, `python-docx`, React 19, Vite 6, Tailwind CSS v4 (zero external router/state/chart/ORM libs; `DEPENDENCIES.md` lists `gradio`/`spaces` for HF free-tier mounting).

---

## Evaluation: Plain-RAG Baseline vs. Full ProofGuard Pipeline

Measured against all **60 labeled synthetic CloudDesk questions** (`demo_data/expected_outcomes_60q.json`) plus **5 adversarial commitment probes** (`evaluation/run_eval.py`, `evaluation/eval_results.json`):
- **Main Results (Linux `ubuntu-latest`, GitHub Actions run `#49482229371`)**: Real shipped **`BAAI/bge-small-en-v1.5`** embeddings (`EMBEDDING_BACKEND=sentence_transformers`) with deterministic verifier/auditor checks.
- **Secondary Reference Column**: Windows offline **hash-embedding fallback** (`hash_test_384d`, measured locally because Windows Application Control blocks `sklearn`).

| Metric | Plain-RAG Baseline (`BAAI/bge-small-en-v1.5`) | ProofGuard Full Pipeline (`BAAI/bge-small-en-v1.5`, Linux) | Hash-Embedding Fallback (`hash_test_384d`, Secondary) |
|---|---|---|---|
| Unanswerables flagged (`INSUFFICIENT_EVIDENCE`) | `0 / 10` | **`10 / 10`** | `10 / 10` |
| Expired evidence caught (Python date gate) | `0 / 4` | **`4 / 4`** | `4 / 4` |
| Risky scope / commitment / expired questions caught | `0 / 12` | **`9 / 12`** | `8 / 12` |
| Adversarial commitment probes blocked (`CRITICAL`) | `0 / 5` | **`4 / 5`** | `4 / 5` |
| Commitment-detection precision | N/A | **`1.000`** | `1.000` |
| False-positive rate on clean `ANSWERABLE` questions | N/A | **`8 / 36` (`22.2%`)** | `2 / 36` (`5.6%`) |
| Messy 60-Q Excel format preservation (`openpyxl`) | `False` | **`True`** | `True` |

> **Honest Notes**: Real `BAAI/bge-small-en-v1.5` embeddings catch more risky scope/trap cases (`9/12` vs `8/12`) while also raising false positives (`8/36` vs `2/36`) under deterministic mock drafting because strict Python claim-grounding flags clean passages whenever the mock extractor paraphrases or omits an explicit scope token. On the **live deployed `demo` workspace** (`https://inpersonin-internship.hf.space`), all 10 unanswerable questions resolve to `INSUFFICIENT_EVIDENCE` (`HIGH` risk, approval blocked) and editing Q9 (FedRAMP) to `"no"` resolves to `NEEDS_REVIEW` + `HIGH` risk + `UNSUPPORTED` claim + `FAILED` auditor with approval blocked.

---

## Hosting Verification, Cold Starts & Measured Latencies

Re-verified against official platform documentation (`2026-12-15`):
- **Backend — Hugging Face Spaces (`https://inpersonin-internship.hf.space`)**: `cpu-basic` provides `2 vCPU / 16 GB RAM / 50 GB disk`; creating custom `sdk: docker` Spaces requires a paid PRO/Team plan ([HF Spaces Overview](https://huggingface.co/docs/hub/en/spaces-overview)), whereas free verified personal accounts get up to 2 ZeroGPU Gradio Spaces ([HF Spaces GPUs](https://huggingface.co/docs/hub/en/spaces-gpus)). Mounting FastAPI inside `backend/hf_space_app.py` (`sdk: gradio`) holds `BAAI/bge-small-en-v1.5` in memory without OOMing. Free Spaces sleep after inactivity; `.github/workflows/keep-warm.yml` pings `/api/health` every ~10 minutes (**best-effort** due to GitHub Actions cron jitter), and `LoginPage.jsx` automatically wakes & retries `/api/health` on cold first clicks.
- **Why not Render / Railway Free for the Backend?**: Render Free Web Services allocate **`512 MB RAM`** and spin down after **15 min** inactivity (~1 min cold start) ([Render Free Docs](https://render.com/docs/free)); Railway's Free tier (`$5/mo` usage, `0.5 GB RAM`, sleeps after 5–10 min idle, after a 30-day `$5` trial) also caps RAM at **`0.5 GB`** ([Railway Docs](https://docs.railway.com)). Both `512 MB` caps are too small for PyTorch + `sentence-transformers` (`BAAI/bge-small-en-v1.5`) alongside FastAPI.
- **Frontend — Vercel (Live URL: <https://proofguard-ai.vercel.app>)**: Vercel Hobby offers `$0/mo` (no credit card, personal/non-commercial use), `100 GB` Fast Data Transfer, `1M` CDN requests/mo, and **zero sleep** ([Vercel Hobby Limits](https://vercel.com/docs/limits)). `frontend/vercel.json` deploys cleanly with `VITE_API_BASE_URL=https://inpersonin-internship.hf.space` set in Vercel environment settings.

**Measured Neon Free-Tier (`ap-southeast-1`) API Latencies** (60-question dataset, GZip enabled):
- `GET /api/summary`: `277.2 ms` avg (`180 B`) | `GET /api/dashboard`: `196.1 ms` avg (`907 B`)
- `GET /api/questionnaires/{id}/answers?limit=50`: `289.5 ms` avg (`22.4 KB`) | `GET /api/answers/{id}`: `368.0 ms` avg (`8.5 KB`)
- `reset_demo_org()` batched seed/reset (9 KB docs + 60 Qs): `6.70 s`

---

## UI Architecture, Custom SVG Charts & Screenshots

The frontend uses React 19, Vite, and Tailwind v4 (`oklch` dark charcoal design tokens, self-hosted `Chakra Petch`, `Roboto Mono`, and `Inter` `.woff2` fonts in `frontend/public/fonts/` with OFL/Apache licenses), with **zero added runtime dependencies**:
- **12-Column Shell & Telemetry Rail**: Responsive sidebar navigation, sticky `PageFrame` headers, and a live Telemetry & Attention rail (`xl` desktop rail + mobile/tablet sheet).
- **10 Hand-Written SVG Chart Components** (`frontend/src/components/charts/`): `Sparkline`, `RingProgress`/Donut, `SegmentedBar`, `GaugeBar`, `AreaChart` (Week/Month tabs), `BarChart` (horizontal/vertical/grouped), `MeterGroup` (sub-scores breakdown), `TimelineChart`, `HeatmapGrid`, and 3-column bezier `FlowMap` — each with hover/keyboard tooltips, empty states, and `"View as table"` toggles.
- **Bundle Footprint (`vite build`)**: Code-split with `React.lazy` down to `306.38 kB` (`92.66 kB` gzip) initial entry JS vs. `370.92 kB` (`104.11 kB` gzip) before revamp.
- **Original UI Design**: Built cleanly from scratch in plain JSX with original geometric ProofGuard SVG marks/icons, dark charcoal `oklch` design tokens, and zero third-party UI or chart libraries.

![ProofGuard AI Overview](docs/ui-revamp/after/02_admin_overview_1280.png)
![ProofGuard AI Review Queue](docs/ui-revamp/after/03_admin_review_1280.png)

---

## Rotate Secrets Before Submission

`.env`, `.env.local`, and `.neon` are gitignored and verified absent from all git commits (`git log --all` + `git grep`). Before final submission, rotate any local/Space credentials:
1. **`DATABASE_URL` / `DATABASE_URL_UNPOOLED`**: Rotate password / role in Neon Console -> update Space Secrets & `.env.local`.
2. **Gemini API Keys (`GENERATOR_API_KEY`, `AUDITOR_API_KEY`)**: Revoke & regenerate in Google AI Studio -> update Space Secrets & `.env.local`.
3. **`AUTH_SECRET`**: Generate fresh `openssl rand -hex 32` -> update Space Secrets & `.env.local`.
4. **`SEED_ADMIN_PASSWORD` / `SEED_REVIEWER_PASSWORD`**: Update Space Secrets & rotate private `clouddesk` passwords in Postgres (leave public `demo` sandbox accounts unchanged).

---

## Assumptions

Where the project brief left architectural or product choices open, ProofGuard AI makes these explicit assumptions:
- **Unknown vs. Expired Dates**: KB documents without an explicit expiry date are treated as `UNKNOWN` freshness (flagged for human verification rather than silently marked verified), whereas documents past their `expiry_date` fail deterministically in Python (`EXPIRED`) regardless of LLM output.
- **Conservative Scope Grounding Over False Confidence**: Restricted scope qualifiers (e.g., *"Production databases only"*) default to `SCOPE_MISMATCH` (`NEEDS_REVIEW`) whenever a claim omits or generalizes beyond that boundary, prioritizing zero false approvals over autofill throughput.
- **Contractual & Compliance Commitment Firewall**: Statements involving SLA percentages, uptime guarantees, liability/indemnity, breach deadlines, or compliance certifications require explicit human review; `CRITICAL` commitment flags are hard-blocked even for Admins until the draft text is edited.
- **Self-Contained Auth & Workspace Isolation**: Authentication uses scrypt password hashes and workspace-scoped HMAC-SHA256 Bearer tokens (`12h` TTL) paired with Postgres `org_id` isolation so the app deploys cleanly on free tiers without external OAuth/IdP setup, keeping a sandboxed `demo` workspace separate from private workspaces (`clouddesk`).
- **In-Process Async Job Queue**: Background verification and document indexing use stdlib `ThreadPoolExecutor` + per-question Postgres transactions and partial unique index `uq_jobs_active_run_per_org` (single active run per org) instead of an external Redis/Celery broker, avoiding extra paid infrastructure while keeping cold starts fast.
- **Synthetic Data Scope**: All built-in CloudDesk KB files and 60 questionnaire items are 100% synthetic fixtures (`demo_data/generate_demo_data.py`), assuming external free-tier LLM API calls only process synthetic or approved non-confidential inputs.

---

## AI-Tools & External Data Handling Disclosure, Trade-Offs, Pricing & Links

- **AI-Tools Disclosure**: **Google Antigravity** was the sole AI coding assistant used during development (no other AI coding tools were used). It assisted with initial boilerplate scaffolding, refactoring React components, writing synthetic CloudDesk test fixtures, and expanding pytest/end-to-end verification tests; all verification gates, rule-based risk rules, auth checks, SQL constraints, and evaluation runs were reviewed and verified directly.
- **External Provider Data Handling**: When `LLM_PROVIDER` or `AUDITOR_BACKEND` uses **Google Gemini** (`gemini-3.5-flash-lite` / `gemini-3.5-flash`), retrieved KB passages and questionnaire text are transmitted to that provider — **use synthetic data only**; do not upload private or regulated customer data.
- **Trade-Offs & Roadmap**: Plain SQL (`psycopg`) keeps multi-table lineage and partial unique indexes (`uq_jobs_active_run_per_org`) transparent without ORM magic; in-process `ThreadPoolExecutor` + rate limiter avoid Redis/Celery overhead (future multi-worker scaling can move to Postgres `SKIP LOCKED`), and next roadmap milestones add OIDC SSO plus bi-directional Jira/Linear remediation task sync.
- **Pricing Idea**: Starter (`$149/mo`, 1 workspace / 250 Qs/mo + `.xlsx` export), Growth (`$499/mo`, Commitment Firewall + Change Impact Simulator + audit CSV), Enterprise (custom VPC LLM + SSO + Jira/Linear sync).
- **Links**:
  - **GitHub Repository**: <https://github.com/inpersonin/internship>
  - **Live Demo Frontend (Primary — Vercel)**: <https://proofguard-ai.vercel.app>
  - **Backend API Health**: <https://inpersonin-internship.hf.space/api/health>
  - **3-Minute Demo Video**: *(Add unlisted YouTube / Loom link after recording `DEMO_SCRIPT.md`)*
