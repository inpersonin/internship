# ProofGuard AI — 3-Minute Demo Script (Local Run Fallback)

Record this demo locally (`uvicorn` + `vite`) so judging is never blocked by Hugging Face Spaces cold starts or free-tier API rate limits.

## Pre-Demo Setup (30 seconds before recording)
1. Ensure `.env` (or `.env.local`) defines `DATABASE_URL`, `AUTH_SECRET`, `SEED_ADMIN_PASSWORD`, and `SEED_REVIEWER_PASSWORD`.
2. Terminal 1: `cd backend && uvicorn app.main:app --port 8000`
3. Terminal 2: `cd frontend && npm run dev`
4. Terminal 3: `python3 backend/seed_demo.py http://localhost:8000`
5. Open `http://localhost:5173` in a clean browser window.

---

## Beat-by-Beat Script (180 Seconds)

### 0:00 – 0:25 | Admin Sign-In, Needs-Attention Home & Async Jobs
- Sign in on **Login** using **Admin sign-in** (`admin@clouddesk.io`).
- Show the **Home** dashboard (`#/dashboard`):
  - *"Most RFP AI tools confuse a plausible answer with a verified answer. ProofGuard AI separates Admin configuration from Reviewer sign-off using salted scrypt passwords and signed Bearer tokens."*
  - Point out the **"Needs Attention"** action cards linking directly to unsupported claims, expired evidence, stale answers, and unassigned tasks, plus honest model disclosure banners.

### 0:25 – 0:50 | Knowledge Base (`#/knowledge`) & Untrusted-Doc Defense
- Navigate to **Knowledge**.
- Show the 9 seeded fictional **CloudDesk** documents:
  - Point to `03_iso27001_certificate_EXPIRED.pdf` (`Expiry: 2025-10-31`, editable via the Metadata & Versions drawer with inline date validation).
  - Point to `01_encryption_standard.docx` (`Scope: Production databases only`).
  - Point to `09_poisoned_vendor_faq.txt` showing the `[1 Injection]` warning chip.
- Mention uploading a new document immediately returns HTTP `202` and updates progress live via background job polling.

### 0:50 – 1:25 | Live Questionnaire Run (`#/questionnaires`)
- Navigate to **Questionnaires**, choose **ACME 60-Question Security Questionnaire**, toggle `Detail Mode`, and click **Run Verification**.
- Show the **live job progress panel**: `done / total`, current question label, ETA, failure count, and **Cancel** / **Resume Remaining** / **Retry Failed** controls backed by `ThreadPoolExecutor` + short per-question transactions.

### 1:25 – 2:10 | Role Switch -> Reviewer Sign-In & One-Screen Review Queue (`#/review`)
- Click **Sign Out** in the sidebar and sign in via **Reviewer sign-in** (`reviewer@clouddesk.io`). Point out that Admin-only pages (`Knowledge`, `Questionnaires`, `Users`) are hidden and return `403` if probed.
- Stay in **Review Queue** (sorted CRITICAL -> HIGH -> MEDIUM -> LOW, filter chips, `J/K/A/R/E/?` shortcuts, mobile two-screen support):
  - Open **Q1 ("AES-256")**: click a claim chip to expand the exact retrieved passage (`Production databases only`), evidence date, scope, and verdict rationale.
  - Open **Q6 ("ISO 27001")**: show Python date check flagging `EXPIRED` (`2025-10-31`) and blocking approval until remediated.
  - Edit an answer to claim `"We guarantee 99.99% uptime for all customers"` and click **Edit & Re-Check**:
    - **Commitment Firewall** flags `CRITICAL (Non-overridable)`, explains the `99.9% Enterprise-tier-only` mismatch, routes to `legal`, and keeps **Approve** disabled.
  - Filter **Insufficient Evidence** (`INSUFFICIENT_EVIDENCE`), show zero fabricated answers, and click **Request Evidence** to open a remediation task.
  - Click **Approve** on a clean answer and show automatic advance to the next item.

### 2:10 – 3:00 | Tasks Resolution, Change Impact (`#/impact`), & Approval-Gated Export
- Sign back in as **Admin** (`admin@clouddesk.io`):
  - Briefly open **Risk Center** (`#/risk`) tabs (`Atomic Claims`, grouped `Commitment Firewall`, `Audit Log`) and **Tasks** (`#/tasks`) showing owner/priority assignment + resolve-with-evidence upload.
  - Open **Impact** (`#/impact`) and run the **What-If Simulator** (`"Hosting moves from Mumbai to Singapore"`), highlighting `[SIMULATED Only — Never alters approvals]` vs `[OBSERVED]` version diff.
  - Return to **Questionnaires** and click **Export Approved Excel** + **Export Audit CSV**:
    - Open the downloaded `.xlsx` to verify merged headers, formatting, and cols `A–D` are intact, with unapproved/insufficient rows safely marked and never fabricated.
  - Close: *"27 automated backend tests pass (plus smoke_e2e.py and responsive UI checks at 360px, 768px, and 1280px)."*
