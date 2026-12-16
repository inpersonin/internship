import React, { useMemo, useState } from 'react';
import { Badge, formatLabel } from '../ui/Primitives.jsx';
import { ChartContainer, resolveToneColor } from './common.jsx';

const SUB_SCORE_ENUM_MAP = {
  evidence_support: {
    STRONG: { pct: 100, tone: 'success', text: 'Strong' },
    PARTIAL: { pct: 60, tone: 'warning', text: 'Partial' },
    HUMAN_ATTESTED: { pct: 65, tone: 'attested', text: 'Attested' },
    WEAK: { pct: 25, tone: 'destructive', text: 'Weak' },
    NONE: { pct: 0, tone: 'destructive', text: 'None' },
  },
  freshness: {
    CURRENT: { pct: 100, tone: 'success', text: 'Current' },
    UNKNOWN: { pct: 55, tone: 'warning', text: 'Unknown' },
    EXPIRED: { pct: 10, tone: 'destructive', text: 'Expired' },
  },
  scope_applicability: {
    MATCHED: { pct: 100, tone: 'success', text: 'Matched' },
    MATCHED_RESTRICTED: { pct: 70, tone: 'warning', text: 'Restricted' },
    MISMATCH: { pct: 15, tone: 'destructive', text: 'Mismatch' },
  },
  contradiction_status: {
    NONE: { pct: 100, tone: 'success', text: 'None' },
    CONTRADICTED: { pct: 10, tone: 'destructive', text: 'Contradicted' },
  },
  auditor_verdict: {
    PASSED: { pct: 100, tone: 'success', text: 'Passed' },
    PASSED_WITH_CAVEATS: { pct: 65, tone: 'warning', text: 'Caveats' },
    PENDING: { pct: 50, tone: 'warning', text: 'Pending' },
    INSUFFICIENT_EVIDENCE: { pct: 20, tone: 'destructive', text: 'Insufficient' },
    FAILED: { pct: 10, tone: 'destructive', text: 'Failed' },
  },
  commitment_risk: {
    NONE: { pct: 100, tone: 'success', text: 'None' },
    LOW: { pct: 85, tone: 'success', text: 'Low' },
    MEDIUM: { pct: 55, tone: 'warning', text: 'Medium' },
    HIGH: { pct: 25, tone: 'destructive', text: 'High' },
    CRITICAL: { pct: 10, tone: 'critical', text: 'Critical' },
  },
};

function normalizeSubScore(key, val) {
  const raw = typeof val === 'object' ? (val.score ?? val.value ?? val.status ?? '') : val;
  const note = typeof val === 'object' ? val.reason || val.note || '' : '';
  const num = typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== '' && !Number.isNaN(Number(raw)))
    ? Number(raw)
    : Number.NaN;

  if (Number.isFinite(num)) {
    const pct = Math.min(100, Math.max(0, num <= 1 && num >= 0 ? Math.round(num * 100) : Math.round(num)));
    const tone = pct >= 80 ? 'success' : pct >= 55 ? 'warning' : 'destructive';
    return { key, label: formatLabel(key), pct, tone, statusText: '', note };
  }

  const enumKey = String(raw || '').trim().toUpperCase();
  const mapped = SUB_SCORE_ENUM_MAP[key]?.[enumKey];
  if (mapped) {
    return { key, label: formatLabel(key), pct: mapped.pct, tone: mapped.tone, statusText: mapped.text, note };
  }

  return {
    key,
    label: formatLabel(key),
    pct: 50,
    tone: 'warning',
    statusText: enumKey ? formatLabel(enumKey) : 'Unknown',
    note,
  };
}

/** 7-factor confidence breakdown displayed as compact annotated meters. */
export const MeterGroup = React.memo(function MeterGroup({
  subScores = {},
  loading = false,
  emptyTitle = 'No verification scores yet',
}) {
  const entries = useMemo(() => {
    if (!subScores || typeof subScores !== 'object') return [];
    return Object.entries(subScores)
      .filter(([, v]) => v !== null && v !== undefined)
      .map(([key, val]) => normalizeSubScore(key, val));
  }, [subScores]);

  return (
    <ChartContainer loading={loading} isEmpty={!entries.length} emptyTitle={emptyTitle}>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {entries.map((m) => {
          const color = resolveToneColor(m.tone);
          return (
            <div key={m.key} className="bg-accent rounded p-2.5 border border-border space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs font-mono">
                <span className="text-foreground/90 truncate">{m.label}</span>
                <span className="font-semibold text-foreground shrink-0 tabular-nums">
                  {m.statusText ? `${m.statusText} · ${m.pct}%` : `${m.pct}%`}
                </span>
              </div>
              <div className="h-1.5 w-full rounded bg-secondary overflow-hidden">
                <div className="h-full" style={{ width: `${m.pct}%`, backgroundColor: color }} />
              </div>
              {m.note && <div className="text-[11px] text-muted-foreground line-clamp-2">{m.note}</div>}
            </div>
          );
        })}
      </div>
    </ChartContainer>
  );
});

