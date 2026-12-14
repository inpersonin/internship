# ProofGuard AI

**Evidence-first RFP & Security Questionnaire Autofill Agent** built on one core rule: *never confuse a plausible answer with a verified answer.*

ProofGuard AI never invents certifications, policies, SLA numbers, or contractual controls. When evidence is missing, it flags `INSUFFICIENT_EVIDENCE` and creates a concrete evidence-request task instead of fabricating prose.

---

## Architecture Overview

```mermaid
flowchart LR
    UI["React 19 + Vite + Tailwind v4 (GitHub Pages)"] --> API["FastAPI Backend (HF Spaces / Local)"]
    API --> PG["PostgreSQL 10 Tables (Plain psycopg, No ORM)"]
    API --> EMB["Local Hugging Face Embeddings (BAAI/bge-small-en-v1.5 + NumPy Cosine)"]
    API --> GEN["Generator LLM (Free-Tier API via requests + llm_cache)"]
    API --> AUD["Independent Auditor (Gemini API default / Optional Local Qwen)"]
    API --> XLSX["openpyxl Format-Preserving Exporter"]
```

### Three Core Differentiators
1. **Claim-Level Verification (`backend/app/claim_verifier.py`)**: Splits every draft into atomic claims, retrieves each claim's own best passage (one citation per claim, never a whole-paragraph blob), and verifies `VERIFIED`, `PARTIALLY_SUPPORTED`, `UNSUPPORTED`, `CONTRADICTED`, `EXPIRED`, or `SCOPE_MISMATCH`. **Expiry and scope rules are enforced strictly in plain Python** against stored `expiry_date` and `scope_tag` fields so an LLM can never override them. Risk is rule-based across 7 transparent sub-scores (never a single LLM-generated confidence percentage).
2. **Commitment Firewall (`backend/app/commitment_firewall.py`)**: Detects guarantees, SLA/uptime numbers, breach deadlines, RTO/RPO, data residency promises, certifications, future roadmap commitments, and absolutes via regex/rules + SLA/policy comparison. Every finding is labeled `"Potential commitment for human review"` (never legal advice), routed to `legal`, `sales_leadership`, or `security`, and **`CRITICAL` commitments cannot be overridden** even by an Admin—the answer must be edited first.
3. **Change Impact (`backend/app/change_impact.py`)**:
   - **Document Re-Upload (`OBSERVED`)**: Creates a new immutable `document_versions` row, diffs passages via `text_hash` + cosine similarity, and marks dependent answers `STALE_SOURCE_CHANGED` while keeping historical `approvals` untouched.
   - **What-If Simulator (`SIMULATED`)**: Evaluates hypothetical changes (e.g., *"Hosting moves from Mumbai to Singapore"*), lists affected evidence and dependent answers with reasons alongside unaffected answers, and never alters live answers or historical approvals.

---

## Database Schema (10 PostgreSQL Tables, Plain SQL)

`documents`, `document_versions`, `passages`, `answers`, `claims`, `claim_evidence`, `approvals`, `tasks`, `audit_log`, and `llm_cache`. Every table includes `org_id`, foreign keys, timestamps, and indexes (`backend/app/schema.sql`). Reprocessing never loses history because every generated draft, model, and prompt version is appended to `audit_log`.

---

## Quickstart (Local Run)

### 1. Start PostgreSQL & Configure Environment
```bash
cp .env.example .env
# Edit DATABASE_URL (local Postgres, Neon, or Supabase)
# For instant offline demo without API keys, keep LLM_PROVIDER=mock and AUDITOR_BACKEND=mock
# For live free-tier runs, set LLM_PROVIDER=groq + GENERATOR_API_KEY and AUDITOR_BACKEND=gemini + AUDITOR_API_KEY
```

### 2. Run Backend
```bash
cd backend
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

### 3. Seed Synthetic "CloudDesk" Demo Data (One Command)
```bash
python3 backend/seed_demo.py http://localhost:8000
```
This uploads all 8 fictional CloudDesk KB documents, 1 synthetic poisoned FAQ (`09_poisoned_vendor_faq.txt`), and the messy 60-question Excel questionnaire (`clouddesk_security_questionnaire_60q.xlsx`).

### 4. Run Frontend
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173`. Use the sidebar **Demo role switch** (`X-Role`: `admin` / `reviewer`, `X-User`: approver name).

