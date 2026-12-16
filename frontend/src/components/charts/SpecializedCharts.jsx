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
        {entries.map((m, idx) => {
          const color = resolveToneColor(m.tone);
          const spanLastOdd = entries.length % 2 === 1 && idx === entries.length - 1 ? 'sm:col-span-2' : '';
          return (
            <div key={m.key} className={`bg-accent rounded p-2.5 border border-border space-y-1.5 ${spanLastOdd}`}>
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
  const [hoverAnsId, setHoverAnsId] = useState('');
  const [hoverDocLabel, setHoverDocLabel] = useState('');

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

    const ansNodes = answers.slice(0, maxNodes).map((a) => {
      const docTitles = new Set();
      (a.dependent_claims || []).forEach((c) => {
        if (c.doc_title) docTitles.add(c.doc_title);
        const m = docNames.find((d) => String(c.reason || '').includes(d.label));
        if (m) docTitles.add(m.label);
      });
      return {
        id: a.answer_id,
        label: `Q${a.question_index}: ${String(a.question_text || '').slice(0, 42)}`,
        risk: a.projected_risk || 'HIGH',
        docTitles,
      };
    });

    const claimNodes = [];
    answers.forEach((a) => {
      (a.dependent_claims || []).forEach((cl, idx) => {
        const matchedDoc = docNames.find((d) => String(cl.reason || '').includes(d.label));
        claimNodes.push({
          id: cl.id || cl.claim_id || `${a.answer_id}-${idx}`,
          label: String(cl.claim_text || '').slice(0, 48),
          ansId: a.answer_id,
          docTitle: cl.doc_title || matchedDoc?.label || '',
        });
      });
    });

    return {
      docs: docNames.slice(0, maxNodes),
      extraDocs: Math.max(0, docNames.length - maxNodes),
      claims: claimNodes.slice(0, maxNodes),
      extraClaims: Math.max(0, claimNodes.length - maxNodes),
      ansList: ansNodes,
      extraAns: Math.max(0, answers.length - maxNodes),
    };
  }, [evidence, answers, maxNodes]);

  const rowsCount = Math.max(docs.length, claims.length, ansList.length, 1);
  const headerOffset = 28;
  const cardH = 56;
  const gapH = 8;
  const pitch = cardH + gapH;
  const svgHeight = headerOffset + rowsCount * pitch;
  const yCenter = (i) => headerOffset + cardH / 2 + i * pitch;
  const hasHover = Boolean(hoverAnsId || hoverDocLabel);

  return (
    <ChartContainer loading={loading} isEmpty={!docs.length && !ansList.length} emptyTitle={emptyTitle}>
      <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_52px_minmax(0,1fr)_52px_minmax(0,1fr)] gap-y-3 md:gap-y-0 items-start text-xs">
        {/* Column 1: Source Evidence */}
        <div>
          <div className="h-5 mb-2 font-mono uppercase text-[11px] text-muted-foreground truncate">
            1. Source Evidence
          </div>
          <div className="space-y-2">
            {docs.map((d) => {
              const active = hoverDocLabel === d.label;
              return (
                <div
                  key={d.id}
                  onMouseEnter={() => setHoverDocLabel(d.label)}
                  onMouseLeave={() => setHoverDocLabel('')}
                  className={`h-[56px] flex flex-col justify-center bg-accent border rounded px-3 relative transition-colors ${
                    active ? 'border-primary bg-primary/10' : 'border-primary/45'
                  }`}
                >
                  <div className="font-medium text-foreground truncate">{d.label}</div>
                  {d.sub && <div className="text-[11px] font-mono text-muted-foreground truncate">{d.sub}</div>}
                </div>
              );
            })}
          </div>
          {extraDocs > 0 && (
            <div className="text-[11px] font-mono text-muted-foreground mt-2">+{extraDocs} more sources</div>
          )}
        </div>

        {/* SVG Flow 1 -> 2 */}
        <svg
          aria-hidden="true"
          viewBox={`0 0 52 ${svgHeight}`}
          style={{ height: svgHeight }}
          className="hidden md:block w-[52px] shrink-0 overflow-visible"
        >
          <defs>
            <linearGradient id="pg-flow-ev-cl" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="52" y2="0">
              <stop offset="0%" stopColor="var(--color-primary)" />
              <stop offset="100%" stopColor="var(--color-warning)" />
            </linearGradient>
          </defs>
          {claims.map((c, ci) => {
            if (docs.length === 0) return null;
            const foundIdx = c.docTitle ? docs.findIndex((d) => d.label === c.docTitle) : -1;
            const di = foundIdx >= 0 ? foundIdx : ci % docs.length;
            const y1 = yCenter(di);
            const y2 = yCenter(ci);
            const active = (hoverAnsId && hoverAnsId === c.ansId) || (hoverDocLabel && docs[di]?.label === hoverDocLabel);
            return (
              <g key={`l1-${c.id}`}>
                <path
                  d={`M 0 ${y1} C 26 ${y1}, 26 ${y2}, 52 ${y2}`}
                  fill="none"
                  stroke="url(#pg-flow-ev-cl)"
                  strokeWidth={active ? 2.4 : 1.75}
                  strokeOpacity={hasHover ? (active ? 0.95 : 0.22) : 0.72}
                />
                <circle cx="2" cy={y1} r="2.8" fill="var(--color-primary)" />
                <circle cx="50" cy={y2} r="2.8" fill="var(--color-warning)" />
              </g>
            );
          })}
        </svg>

        {/* Column 2: Linked Claims */}
        <div>
          <div className="h-5 mb-2 font-mono uppercase text-[11px] text-muted-foreground truncate">
            2. Linked Claims
          </div>
          <div className="space-y-2">
            {claims.map((c) => {
              const active = (hoverAnsId && hoverAnsId === c.ansId) || (hoverDocLabel && c.docTitle === hoverDocLabel);
              return (
                <div
                  key={c.id}
                  onMouseEnter={() => setHoverAnsId(c.ansId)}
                  onMouseLeave={() => setHoverAnsId('')}
                  className={`h-[56px] flex flex-col justify-center bg-accent border rounded px-3 transition-colors ${
                    active ? 'border-warning bg-warning/10' : 'border-warning/40'
                  }`}
                >
                  <div className="text-foreground/90 truncate">"{c.label}"</div>
                  {c.docTitle && (
                    <div className="text-[10px] font-mono text-muted-foreground truncate mt-0.5">{c.docTitle}</div>
                  )}
                </div>
              );
            })}
          </div>
          {extraClaims > 0 && (
            <div className="text-[11px] font-mono text-muted-foreground mt-2">+{extraClaims} more claims</div>
          )}
        </div>

        {/* SVG Flow 2 -> 3 */}
        <svg
          aria-hidden="true"
          viewBox={`0 0 52 ${svgHeight}`}
          style={{ height: svgHeight }}
          className="hidden md:block w-[52px] shrink-0 overflow-visible"
        >
          <defs>
            <linearGradient id="pg-flow-cl-ans" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="52" y2="0">
              <stop offset="0%" stopColor="var(--color-warning)" />
              <stop offset="100%" stopColor="var(--color-destructive)" />
            </linearGradient>
          </defs>
          {claims.map((c, ci) => {
            if (ansList.length === 0) return null;
            const matchedAnsIdx = ansList.findIndex((a) => a.id === c.ansId);
            const ai = matchedAnsIdx >= 0 ? matchedAnsIdx : ci % ansList.length;
            const y1 = yCenter(ci);
            const y2 = yCenter(ai);
            const active = (hoverAnsId && hoverAnsId === c.ansId) || (hoverDocLabel && c.docTitle === hoverDocLabel);
            return (
              <g key={`l2-${c.id}`}>
                <path
                  d={`M 0 ${y1} C 26 ${y1}, 26 ${y2}, 52 ${y2}`}
                  fill="none"
                  stroke="url(#pg-flow-cl-ans)"
                  strokeWidth={active ? 2.4 : 1.75}
                  strokeOpacity={hasHover ? (active ? 0.95 : 0.22) : 0.72}
                />
                <circle cx="2" cy={y1} r="2.8" fill="var(--color-warning)" />
                <circle cx="50" cy={y2} r="2.8" fill="var(--color-destructive)" />
              </g>
            );
          })}
        </svg>

        {/* Column 3: Impacted Answers */}
        <div>
          <div className="h-5 mb-2 font-mono uppercase text-[11px] text-muted-foreground truncate">
            3. Impacted Answers
          </div>
          <div className="space-y-2">
            {ansList.map((a) => {
              const active =
                (hoverAnsId && hoverAnsId === a.id) || (hoverDocLabel && a.docTitles?.has(hoverDocLabel));
              return (
                <div
                  key={a.id}
                  onMouseEnter={() => setHoverAnsId(a.id)}
                  onMouseLeave={() => setHoverAnsId('')}
                  className={`h-[56px] flex flex-col justify-center bg-accent border rounded px-3 transition-colors ${
                    active ? 'border-destructive bg-destructive/15' : 'border-destructive/50'
                  }`}
                >
                  <div className="font-medium text-foreground truncate">{a.label}</div>
                  <div className="text-[11px] font-mono text-destructive">{formatLabel(a.risk)}</div>
                </div>
              );
            })}
          </div>
          {extraAns > 0 && (
            <div className="text-[11px] font-mono text-muted-foreground mt-2">+{extraAns} more answers</div>
          )}
        </div>
      </div>
    </ChartContainer>
  );
});