/** Chronological vertical timeline for expiry dates, version history, or task due dates. */
export const TimelineChart = React.memo(function TimelineChart({
  items = [],
  loading = false,
  emptyTitle = 'No dated milestones yet',
  emptyDescription = 'Add document expiry dates or task due dates to track freshness on a timeline.',
}) {
  return (
    <ChartContainer
      loading={loading}
      isEmpty={!items.length}
      emptyTitle={emptyTitle}
      emptyDescription={emptyDescription}
      tableHeaders={['Item', 'Date', 'Status']}
      tableRows={items.map((it) => [it.title, it.dateLabel || '—', it.statusLabel || it.tone || '—'])}
    >
      <div className="relative pl-4 border-l border-border space-y-3">
        {items.map((item, idx) => {
          const color = resolveToneColor(item.tone || 'primary');
          return (
            <div key={item.id || idx} className="relative">
              <span
                aria-hidden="true"
                className="absolute -left-[21px] top-1.5 size-2.5 rounded-[1.5px] ring-2 ring-background"
                style={{ backgroundColor: color }}
              />
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-foreground">{item.title}</span>
                {item.dateLabel && (
                  <span className="font-mono text-muted-foreground">{item.dateLabel}</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[11px] text-muted-foreground">
                {item.subtitle && <span>{item.subtitle}</span>}
                {item.statusLabel && (
                  <Badge variant={item.tone || 'secondary'} className="text-[10px]">
                    {item.statusLabel}
                  </Badge>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </ChartContainer>
  );
});

/** Topic × Risk heatmap matrix using semantic shades. */
export const HeatmapGrid = React.memo(function HeatmapGrid({
  rows = [],
  columns = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'],
  loading = false,
  emptyTitle = 'No topic breakdown yet',
}) {
  const [hovered, setHovered] = useState(null);
  const maxCell = useMemo(() => {
    let m = 1;
    rows.forEach((r) => columns.forEach((c) => { m = Math.max(m, Number(r.counts?.[c] || 0)); }));
    return m;
  }, [rows, columns]);

  return (
    <ChartContainer
      loading={loading}
      isEmpty={!rows.length}
      emptyTitle={emptyTitle}
      tableHeaders={['Topic', ...columns]}
      tableRows={rows.map((r) => [r.topic, ...columns.map((c) => r.counts?.[c] || 0)])}
    >
      <div className="overflow-x-auto">
        <table className="w-full text-xs font-mono border-separate border-spacing-1">
          <thead>
            <tr className="text-muted-foreground uppercase">
              <th className="text-left px-2 py-1 font-medium">Topic / Sheet</th>
              {columns.map((c) => (
                <th key={c} className="text-center px-2 py-1 font-medium">{formatLabel(c)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.topic}>
                <td className="px-2 py-1.5 text-foreground/90 max-w-[180px] truncate">{r.topic}</td>
                {columns.map((c) => {
                  const val = Number(r.counts?.[c] || 0);
                  const alpha = val ? Math.max(0.22, val / maxCell) : 0.05;
                  const toneColor =
                    c === 'CRITICAL'
                      ? 'var(--color-critical)'
                      : c === 'HIGH'
                      ? 'var(--color-destructive)'
                      : c === 'MEDIUM'
                      ? 'var(--color-warning)'
                      : 'var(--color-success)';
                  return (
                    <td
                      key={c}
                      onMouseEnter={() => setHovered(`${r.topic} · ${c}: ${val}`)}
                      onMouseLeave={() => setHovered(null)}
                      style={{ backgroundColor: toneColor, opacity: alpha }}
                      className="text-center rounded py-1.5 px-2 text-white font-semibold"
                    >
                      {val}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {hovered && <div className="text-[11px] font-mono text-muted-foreground pt-1">{hovered}</div>}
      </div>
    </ChartContainer>
  );
});

/**
 * Three-column SVG + card bezier lineage map:
 * KB Passages/Docs -> Dependent Claims -> Impacted Answers (capped top-N per column with "+n more").
 */
export const FlowMap = React.memo(function FlowMap({
  evidence = [],
  answers = [],
  maxNodes = 5,
  loading = false,
  emptyTitle = 'No dependency links matched',
}) {
  const { docs, claims, ansList, extraDocs, extraClaims, extraAns } = useMemo(() => {
    const docNames = [];
    const seenDoc = new Set();
    evidence.forEach((e) => {
      const lbl = e.doc_title || 'KB Passage';
      if (!seenDoc.has(lbl)) {
        seenDoc.add(lbl);
        docNames.push({ id: e.passage_id || lbl, label: lbl, sub: e.page_or_section || '' });
      }
    });

    const claimNodes = [];
    answers.forEach((a) => {
      (a.dependent_claims || []).forEach((cl, idx) => {
        claimNodes.push({
          id: cl.id || `${a.answer_id}-${idx}`,
          label: String(cl.claim_text || '').slice(0, 48),
          ansId: a.answer_id,
        });
      });
    });

    const ansNodes = answers.map((a) => ({
      id: a.answer_id,
      label: `Q${a.question_index}: ${String(a.question_text || '').slice(0, 42)}`,
      risk: a.projected_risk || 'HIGH',
    }));

    return {
      docs: docNames.slice(0, maxNodes),
      extraDocs: Math.max(0, docNames.length - maxNodes),
      claims: claimNodes.slice(0, maxNodes),
      extraClaims: Math.max(0, claimNodes.length - maxNodes),
      ansList: ansNodes.slice(0, maxNodes),
      extraAns: Math.max(0, ansNodes.length - maxNodes),
    };
  }, [evidence, answers, maxNodes]);

  const rowsCount = Math.max(docs.length, claims.length, ansList.length, 1);
  const svgHeight = rowsCount * 54 + 20;

  return (
    <ChartContainer loading={loading} isEmpty={!docs.length && !ansList.length} emptyTitle={emptyTitle}>
      <div className="space-y-2">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="space-y-2">
            <div className="font-mono uppercase text-[11px] text-muted-foreground">1. Source Evidence</div>
            {docs.map((d) => (
              <div key={d.id} className="bg-accent border border-primary/40 rounded p-2">
                <div className="font-medium text-foreground truncate">{d.label}</div>
                {d.sub && <div className="text-[11px] font-mono text-muted-foreground truncate">{d.sub}</div>}
              </div>
            ))}
            {extraDocs > 0 && <div className="text-[11px] font-mono text-muted-foreground">+{extraDocs} more sources</div>}
          </div>

          <div className="space-y-2 relative">
            <div className="font-mono uppercase text-[11px] text-muted-foreground">2. Linked Claims</div>
            {claims.map((c) => (
              <div key={c.id} className="bg-accent border border-warning/40 rounded p-2">
                <div className="text-foreground/90 truncate">"{c.label}"</div>
              </div>
            ))}
            {extraClaims > 0 && <div className="text-[11px] font-mono text-muted-foreground">+{extraClaims} more claims</div>}
          </div>

          <div className="space-y-2">
            <div className="font-mono uppercase text-[11px] text-muted-foreground">3. Impacted Answers</div>
            {ansList.map((a) => (
              <div key={a.id} className="bg-accent border border-destructive/50 rounded p-2">
                <div className="font-medium text-foreground truncate">{a.label}</div>
                <div className="text-[11px] font-mono text-destructive">{formatLabel(a.risk)}</div>
              </div>
            ))}
            {extraAns > 0 && <div className="text-[11px] font-mono text-muted-foreground">+{extraAns} more answers</div>}
          </div>
        </div>

        <svg
          role="img"
          aria-label="Evidence to claims to impacted answers bezier lineage"
          viewBox={`0 0 600 ${Math.min(110, svgHeight)}`}
          className="hidden md:block w-full h-12 opacity-75"
        >
          {Array.from({ length: Math.min(5, rowsCount) }).map((_, i) => {
            const x1 = 90;
            const x2 = 300;
            const x3 = 510;
            const y = 14 + i * 18;
            return (
              <g key={i}>
                <path d={`M ${x1} ${y} C 180 ${y}, 210 46, ${x2} 46`} fill="none" stroke="var(--color-primary)" strokeWidth="1.5" strokeOpacity="0.65" />
                <path d={`M ${x2} 46 C 390 46, 420 ${y}, ${x3} ${y}`} fill="none" stroke="var(--color-destructive)" strokeWidth="1.5" strokeOpacity="0.65" />
                <circle cx={x1} cy={y} r="3" fill="var(--color-primary)" />
                <circle cx={x2} cy="46" r="3.5" fill="var(--color-warning)" />
                <circle cx={x3} cy={y} r="3" fill="var(--color-destructive)" />
              </g>
            );
          })}
        </svg>
      </div>
    </ChartContainer>
  );
});