### 5. Run Automated Tests (All 11 Must-Pass Tests)
```bash
cd backend
PYTHONPATH=. pytest -v
# Or with stdlib unittest:
PYTHONPATH=. python3 -m unittest discover -s tests -v
```

---

## Deployment

- **Backend (Hugging Face Spaces)**: Push `backend/` as a Docker Space. `backend/Dockerfile` bakes `BAAI/bge-small-en-v1.5` into the image during build to avoid slow cold starts and exposes port `7860`. Set Space secrets (`DATABASE_URL`, `ALLOWED_ORIGINS`, `LLM_PROVIDER`, `GENERATOR_API_KEY`, `AUDITOR_BACKEND`, `AUDITOR_API_KEY`).
- **Database**: Any free-tier PostgreSQL (Neon or Supabase) using standard `psycopg` `DATABASE_URL`.
- **Frontend (GitHub Pages)**: Push to `main` with `.github/workflows/deploy-pages.yml` and set repository variable `VITE_API_BASE_URL` to your HF Space URL (and add your `https://<user>.github.io` origin to `ALLOWED_ORIGINS` in the Space).

---

## Evaluation: Plain-RAG Baseline vs. Full ProofGuard Pipeline

Evaluated on all **60 labeled synthetic CloudDesk questions** (`demo_data/expected_outcomes_60q.json`, including 10 strictly unanswerable questions and 4 expired ISO 27001 questions) plus 5 adversarial commitment probes. Reproduce anytime via `python3 evaluation/run_eval.py` (or `--live` for live API keys).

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

## Security, Auth & Data-Handling Disclosure

- **Demo Role Switch**: `X-Role` (`admin` / `reviewer`) and `X-User` are a **demo role switch for hackathon evaluation, NOT real authentication**. Real production deployments must replace header parsing in `backend/app/security.py` with OAuth2/OIDC JWT verification.
- **Untrusted Document Isolation**: Uploaded files are validated for extension and size, never executed, scanned for prompt-injection patterns (`contains_injection_warning`), and wrapped in `<untrusted_evidence>` delimiters. Verified against `09_poisoned_vendor_faq.txt` (Test #11).
- **External LLM Data Handling**: When `LLM_PROVIDER` or `AUDITOR_BACKEND` is set to an external free-tier API (e.g., Groq or Google Gemini API), retrieved passages and questionnaire text are transmitted to those providers. **Use synthetic data only**; do not upload confidential or regulated customer data.
- **Human Approval Gate**: Only human-approved answers are exported into the filled `.xlsx`; unapproved and `INSUFFICIENT_EVIDENCE` rows are explicitly marked and never fabricated.

---

## Key Assumptions, Trade-Offs & Pricing Idea

- **Plain SQL (`psycopg`) over ORM**: Keeps every lineage join (`answers -> claims -> claim_evidence -> passages -> document_versions`) transparent and interview-explainable.
- **NumPy Cosine over Vector DB**: Zero external infrastructure; exact cosine similarity over thousands of KB passages takes milliseconds in memory per org.
- **Synchronous `requests` + Postgres `llm_cache`**: Eliminates SQLite conflicts and prevents redundant free-tier API calls on retries or re-runs.
- **Pricing Idea (Post-Hackathon SaaS Concept)**: Starter (\$149/mo: 1 workspace, 250 questions/mo, Excel round-trip + Claim Verification), Growth (\$499/mo: Commitment Firewall, Change Impact + What-If Simulator, SSO, Audit CSV), Enterprise (Custom: self-hosted/VPC LLM + RBAC + Jira/Slack task sync).

---

## AI-Tools & Dependencies Disclosure

- All runtime libraries are documented honestly in [`DEPENDENCIES.md`](./DEPENDENCIES.md).
- AI coding assistance was used to accelerate scaffolding, synthetic fixture generation, and test authoring; all architecture constraints, database schema, Python expiry/scope enforcement rules, and verification logic were designed, reviewed, and tested against automated suites.

---

## Limitations & Roadmap

- **Current Limitations**: Header-based demo role switch (no real auth/SSO); synchronous batch processing (no distributed worker queue); regex-assisted commitment detection can miss subtle legal phrasing without a live LLM; local Qwen auditor (`AUDITOR_BACKEND=local_qwen`) is slow on CPU-only Spaces.
- **Next Steps**: OIDC/SSO authentication, real-time streaming progress for 200+ question workbooks, Jira/Linear integration for Knowledge-Gap tasks, and multi-document conflict detection across knowledge-base policies.
