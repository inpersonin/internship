# ProofGuard AI — UI Revamp Feature Parity Checklist

Baseline commit: `main` (`a57effe`, tagged `pre-ui-revamp`)
Target branch: `ui-revamp`

| # | Feature Area | Requirement / Behavior | Verification Evidence | Status |
|---|---|---|---|---|
| 1 | Auth & Demo Access | One-click "Demo Login - Admin" -> `#/dashboard`, "Demo Login - Reviewer" -> `#/review` | | [ ] |
| 2 | Cold-Start Waking | Login handles sleeping HF Space with waking banner, retry backoff, and retry action | | [ ] |
| 3 | Normal Email/Password Auth | Standard email, password, and role login form works; failed non-demo logins lock out safely | | [ ] |
| 4 | Role Nav & Route Guards | Admin sees full nav; Reviewer sees Review-only nav and cannot access admin routes | | [ ] |
| 5 | WakingBanner & Status | Top waking banner polls `/api/health` (with 60s cache) without blocking UI | | [ ] |
| 6 | Toasts & Confirm Dialogs | Toast notifications & 2/3-button confirm dialogs work with Esc & focus trap | | [ ] |
| 7 | Review Queue List | Sorted by risk (`CRITICAL` > `HIGH` > `MEDIUM` > `LOW`), filter chips, "More Filters" menu, search, progress bar/ring | | [ ] |
| 8 | Review Detail & Claims | Atomic claim chips grouped/styled by status; click chip expands evidence doc/page/date/scope/passage | | [ ] |
| 9 | 7 Sub-Scores & Auditor | 7 confidence sub-scores visual meter/radar + explanations, commitment firewall flags, auditor verdict & fix | | [ ] |
| 10 | Edit & Background Re-Verify | Save & Re-Verify triggers `VERIFYING` polling; Approve blocked until done; error + Retry button on failure | | [ ] |
| 11 | Reviewer Attestation Flow | "Attest without document evidence" checkbox + required reason; `HUMAN_ATTESTED`; compliance topics require Admin approval | | [ ] |
| 12 | Approve / Reject / Evidence | Approve + auto-advance, Admin override with rationale, Reject with reason, Request Evidence task creation | | [ ] |
| 13 | Critical Commit Block | `CRITICAL` commitment flags stay non-overridable even for Admin | | [ ] |
| 14 | Keyboard Shortcuts | `J` / `K` next/prev, `A` approve, `R` reject, `E` focus editor, `?` toggle help dialog | | [ ] |
| 15 | Question History Drawer | Slide-over Drawer shows approvals, tasks, audit history, baseline provenance, linked doc events | | [ ] |
| 16 | Multi-Tab & Mobile Review | Links open in new tab cleanly sharing auth (`localStorage`); mobile shows list -> detail -> back | | [ ] |
| 17 | Overview (Admin) | StatCards with count-up, Donut, SegmentedBar, claims bar, approvals AreaChart, freshness Timeline, Commitments bar, Eval comparison, Needs Attention, Reset demo data | | [ ] |
| 18 | Knowledge Page | Upload KB doc with live processing status, version list/timeline, metadata & expiry edit with inline validation, duplicate warning, category/expiry charts | | [ ] |
| 19 | Questionnaires Page | Upload `.xlsx`/`.csv`, detail toggle (`concise`/`detailed`), Run job with live progress/ETA/Cancel/Resume/Retry-Failed, Excel & Audit CSV export | | [ ] |
| 20 | Risk Center Page | Claims, Commitments (grouped, Create Task), Audit Log (expandable metadata + deep links) tabs, charts, pagination | | [ ] |
| 21 | Impact Page | `OBSERVED` version diff upload, `SIMULATED` what-if simulator, result stacked bar + FlowMap diagram, Save Simulation + Load/Delete, unsaved prompt | | [ ] |
| 22 | Tasks Page | Status/priority Donut, due-date Timeline, Assign owner/priority/due date, Resolve by uploading evidence & re-verifying | | [ ] |
| 23 | Users Page | Create Admin/Reviewer, Activate/Deactivate, Delete (protected for last admin/self/seeded demo), mobile card view | | [ ] |
| 24 | Performance & SWR Caching | Background polling pauses when tab hidden; `/api/bootstrap`, `/details-bundle`, hover prefetching, cross-tab `localStorage` SWR cache | | [ ] |
| 25 | Feature-Detected Analytics | New UI uses `GET /api/analytics/overview` cleanly and degrades gracefully if endpoint returns 404 | | [ ] |
| 26 | Responsive & A11y | Zero horizontal overflow (`scrollWidth <= clientWidth`) at 360/768/1280/1920px; visible focus rings; 44px touch targets; `prefers-reduced-motion` | | [ ] |
