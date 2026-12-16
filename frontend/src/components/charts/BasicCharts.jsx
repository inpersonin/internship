import React, { useMemo, useState } from 'react';
import { ChartContainer, resolveToneColor } from './common.jsx';

export const Sparkline = React.memo(function Sparkline({
  data = [],
  height = 48,
  tone = 'primary',
  ariaLabel = 'Trend sparkline',
}) {
  const [hoverIdx, setHoverIdx] = useState(null);
  const color = resolveToneColor(tone);
  const pts = useMemo(() => {
    if (!data.length) return [];
    const vals = data.map((d) => Number(typeof d === 'number' ? d : d.value ?? 0));
    const max = Math.max(1, ...vals);
    const min = Math.min(0, ...vals);
    const span = Math.max(1, max - min);
    const w = 180;
    const h = height - 8;
    return vals.map((v, i) => {
      const x = data.length === 1 ? w / 2 : (i / (data.length - 1)) * w;
      const y = 4 + h - ((v - min) / span) * h;
      const lbl = typeof data[i] === 'object' ? data[i].label || `#${i + 1}` : `#${i + 1}`;
      return { x, y, v, label: lbl };
    });
  }, [data, height]);

  if (!pts.length) {
    return <span className="text-xs font-mono text-muted-foreground">No trend data</span>;
  }

  const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaD = `${lineD} L${pts[pts.length - 1].x.toFixed(1)},${height} L${pts[0].x.toFixed(1)},${height} Z`;
  const active = hoverIdx !== null ? pts[hoverIdx] : null;

  return (
    <div className="relative">
      <svg
        role="img"
        aria-label={ariaLabel}
        viewBox={`0 0 180 ${height}`}
        className="w-full overflow-visible"
        style={{ height }}
      >
        <path d={areaD} fill={color} fillOpacity="0.14" />
        <path d={lineD} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        {pts.map((p, i) => (
          <circle
            key={i}
            cx={p.x}
            cy={p.y}
            r={hoverIdx === i ? 4 : 2.2}
            fill={color}
            tabIndex={0}
            aria-label={`${p.label}: ${p.v}`}
            onMouseEnter={() => setHoverIdx(i)}
            onMouseLeave={() => setHoverIdx(null)}
            onFocus={() => setHoverIdx(i)}
            onBlur={() => setHoverIdx(null)}
            className="cursor-pointer outline-none"
          />
        ))}
      </svg>
      {active && (
        <div className="mt-1 text-[11px] font-mono text-muted-foreground">
          {active.label}: <span className="text-foreground font-semibold">{active.v}</span>
        </div>
      )}
    </div>
  );
});

