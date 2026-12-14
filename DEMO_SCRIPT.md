# ProofGuard AI — Judge & Live Demo Script (3 Minutes)

Judges can evaluate directly on the live site (**<https://inpersonin.github.io/internship/>**) with one-click synthetic demo credentials (`demo` org — completely separate from private secrets and safely resettable). You can also run locally (`uvicorn` + `vite`) as a rate-limit-free fallback.

## Demo Workspace Credentials (Synthetic Data Only)
- **Demo Admin**: Click **"Use demo admin"** on `#/login` (`demo-admin@proofguard.demo` / `DemoAdmin!2026`)
- **Demo Reviewer**: Click **"Use demo reviewer"** on `#/login` (`demo-reviewer@proofguard.demo` / `DemoReviewer!2026`)

---

## Beat-by-Beat Judge Walkthrough (180 Seconds)

### 0:00 – 0:25 | One-Click Judge Login & Admin Command Center (`#/dashboard`)
1. Open **<https://inpersonin.github.io/internship/>**.
2. Click **"Use demo admin"** -> **"Sign in as Admin"**.
3. On **Admin Command Center**, highlight:
   - Live metrics and the **"Needs Attention"** action cards (`Answers Needing Review`, `Unsupported Claims`, `Expired Evidence Claims`, `Unassigned Tasks`, `Failed Jobs`).
   - Honest model disclosure showing exact provider/model names and `Embeddings: ready`.

### 0:25 – 0:55 | Knowledge Base (`#/knowledge`) & Questionnaires (`#/questionnaires`)
1. Open **Knowledge** (`#/knowledge`): point out all 9 synthetic CloudDesk files, `03_iso27001_certificate_EXPIRED.pdf` (`Expiry: 2025-10-31`), and `09_poisoned_vendor_faq.txt` (`1 Injection` badge).
2. Open **Questionnaires** (`#/questionnaires`): show `ACME 60-Question Security Questionnaire (Demo)` and explain that **Run Verification** launches an HTTP `202` background job (`ThreadPoolExecutor` + DB partial unique index lock preventing concurrent duplicate runs).

### 0:55 – 2:00 | Switch to Demo Reviewer -> Non-Blocking Edit & Guardrails (`#/review`)
1. Click **Sign Out** in the sidebar -> click **"Use demo reviewer"** -> **"Sign in as Reviewer"**.
2. Note Admin-only pages (`Knowledge`, `Questionnaires`, `Users`, `Impact`, `Tasks`) are hidden and enforce `403` on the API.
3. On **Review Queue** (`#/review`, sorted `CRITICAL -> HIGH -> MEDIUM -> LOW`, shortcuts `J`/`K`/`A`/`R`/`E`/`?`):
   - Click **Q1** -> expand a claim chip to view exact passage text, evidence date, expiry, and scope enforcement.
   - Click **Q6** (ISO 27001) -> show Python date check blocking expired evidence.
   - Click into the answer editor (`E`) -> type a conservative edit (or test `"We guarantee 99.99% uptime for all customers"` to trigger the non-overridable **CRITICAL Commitment Firewall**) -> click **Save & Re-Verify**.
   - **Observe**: **Save & Re-Verify** returns immediately with status `VERIFYING`, disables **Approve** for that item while verification runs in the background, and lets you move cleanly to other questions (`J`/`K`) without freezing the UI! Once verification finishes, it unlocks (or surfaces Retry if failed).
   - Approve a verified clean question (`A`) -> auto-advances to the next item.

### 2:00 – 3:00 | Risk Center, Impact Simulator, Excel Export & Demo Reset
1. Sign back in via **"Use demo admin"**:
   - Open **Risk Center** (`#/risk` — `Atomic Claims`, grouped `Commitment Firewall`, `Audit Log`) and **Impact** (`#/impact`).
   - Run **What-If Simulator** (`"Hosting moves from Mumbai to Frankfurt"`) and point out `[Simulated Only]` (never mutates approvals).
   - Open **Questionnaires** -> click **Export Approved Excel** (format-preserving `.xlsx` with buyer columns A–D & styles intact, zero fabricated answers) and **Export Audit CSV**.
   - Finally, return to **Home** (`#/dashboard`) -> click **Reset demo data** -> confirm in the dialog. Wait ~6s as the workspace restores all 9 KB documents, 60 questions, baseline approvals, and logs `DEMO_DATA_RESET` cleanly in the Audit Log!
