import React, { useEffect, useState } from 'react';
import { Badge, Bullet } from './Primitives.jsx';

export function Card({ children, className = '', ...props }) {
  return (
    <div
      className={`text-card-foreground flex flex-col gap-1.5 rounded-lg p-1.5 bg-pop ring-1 ring-border ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

export function CardHeader({ children, className = '' }) {
  return (
    <div className={`min-h-8 flex items-center justify-between gap-2 px-2 py-1 ${className}`}>
      {children}
    </div>
  );
}

export function CardTitle({ children, className = '' }) {
  return (
    <div className={`min-w-0 flex-1 flex items-center gap-2 text-xs font-mono font-semibold uppercase tracking-wider text-foreground ${className}`}>
      {children}
    </div>
  );
}

export function CardContent({ children, className = '' }) {
  return (
    <div className={`rounded bg-card p-3.5 flex-1 relative ${className}`}>
      {children}
    </div>
  );
}

/** Signature card frame inspired by the tactical dashboard design: bullet + mono header + inner surface. */
export function DashboardCard({ title, addon, intent = 'default', children, className = '', contentClassName = '' }) {
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>
          <Bullet variant={intent} />
          <span>{title}</span>
        </CardTitle>
        {addon && <div className="shrink-0">{addon}</div>}
      </CardHeader>
      <CardContent className={contentClassName}>{children}</CardContent>
    </Card>
  );
}

function useCountUp(target, enabled) {
  const [display, setDisplay] = useState(enabled ? 0 : target);

  useEffect(() => {
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!enabled || reduced || !Number.isFinite(target)) {
      setDisplay(target);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const duration = 480;
    const step = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplay(Math.round(target * eased));
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, enabled]);

  return display;
}

export function StatCard({
  label,
  value,
  description,
  icon: Icon,
  tag,
  intent = 'neutral',
  direction,
  onClick,
  animate = true,
  children,
}) {
  const numericMatch =
    typeof value === 'number'
      ? { isNum: true, prefix: '', num: value, suffix: '' }
      : typeof value === 'string'
      ? (() => {
          const m = value.match(/^([^\d.-]*)(\d+)([^\d]*)$/);
          return m
            ? { isNum: true, prefix: m[1], num: Number(m[2]), suffix: m[3] }
            : { isNum: false, raw: value };
        })()
      : { isNum: false, raw: String(value ?? '0') };

  const counted = useCountUp(numericMatch.isNum ? numericMatch.num : 0, animate && numericMatch.isNum);
  const bulletTone =
    intent === 'positive'
      ? 'success'
      : intent === 'negative'
      ? 'destructive'
      : intent === 'warning'
      ? 'warning'
      : 'default';
  const dirColor =
    intent === 'positive'
      ? 'text-success'
      : intent === 'negative'
      ? 'text-destructive'
      : 'text-muted-foreground';

  const inner = (
    <Card className={onClick ? 'hover:ring-primary/60 transition-colors cursor-pointer h-full' : 'h-full'}>
      <CardHeader>
        <CardTitle>
          <Bullet variant={bulletTone} />
          <span className="truncate">{label}</span>
        </CardTitle>
        {Icon && <Icon className="size-4 text-muted-foreground shrink-0" />}
      </CardHeader>
      <CardContent className="bg-accent relative overflow-hidden flex flex-col justify-between gap-2 pt-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-baseline gap-2.5 flex-wrap">
              <span className="text-3xl sm:text-4xl font-display font-bold text-foreground leading-none">
                {numericMatch.isNum
                  ? `${numericMatch.prefix}${counted}${numericMatch.suffix}`
                  : numericMatch.raw}
              </span>
              {tag && (
                <Badge variant={intent === 'negative' ? 'destructive' : intent === 'positive' ? 'success' : 'secondary'}>
                  {tag}
                </Badge>
              )}
            </div>
            {description && (
              <p className="text-xs font-mono text-muted-foreground mt-2">{description}</p>
            )}
          </div>
          {children && <div className="shrink-0">{children}</div>}
        </div>
        {direction && (
          <div
            aria-hidden="true"
            className={`absolute top-1 right-1.5 h-full w-6 pointer-events-none overflow-hidden opacity-25 font-mono text-xs ${dirColor}`}
          >
            <div className={direction === 'up' ? 'animate-marquee-up' : 'animate-marquee-down'}>
              <div>{direction === 'up' ? '▲\n▲\n▲\n▲' : '▼\n▼\n▼\n▼'}</div>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );

  if (onClick) {
    return (
      <button type="button" onClick={onClick} className="text-left w-full h-full">
        {inner}
      </button>
    );
  }
  return inner;
}
