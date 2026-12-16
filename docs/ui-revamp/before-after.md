# UI Revamp — Before vs. After Report

## Bundle Size Comparison (`npm run build`)

| Metric | Before (`main` @ `pre-ui-revamp`) | After (`ui-revamp`) | Change |
|---|---|---|---|
| Entry JS bundle | `370.92 kB` (`104.11 kB` gzip) | `306.38 kB` (`92.66 kB` gzip) | **`-64.54 kB` (`-11.45 kB` gzip) initial load** |
| Lazy page chunks (`React.lazy`) | 0 (monolithic bundle) | 8 split chunks (`1.92 kB` – `11.42 kB` gzip each) | Loaded only when a page opens |
| CSS bundle | `35.96 kB` (`6.95 kB` gzip) | `42.69 kB` (`8.04 kB` gzip) | `+1.09 kB` gzip (oklch tokens + animations) |
| Self-hosted fonts (`public/fonts/`) | System fonts | `Chakra Petch`, `Roboto Mono`, `Inter` (`.woff2` + licenses, ~98 KB total) | Zero external font requests |
| Third-party npm dependencies added | — | **0** (`react`, `react-dom`, `vite`, `tailwindcss`, `@tailwindcss/vite`, `@vitejs/plugin-react` unchanged) | Verified via `git diff` |

## Visual & Functional Highlights

- **Tactical Dark Design System**: Switched from generic Slate/Blue to warm charcoal surfaces (`oklch(0.2029 0.0037 345.62)`), low-opacity white 1px/2px borders (`ring-pop`), vivid blue primary (`oklch(0.4703 0.2364 263.19)`), green verified/success, amber warning, orange-red destructive, deep red critical, and distinct violet `HUMAN_ATTESTED`.
- **12-Column Shell + Contextual Right Telemetry Rail**: Desktop `xl` screens display live **System Telemetry** (API/Neon DB status, `BAAI/bge-small-en-v1.5` embedding readiness, active job ring) and **Needs Attention** feed (or Reviewer's **Queue Progress Ring + Shortcuts**); dense pages (`Review Queue`, `Knowledge Base`, `Risk Center`) reclaim full 10-column width and house telemetry inside a slide-over Bell sheet.
- **10 Hand-Written Accessible SVG Charts** (`frontend/src/components/charts/`): `Sparkline`, `RingProgress`/Donut, `SegmentedBar`, `GaugeBar`, `AreaChart` (Week/Month tabs), `BarChart` (horizontal/vertical/grouped), `MeterGroup` (confidence sub-scores), `TimelineChart`, `HeatmapGrid`, and 3-column bezier `FlowMap` (`Source Evidence -> Linked Claims -> Impacted Answers`) — every chart includes keyboard focus/hover values, honest empty states, and `"View as table"` fallbacks.
- **Responsive Verification (`360px`, `768px`, `1280px`, `1920px`)**: All 10 page/role screens measured `scrollWidth === clientWidth` with `docs/ui-revamp/before/` (`30` PNGs) and `docs/ui-revamp/after/` (`40` PNGs).