export const RingProgress = React.memo(function RingProgress({
  value = 0,
  total = 1,
  size = 84,
  strokeWidth = 8,
  tone = 'primary',
  centerLabel,
  centerSub,
  segments = null,
  ariaLabel = 'Progress ring',
  showLegend = false,
  loading = false,
}) {
  const [hoverIdx, setHoverIdx] = useState(null);
  const r = (size - strokeWidth) / 2;
  const c = 2 * Math.PI * r;

  const computedSegments = useMemo(() => {
    if (Array.isArray(segments) && segments.length > 0) {
      const sum = segments.reduce((acc, s) => acc + Math.max(0, Number(s.value || 0)), 0);
      if (sum <= 0) return [];
      let offset = 0;
      return segments
        .filter((s) => Number(s.value || 0) > 0)
        .map((s) => {
          const val = Number(s.value || 0);
          const frac = val / sum;
          const dash = frac * c;
          const seg = { ...s, val, dash, offset, pct: Math.round(frac * 100), color: resolveToneColor(s.tone || s.color) };
          offset += dash;
          return seg;
        });
    }
    const safeTotal = Math.max(1, Number(total || 1));
    const frac = Math.min(1, Math.max(0, Number(value || 0) / safeTotal));
    return [
      {
        label: centerLabel || 'Progress',
        val: Number(value || 0),
        dash: frac * c,
        offset: 0,
        pct: Math.round(frac * 100),
        color: resolveToneColor(tone),
      },
    ];
  }, [segments, total, value, c, tone, centerLabel]);

  if (loading) return <ChartContainer loading />;

  const isMulti = Array.isArray(segments);
  const activeSeg = hoverIdx !== null ? computedSegments[hoverIdx] : null;
  const centerMain = activeSeg
    ? `${activeSeg.val}`
    : centerLabel ?? `${Math.round((Math.min(value, total) / Math.max(1, total)) * 100)}%`;

  return (
    <div className="flex flex-wrap items-center gap-4">
      <div className="relative shrink-0 inline-flex items-center justify-center" style={{ width: size, height: size }}>
        <svg role="img" aria-label={ariaLabel} width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.12"
            strokeWidth={strokeWidth}
          />
          {computedSegments.map((seg, idx) => (
            <circle
              key={seg.label || idx}
              cx={size / 2}
              cy={size / 2}
              r={r}
              fill="none"
              stroke={seg.color}
              strokeWidth={hoverIdx === idx ? strokeWidth + 2 : strokeWidth}
              strokeDasharray={`${seg.dash} ${c}`}
              strokeDashoffset={-seg.offset}
              strokeLinecap={isMulti ? 'butt' : 'round'}
              tabIndex={0}
              aria-label={`${seg.label}: ${seg.val} (${seg.pct}%)`}
              onMouseEnter={() => setHoverIdx(idx)}
              onMouseLeave={() => setHoverIdx(null)}
              onFocus={() => setHoverIdx(idx)}
              onBlur={() => setHoverIdx(null)}
              className="transition-all duration-300 cursor-pointer outline-none"
            />
          ))}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center px-1">
          <span className="text-sm font-display font-bold text-foreground leading-none">{centerMain}</span>
          {(activeSeg?.label || centerSub) && (
            <span className="text-[10px] font-mono text-muted-foreground mt-0.5 truncate max-w-[90%]">
              {activeSeg ? activeSeg.label : centerSub}
            </span>
          )}
        </div>
      </div>

      {showLegend && Array.isArray(segments) && (
        <div className="flex-1 min-w-[140px] space-y-1.5">
          {segments.map((s, idx) => {
            const color = resolveToneColor(s.tone || s.color);
            return (
              <div key={s.label || idx} className="flex items-center justify-between gap-2 text-xs font-mono">
                <span className="inline-flex items-center gap-2 text-foreground/85 truncate">
                  <span className="size-2.5 rounded-[1.5px] shrink-0" style={{ backgroundColor: color }} />
                  <span className="truncate">{s.label}</span>
                </span>
                <span className="text-foreground font-semibold shrink-0">{s.value}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

export const SegmentedBar = React.memo(function SegmentedBar({
  segments = [],
  ariaLabel = 'Segmented breakdown',
  loading = false,
  emptyTitle = 'No distribution data yet',
  showTableToggle = false,
}) {
  const [hoverIdx, setHoverIdx] = useState(null);
  const total = segments.reduce((acc, s) => acc + Math.max(0, Number(s.value || 0)), 0);

  return (
    <ChartContainer
      loading={loading}
      isEmpty={total === 0}
      emptyTitle={emptyTitle}
      tableHeaders={showTableToggle ? ['Stage', 'Count', 'Share'] : []}
      tableRows={
        showTableToggle
          ? segments.map((s) => [s.label, s.value, total ? `${Math.round((s.value / total) * 100)}%` : '0%'])
          : []
      }
    >
      <div className="space-y-2.5">
        <div
          role="img"
          aria-label={ariaLabel}
          className="h-3.5 w-full rounded bg-secondary overflow-hidden flex border border-border"
        >
          {segments.map((s, idx) => {
            const val = Math.max(0, Number(s.value || 0));
            if (!val) return null;
            const pct = (val / total) * 100;
            const color = resolveToneColor(s.tone || s.color);
            return (
              <div
                key={s.label || idx}
                tabIndex={0}
                aria-label={`${s.label}: ${val} (${Math.round(pct)}%)`}
                onMouseEnter={() => setHoverIdx(idx)}
                onMouseLeave={() => setHoverIdx(null)}
                onFocus={() => setHoverIdx(idx)}
                onBlur={() => setHoverIdx(null)}
                style={{ width: `${pct}%`, backgroundColor: color }}
                className="h-full transition-opacity cursor-pointer outline-none hover:opacity-85"
              />
            );
          })}
        </div>

        <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs font-mono">
          {segments.map((s, idx) => {
            const color = resolveToneColor(s.tone || s.color);
            const active = hoverIdx === idx;
            return (
              <div
                key={s.label || idx}
                className={`inline-flex items-center gap-1.5 transition-opacity ${
                  hoverIdx !== null && !active ? 'opacity-50' : 'opacity-100'
                }`}
              >
                <span className="size-2 rounded-[1.5px] shrink-0" style={{ backgroundColor: color }} />
                <span className="text-muted-foreground">{s.label}:</span>
                <span className="text-foreground font-semibold">{s.value}</span>
              </div>
            );
          })}
        </div>
      </div>
    </ChartContainer>
  );
});

export const GaugeBar = React.memo(function GaugeBar({
  label,
  value = 0,
  max = 100,
  tone = 'primary',
  rightLabel,
  subtext,
}) {
  const pct = Math.min(100, Math.max(0, Math.round((value / Math.max(1, max)) * 100)));
  const color = resolveToneColor(tone);
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-xs font-mono">
        <span className="text-foreground/90 truncate">{label}</span>
        <span className="text-muted-foreground shrink-0">{rightLabel ?? `${pct}%`}</span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuenow={value}
        aria-valuemin={0}
        aria-valuemax={max}
        className="h-2 w-full rounded bg-secondary overflow-hidden border border-border"
      >
        <div className="h-full transition-all duration-300" style={{ width: `${pct}%`, backgroundColor: color }} />
      </div>
      {subtext && <div className="text-[11px] text-muted-foreground">{subtext}</div>}
    </div>
  );
});
