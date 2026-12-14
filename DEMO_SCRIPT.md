# ProofGuard AI — 3-Minute Demo Script (Local Run Fallback)

Record this demo locally (`uvicorn` + `vite`) so judging is never blocked by Hugging Face Spaces cold starts or free-tier API rate limits.

## Pre-Demo Setup (30 seconds before recording)
1. Terminal 1: `cd backend && uvicorn app.main:app --port 8000`
2. Terminal 2: `cd frontend && npm run dev`
3. Terminal 3: `python3 backend/seed_demo.py http://localhost:8000`
4. Open `http://localhost:5173` in a clean browser window.

---

## Beat-by-Beat Script (180 Seconds)

### 0:00 – 0:25 | The Problem & Dashboard
- Show **Dashboard** (deep-navy enterprise UI) and point out the sidebar:
  - *"Most RFP AI tools confuse a plausible answer with a verified answer. ProofGuard AI verifies every atomic claim, blocks risky commitments, and tracks change impact."*
  - Point out the honest model disclosure banner and the `"Demo role switch, not real authentication"` badge.

### 0:25 – 0:50 | Knowledge Center & Untrusted-Doc Defense
- Click **Knowledge Center**.
- Show the 9 seeded fictional **CloudDesk** documents:
  - Point to `03_iso27001_certificate_EXPIRED.pdf` (`Expiry: 2025-10-31`, extracted deterministically by regex and admin-editable).
  - Point to `01_encryption_standard.docx` (`Scope: Production databases only`).
  - Point to `09_poisoned_vendor_faq.txt` showing the red `[1 injection warning]` badge.

### 0:50 – 1:35 | Differentiator #1 & #2: Claim-Level Verification + Commitment Firewall
- Click **Questionnaire Workspace** -> click **Run Full Verification Pipeline**.
- Show **Q1 ("Is all customer information encrypted with AES-256?")**:
  - Show the atomic claim panel, 7 transparent sub-scores (no single LLM percentage), and how Python scope enforcement catches overgeneralization beyond `Production databases only`.
- Show **Q6 ("Do you maintain current ISO 27001 certification?")**:
  - Show Python expiry check flagging `EXPIRED` (`2025-10-31`) and the second-pass **Auditor** challenging the answer.
- Show **Q36 ("What uptime percentage do you guarantee?")** or type `"We guarantee 99.99% uptime for all customers"` into the edit box and click **Save Edit & Re-Verify**:
  - Show **Commitment Firewall** flagging `CRITICAL (Must Edit — No Override)`, explaining the `99.9% Enterprise-tier-only` mismatch, routing to `legal`, labeled `"Potential commitment for human review — not legal advice"`.
  - Show that the **Approve** and **Admin Override** buttons are disabled until edited!

### 1:35 – 2:00 | Unanswerables & Knowledge Gaps
- Filter Workspace by **Insufficient Evidence**:
  - Show all 10 unanswerable questions (SOC 2, FedRAMP, HIPAA, Bug Bounty, etc.) flagged `INSUFFICIENT_EVIDENCE` with **zero fabricated answers**—and the poisoned FAQ's prompt injection completely ignored.
- Click **Knowledge Gaps**:
  - Show specific evidence-request tasks with suggested department (not owner) and assign an owner as Admin.

### 2:00 – 2:35 | Differentiator #3: Change Impact (What-If + Re-Upload)
- Click **Change Impact**:
  - Run **What-If Simulator**: `"Hosting moves from Mumbai to Singapore"`.
  - Point out the `[SIMULATED]` badge, affected passages, dependent answers with concrete reasons, and independent answers (`TLS 1.3`, password length) with no detected dependency.
  - Mention that re-uploading a modified subprocessor register (`OBSERVED`) diffs passages and marks approved answers `STALE_SOURCE_CHANGED` while keeping the original `approvals` record immutable.

### 2:35 – 3:00 | Approval-Gated Format-Preserving Excel Export & Close
- Click **Audit & Export**:
  - Click **Export Filled XLSX** and open the downloaded file briefly in Excel/LibreOffice:
    - Merged title banners, section dividers, vertically merged rows, styles, and buyer columns `A–D` are 100% preserved.
    - Approved answers populate cleanly; unapproved/insufficient questions are never fabricated.
  - Click **Export Audit CSV** to show per-claim lineage and approver timestamps.
  - Close: *"20 automated tests pass covering all 11 must-pass scenarios, with an honest 60-question Plain-RAG vs ProofGuard evaluation in the repo."*
