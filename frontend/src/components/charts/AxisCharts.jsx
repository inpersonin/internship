import React, { useMemo, useState } from 'react';
import { Tabs } from '../ui/Primitives.jsx';
import { ChartContainer, resolveToneColor } from './common.jsx';

export const AreaChart = React.memo(function AreaChart({
  data = [],
  series = [],
  periods = null,
  activePeriod,
  onPeriodChange,
  height = 200,
  ariaLabel = 'Activity area chart',
  loading = false,
  emptyTitle = 'No time-series activity yet',
  emptyDescription = 'Approvals and verification events appear here once reviewers start signing off answers.',
}) {
  const [hoverIdx, setHoverIdx] = useState(null);
  const w = 620;
  const pad = { top: 14, right: 16, bottom: 28, left: 34 };
  const plotW = w - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const { maxVal, paths } = useMemo(() => {
    if (!data.length || !series.length) return { maxVal: 1, paths: [] };
    let mx = 1;
    data.forEach((pt) => {
      series.forEach((s) => {
        mx = Math.max(mx, Number(pt[s.key] || 0));
      });
    });
    const out = series.map((s) => {
      const pts = data.map((pt, idx) => {
        const x = data.length === 1 ? pad.left + plotW / 2 : pad.left + (idx / (data.length - 1)) * plotW;
        const val = Number(pt[s.key] || 0);
        const y = pad.top + plotH - (val / mx) * plotH;
        return { x, y, val, label: pt.label };
      });
      const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      const area = `${line} L${pts[pts.length - 1].x.toFixed(1)},${(pad.top + plotH).toFixed(1)} L${pts[0].x.toFixed(1)},${(pad.top + plotH).toFixed(1)} Z`;
      return { ...s, color: resolveToneColor(s.tone || s.color), pts, line, area };
    });
    return { maxVal: mx, paths: out };
  }, [data, series, plotW, plotH]);

  const activePoint = hoverIdx !== null && data[hoverIdx] ? data[hoverIdx] : null;
  const tableHeaders = ['Period', ...series.map((s) => s.label)];
  const tableRows = data.map((d) => [d.label, ...series.map((s) => d[s.key] ?? 0)]);

  return (
    <div className="space-y-3">
      {periods && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Tabs tabs={periods} activeTab={activePeriod} onChange={onPeriodChange} />
          <div className="flex flex-wrap items-center gap-3 text-xs font-mono">
            {series.map((s) => (
              <span key={s.key} className="inline-flex items-center gap-1.5 text-muted-foreground">
                <span className="size-2 rounded-[1.5px]" style={{ backgroundColor: resolveToneColor(s.tone || s.color) }} />
                <span>{s.label}</span>
              </span>
            ))}
          </div>
        </div>
      )}

      <ChartContainer
        loading={loading}
        isEmpty={!data.length || !series.length}
        emptyTitle={emptyTitle}
        emptyDescription={emptyDescription}
        tableHeaders={tableHeaders}
        tableRows={tableRows}
      >
        <div className="relative bg-accent rounded p-3">
          <svg role="img" aria-label={ariaLabel} viewBox={`0 0 ${w} ${height}`} className="w-full h-auto">
            <defs>
              {paths.map((p) => (
                <linearGradient key={p.key} id={`pg-area-${p.key}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={p.color} stopOpacity="0.45" />
                  <stop offset="95%" stopColor={p.color} stopOpacity="0.02" />
                </linearGradient>
              ))}
            </defs>

            {[0, 0.5, 1].map((t) => {
              const y = pad.top + plotH * (1 - t);
              const val = Math.round(maxVal * t);
              return (
                <g key={t}>
                  <line
                    x1={pad.left}
                    y1={y}
                    x2={w - pad.right}
                    y2={y}
                    stroke="currentColor"
                    strokeOpacity="0.12"
                    strokeDasharray="4 4"
                  />
                  {val > 0 && (
                    <text x={pad.left - 6} y={y + 3} textAnchor="end" className="fill-muted-foreground text-[10px] font-mono">
                      {val}
                    </text>
                  )}
                </g>
              );
            })}

            {paths.map((p) => (
              <g key={p.key}>
                <path d={p.area} fill={`url(#pg-area-${p.key})`} />
                <path d={p.line} fill="none" stroke={p.color} strokeWidth="2.2" strokeLinejoin="round" />
              </g>
            ))}

            {data.map((pt, idx) => {
              const x = data.length === 1 ? pad.left + plotW / 2 : pad.left + (idx / (data.length - 1)) * plotW;
              const step = Math.max(1, Math.ceil(data.length / 7));
              return (
                <g key={pt.label || idx}>
                  {idx % step === 0 && (
                    <text x={x} y={height - 6} textAnchor="middle" className="fill-muted-foreground text-[10px] font-mono">
                      {pt.label}
                    </text>
                  )}
                  <rect
                    x={x - Math.max(10, plotW / Math.max(2, data.length * 2))}
                    y={pad.top}
                    width={Math.max(20, plotW / Math.max(1, data.length))}
                    height={plotH}
                    fill="transparent"
                    tabIndex={0}
                    aria-label={`${pt.label}: ${series.map((s) => `${s.label} ${pt[s.key] ?? 0}`).join(', ')}`}
                    onMouseEnter={() => setHoverIdx(idx)}
                    onMouseLeave={() => setHoverIdx(null)}
                    onFocus={() => setHoverIdx(idx)}
                    onBlur={() => setHoverIdx(null)}
                    className="cursor-pointer outline-none"
                  />
                  {paths.map((p) => {
                    const isHover = hoverIdx === idx;
                    if (!isHover && data.length > 16) return null;
                    return (
                      <circle
                        key={p.key}
                        cx={x}
                        cy={p.pts[idx].y}
                        r={isHover ? 4.5 : 3}
                        fill={p.color}
                        stroke="var(--color-background)"
                        strokeWidth="1.5"
                        className="pointer-events-none"
                      />
                    );
                  })}
                </g>
              );
            })}
          </svg>

          {activePoint && (
            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs font-mono border-t border-border pt-2">
              <span className="text-foreground font-semibold">{activePoint.label}</span>
              {series.map((s) => (
                <span key={s.key} className="inline-flex items-center gap-1.5">
                  <span className="size-2 rounded-[1.5px]" style={{ backgroundColor: resolveToneColor(s.tone || s.color) }} />
                  <span className="text-muted-foreground">{s.label}:</span>
                  <span className="text-foreground font-semibold">{activePoint[s.key] ?? 0}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </ChartContainer>
    </div>
  );
});

/**
 * Flexible horizontal or vertical BarChart supporting single series and grouped comparison bars
 * (e.g., Baseline RAG vs ProofGuard evaluation metrics).
 */
export const BarChart = React.memo(function BarChart({
  data = [],
  series = [{ key: 'value', label: 'Count', tone: 'primary' }],
  orientation = 'horizontal',
  ariaLabel = 'Bar chart',
  loading = false,
  emptyTitle = 'No data available',
  emptyDescription = 'Data will populate as records are created.',
  maxValue = null,
  unit = '',
}) {
  const [hoverKey, setHoverKey] = useState('');
  const max = useMemo(() => {
    if (maxValue !== null) return Math.max(1, maxValue);
    let m = 1;
    data.forEach((d) => {
      series.forEach((s) => {
        m = Math.max(m, Number(d[s.key] || 0));
      });
    });
    return m;
  }, [data, series, maxValue]);

  const tableHeaders = ['Category', ...series.map((s) => s.label)];
  const tableRows = data.map((d) => [d.label, ...series.map((s) => `${d[s.key] ?? 0}${unit}`)]);

  return (
    <ChartContainer
      loading={loading}
      isEmpty={!data.length}
      emptyTitle={emptyTitle}
      emptyDescription={emptyDescription}
      tableHeaders={tableHeaders}
      tableRows={tableRows}
    >
      {series.length > 1 && (
        <div className="flex flex-wrap gap-3 text-xs font-mono mb-2">
          {series.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1.5 text-muted-foreground">
              <span className="size-2 rounded-[1.5px]" style={{ backgroundColor: resolveToneColor(s.tone || s.color) }} />
              <span>{s.label}</span>
            </span>
          ))}
        </div>
      )}

      {orientation === 'vertical' ? (
        <div role="img" aria-label={ariaLabel} className="bg-accent rounded p-3">
          <div className="grid gap-3 items-end h-40 pt-4" style={{ gridTemplateColumns: `repeat(${data.length}, minmax(0, 1fr))` }}>
            {data.map((d, i) => (
              <div key={d.label || i} className="flex flex-col items-center h-full justify-end gap-1.5 min-w-0">
                <div className="w-full flex-1 flex items-end justify-center gap-1">
                  {series.map((s) => {
                    const val = Number(d[s.key] || 0);
                    const pct = Math.max(val > 0 ? 6 : 0, Math.round((val / max) * 100));
                    const color = resolveToneColor(d.tone || s.tone || s.color);
                    const hk = `${i}-${s.key}`;
                    return (
                      <button
                        key={s.key}
                        type="button"
                        onMouseEnter={() => setHoverKey(hk)}
                        onMouseLeave={() => setHoverKey('')}
                        onFocus={() => setHoverKey(hk)}
                        onBlur={() => setHoverKey('')}
                        title={`${d.label} (${s.label}): ${val}${unit}`}
                        aria-label={`${d.label} ${s.label}: ${val}${unit}`}
                        className="flex-1 max-w-[26px] rounded-t transition-opacity hover:opacity-85 relative cursor-pointer"
                        style={{ height: `${pct}%`, backgroundColor: color }}
                      >
                        {hoverKey === hk && (
                          <span className="absolute -top-5 left-1/2 -translate-x-1/2 text-[10px] font-mono text-foreground whitespace-nowrap bg-popover border border-border px-1 rounded">
                            {val}{unit}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
                <span className="text-[11px] font-mono text-muted-foreground truncate w-full text-center" title={d.label}>
                  {d.label}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div role="img" aria-label={ariaLabel} className="space-y-3">
          {data.map((d, i) => (
            <div key={d.label || i} className="space-y-1.5 min-w-0">
              {series.length > 1 ? (
                <div className="text-xs font-mono text-foreground/95 font-medium break-words">
                  {d.label}
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 text-xs font-mono min-w-0">
                  <span className="text-foreground/90 truncate min-w-0">{d.label}</span>
                  <span className="text-muted-foreground shrink-0 tabular-nums">
                    {`${d[series[0].key] ?? 0}${unit}`}
                  </span>
                </div>
              )}
              <div className="space-y-1.5">
                {series.map((s) => {
                  const val = Number(d[s.key] || 0);
                  const pct = Math.min(100, Math.max(val > 0 ? 4 : 0, Math.round((val / max) * 100)));
                  const color = resolveToneColor(d.tone || s.tone || s.color);
                  return (
                    <div key={s.key} className="flex items-center gap-2 min-w-0">
                      {series.length > 1 && (
                        <span
                          className="size-2 rounded-[1.5px] shrink-0"
                          style={{ backgroundColor: color }}
                          aria-hidden="true"
                        />
                      )}
                      <div className="h-2.5 flex-1 min-w-0 rounded bg-secondary overflow-hidden border border-border">
                        <div
                          className="h-full transition-all duration-300"
                          style={{ width: `${pct}%`, backgroundColor: color }}
                          aria-label={`${d.label} ${s.label}: ${val}${unit}`}
                        />
                      </div>
                      {series.length > 1 && (
                        <span className="text-[11px] font-mono text-foreground/90 shrink-0 w-10 text-right tabular-nums">
                          {val}{unit}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </ChartContainer>
  );
});
