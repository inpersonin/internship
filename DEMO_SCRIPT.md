# ProofGuard AI — 3-Minute Timed Demo Video Script

Record directly from the live Vercel URL (**<https://proofguard-ai.vercel.app>**) in a **fresh Incognito window**.

---

## Pre-Recording Checklist (Do This 2 Minutes Before Recording)

1. **Warm the HF Space**: Open <https://inpersonin-internship.hf.space/api/health> in a tab and confirm `"status": "ok"` and `"embedding_status": "ready"`.
2. **Reset the Demo Workspace**: Click **Demo Login — Admin** -> click **Reset demo data** -> confirm **Restore Seeded Demo** so all 9 KB docs, 60 questions, 2 pre-approved samples, and tasks are clean.
3. **Open Fresh Incognito Window**: Navigate to the live frontend URL at `#/login` (zoom 100%, bookmarks bar hidden) and start recording.

### Fallback Plan If the Space Sleeps During Recording
- Because `LoginPage.jsx` includes automatic server wake-up recovery, clicking **Demo Login — Admin** while sleeping displays *"Waking up the server, this can take up to a minute"* with a spinner and logs in automatically once healthy.
- If live Gemini rate-limits mid-recording, ProofGuard degrades cleanly to its deterministic evidence-grounded fallback without crashing; or switch to local `uvicorn app.main:app --port 8000` + `npm run dev` as an instant zero-network fallback.

---

## Timed Script (0:00 – 3:00)

### `0:00 – 0:20` | The Problem & Three Differentiators
- **Visual**: Stay on `#/login` showing *"One-Click Live Demo & Sign In"* and *"Demo uses synthetic CloudDesk data only."*
- **Voiceover**: *"Security questionnaires take teams days because standard RAG drafts look confident even when evidence is missing, expired, or mis-scoped. ProofGuard AI solves that with three hard guarantees: per-claim verification with Python-enforced dates and scope, a non-overridable Commitment Firewall, and Change Impact tracking—all backed by format-preserving Excel export."*

### `0:20 – 0:40` | One-Click Demo Login as Admin (`#/dashboard`)
- **Visual**: Click **Demo Login — Admin** (one click, no password typing). Land on **Overview** (`#/dashboard`).
- **Voiceover**: *"One click signs into our isolated synthetic CloudDesk demo workspace with scrypt-hashed accounts and HMAC tokens. Immediately Overview surfaces count-up KPIs, the risk donut, verification pipeline bar, evaluation benchmark chart, and the right-hand Needs Attention and System Telemetry rail."*

### `0:40 – 1:20` | Questionnaire Run & Claim-Level Verification (`#/questionnaires` -> `#/review`)
- **Visual**:
  1. Open **Questionnaires** (`#/questionnaires`) -> show `ACME 60-Question Security Questionnaire (Demo)` and explain **Run Verification** launches an HTTP `202` background job pool (`ThreadPoolExecutor` + DB uniqueness lock preventing concurrent duplicate runs).
  2. Click **Open Review Queue** -> open **Q1 (AES-256)** to show the `"Production databases only"` scope chip, then open **Q6 (ISO 27001)** (`EXPIRED` `2025-10-31`) and **Q5/Uptime** showing **CRITICAL (No Override)** blocking approval on a `99.99%` SLA trap.
- **Voiceover**: *"Every draft is broken into atomic claims checked independently. Even if an LLM misses it, Python blocks expired certificates like ISO 27001 from 2025-10-31 and enforces production-only scope limits. Meanwhile, CRITICAL contractual commitments like 99.99% uptime cannot be overridden—even by an Admin."*

### `1:20 – 1:50` | Change Impact: What-If Simulator & Source Re-Upload (`#/impact` & `#/knowledge`)
- **Visual**:
  1. Open **Change Impact** (`#/impact`) -> enter `"Hosting moves from Mumbai to Singapore"` in **What-If Change Simulator** -> click **Run Simulation** -> highlight the `Simulated Only` badge, stacked impact bar, and 3-column **Dependency Lineage Flow** (`Evidence -> Claims -> Answers`) plus **Save Simulation**.
  2. Open **Knowledge Base** (`#/knowledge`) -> point out `09_poisoned_vendor_faq.txt` (`1 Injection Warn` badge) and document expiry gauges, click **Metadata & Versions** on `01 Encryption Standard` to show its vertical **Version Timeline** and validity dates.
- **Voiceover**: *"On Change Impact, teams can run a read-only what-if simulation—like moving hosting from Mumbai to Singapore—to see affected answers before making a change. And when a KB file is updated, immutable versioning diffs passages and flags stale approvals cleanly without rewriting history."*

### `1:50 – 2:25` | One-Click Demo Login as Reviewer & Guardrails (`#/review`)
- **Visual**:
  1. Click **Sign Out** -> click **Demo Login — Reviewer** (one click, lands straight on `#/review`).
  2. Click **Q9 (FedRAMP)** (`Insufficient Evidence | High Risk`), type `"no"` into the editor, click **Save & Re-Verify**, and show it stays blocked while **History (N)** opens a right-side slide-over timeline of every edit and evidence check (pressing `?` opens `J`/`K`/`A`/`R`/`E` shortcuts, visible in Reviewer's Telemetry drawer too).
  3. Click **Request Evidence** to create a task, then click **Q2** / a clean verified draft and press **`A`** (or **Approve**) showing auto-advance to the next question.
- **Voiceover**: *"Switching to Demo Reviewer takes one click and enforces strict RBAC—admin pages are hidden and blocked at the API level. Human edits run through the exact same verifier in the background, so typing an ungrounded 'no' on FedRAMP still stays blocked until you request missing evidence or attest with a written audit reason. Clean items approve in one keystroke with keyboard shortcuts."*

### `2:25 – 2:45` | Format-Preserving Excel Export & Audit Trail (`#/questionnaires` & `#/risk`)
- **Visual**:
  1. Switch back to **Demo Login — Admin** -> open **Questionnaires** -> click **Export Approved Excel** (show downloaded `.xlsx`) and **Export Audit CSV**.
  2. Briefly open **Risk Center** (`#/risk` -> **Audit Log**) showing immutable actor/timestamp lineage (`Answer`, `Document`, `Task`, `User`).
- **Voiceover**: *"Only approved answers export back into the buyer's original Excel workbook—preserving merged headers, sheets, and column widths, leaving unverified questions blank instead of guessing. Every draft, edit, attestation, and export is recorded in the immutable audit log."*

### `2:45 – 3:00` | Evaluation Results, Honest Limitations & Close
- **Visual**: Return to **Overview** (`#/dashboard`) showing **Evaluation: Plain RAG vs ProofGuard** grouped bar chart (`10/10` unanswerables, `4/4` expired, `9/12` risky claims with `BAAI/bge-small-en-v1.5`, `1.000` commitment precision, `8/36` conservative mock false positives). Click **Reset demo data** to leave the demo clean.
- **Voiceover**: *"Evaluated on 60 labeled questions using `BAAI/bge-small-en-v1.5`, ProofGuard catches 10/10 unanswerables, 4/4 expired certificates, and 9/12 risky claims with 1.000 commitment precision, trading conservative review flags for zero fabricated approvals. Try it yourself in one click at the live link below."*
