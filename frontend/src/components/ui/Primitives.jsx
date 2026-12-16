import React, { useState } from 'react';
import { AlertTriangleIcon, CheckIcon, ClockIcon } from './icons.jsx';

const BULLET_VARIANT = {
  default: 'bg-primary',
  primary: 'bg-primary',
  success: 'bg-success',
  warning: 'bg-warning',
  destructive: 'bg-destructive',
  critical: 'bg-critical',
  attested: 'bg-attested',
  neutral: 'bg-muted-foreground/60',
};

const BULLET_SIZE = {
  sm: 'size-2',
  default: 'size-2.5',
  lg: 'size-3',
};

export function Bullet({ variant = 'default', size = 'default', className = '' }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 rounded-[1.5px] ${BULLET_VARIANT[variant] || BULLET_VARIANT.default} ${BULLET_SIZE[size] || BULLET_SIZE.default} ${className}`}
    />
  );
}

const BADGE_VARIANT = {
  default: 'border-transparent bg-primary text-primary-foreground',
  secondary: 'border-border bg-secondary text-secondary-foreground',
  success: 'border-success/50 bg-success/15 text-success',
  warning: 'border-warning/50 bg-warning/15 text-warning',
  destructive: 'border-destructive/50 bg-destructive/15 text-destructive',
  critical: 'border-critical/70 bg-critical/25 text-red-100',
  attested: 'border-attested/60 bg-attested/15 text-attested',
  outline: 'border-primary/60 bg-primary/10 text-blue-300',
  neutral: 'border-border bg-accent text-muted-foreground',
};

export function Badge({ children, variant = 'default', className = '' }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-xs font-mono font-medium whitespace-nowrap ${
        BADGE_VARIANT[variant] || BADGE_VARIANT.default
      } ${className}`}
    >
      {children}
    </span>
  );
}

const UPPER_WORDS = new Set([
  'sla', 'dr', 'pii', 'hipaa', 'iso', 'soc', 'pci', 'dss', 'mfa', 'sso', 'rto', 'rpo', 'kb', 'ui', 'api', 'csv', 'pdf',
]);

export function formatLabel(raw, fallback = '—') {
  if (raw === null || raw === undefined || raw === '') return fallback;
  return String(raw)
    .replaceAll('_', ' ')
    .replaceAll('-', ' ')
    .trim()
    .split(/\s+/)
    .map((word) => {
      const lower = word.toLowerCase();
      if (UPPER_WORDS.has(lower)) return lower.toUpperCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

/** Semantic status map: always paired with shape/bullet + text label (never color alone). */
const STATUS_MAP = {
  APPROVED: { tone: 'success', glyph: 'check', label: 'Approved' },
  VERIFIED: { tone: 'success', glyph: 'check', label: 'Verified' },
  LOW: { tone: 'success', glyph: 'bullet', label: 'Low Risk' },
  PASSED: { tone: 'success', glyph: 'check', label: 'Audit Passed' },
  CURRENT: { tone: 'success', glyph: 'check', label: 'Current' },
  RESOLVED: { tone: 'success', glyph: 'check', label: 'Resolved' },
  ACTIVE: { tone: 'success', glyph: 'check', label: 'Active' },
  DONE: { tone: 'success', glyph: 'check', label: 'Completed' },

  NEEDS_REVIEW: { tone: 'warning', glyph: 'clock', label: 'Needs Review' },
  DRAFTED: { tone: 'warning', glyph: 'clock', label: 'Draft Ready' },
  MEDIUM: { tone: 'warning', glyph: 'bullet', label: 'Medium Risk' },
  PARTIALLY_SUPPORTED: { tone: 'warning', glyph: 'bullet', label: 'Partial Evidence' },
  PASSED_WITH_CAVEATS: { tone: 'warning', glyph: 'bullet', label: 'Passed w/ Caveats' },
  IN_PROGRESS: { tone: 'warning', glyph: 'clock', label: 'In Progress' },
  OPEN: { tone: 'warning', glyph: 'bullet', label: 'Open' },
  PROCESSING: { tone: 'warning', glyph: 'clock', label: 'Processing' },
  QUEUED: { tone: 'warning', glyph: 'clock', label: 'Queued' },
  RUNNING: { tone: 'warning', glyph: 'clock', label: 'Running' },

  HUMAN_ATTESTED: { tone: 'attested', glyph: 'bullet', label: 'Human Attested' },

  CRITICAL: { tone: 'critical', glyph: 'alert', label: 'Critical' },

  HIGH: { tone: 'destructive', glyph: 'alert', label: 'High Risk' },
  FAILED: { tone: 'destructive', glyph: 'alert', label: 'Failed' },
  CONTRADICTED: { tone: 'destructive', glyph: 'alert', label: 'Contradicted' },
  EXPIRED: { tone: 'destructive', glyph: 'alert', label: 'Expired' },
  SCOPE_MISMATCH: { tone: 'destructive', glyph: 'alert', label: 'Scope Mismatch' },
  UNSUPPORTED: { tone: 'destructive', glyph: 'alert', label: 'Unsupported' },
  INSUFFICIENT_EVIDENCE: { tone: 'destructive', glyph: 'alert', label: 'Insufficient Evidence' },
  REJECTED: { tone: 'destructive', glyph: 'alert', label: 'Rejected' },
  STALE_SOURCE_CHANGED: { tone: 'destructive', glyph: 'alert', label: 'Stale: Source Changed' },
  STALE_SOURCE_EXPIRED: { tone: 'destructive', glyph: 'alert', label: 'Stale: Source Expired' },
  REVALIDATION_REQUIRED: { tone: 'destructive', glyph: 'alert', label: 'Revalidation Required' },

  VERIFYING: { tone: 'outline', glyph: 'clock', label: 'Verifying...' },
  OBSERVED: { tone: 'outline', glyph: 'bullet', label: 'Observed Change' },
  SIMULATED: { tone: 'outline', glyph: 'bullet', label: 'Simulated Only' },
  ADMIN: { tone: 'outline', glyph: 'bullet', label: 'Admin' },
  REVIEWER: { tone: 'outline', glyph: 'bullet', label: 'Reviewer' },

  PENDING: { tone: 'neutral', glyph: 'bullet', label: 'Pending' },
  CANCELLED: { tone: 'neutral', glyph: 'bullet', label: 'Cancelled' },
  SUPERSEDED: { tone: 'neutral', glyph: 'bullet', label: 'Superseded' },
  INACTIVE: { tone: 'neutral', glyph: 'bullet', label: 'Inactive' },
};

export function StatusChip({ status, label }) {
  const key = String(status || 'PENDING').toUpperCase();
  const cfg = STATUS_MAP[key] || { tone: 'neutral', glyph: 'bullet', label: status || 'Unknown' };
  const tone = cfg.tone;
  return (
    <Badge variant={tone}>
      {cfg.glyph === 'check' ? (
        <CheckIcon className="size-3 shrink-0" strokeWidth={2.2} />
      ) : cfg.glyph === 'alert' ? (
        <AlertTriangleIcon className="size-3 shrink-0" strokeWidth={2.2} />
      ) : cfg.glyph === 'clock' ? (
        <ClockIcon className="size-3 shrink-0" strokeWidth={2.1} />
      ) : (
        <Bullet size="sm" variant={tone === 'outline' ? 'primary' : tone} />
      )}
      <span>{label || cfg.label}</span>
    </Badge>
  );
}

const BUTTON_VARIANTS = {
  primary: 'bg-primary hover:bg-primary/90 text-primary-foreground border-transparent shadow-sm',
  secondary: 'bg-secondary hover:bg-secondary/80 text-foreground border-border',
  success: 'bg-emerald-600 hover:bg-emerald-500 text-white border-transparent',
  warning: 'bg-amber-600 hover:bg-amber-500 text-white border-transparent',
  danger: 'bg-destructive hover:bg-destructive/90 text-white border-transparent',
  ghost: 'bg-transparent hover:bg-accent text-muted-foreground hover:text-foreground border-transparent',
};

export function Button({
  children,
  variant = 'primary',
  loading = false,
  disabled = false,
  size = 'md',
  className = '',
  type = 'button',
  ...props
}) {
  const sizeCls =
    size === 'sm'
      ? 'px-3 py-1.5 text-xs min-h-[44px] sm:min-h-[34px]'
      : 'px-4 py-2 text-sm min-h-[44px] sm:min-h-[38px]';
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center gap-2 rounded-md border font-mono font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${sizeCls} ${
        BUTTON_VARIANTS[variant] || BUTTON_VARIANTS.primary
      } ${className}`}
      {...props}
    >
      {loading && (
        <span
          aria-hidden="true"
          className="h-3.5 w-3.5 rounded-full border-2 border-current border-t-transparent animate-spin"
        />
      )}
      {children}
    </button>
  );
}

export function Kbd({ children, className = '' }) {
  return (
    <kbd
      className={`inline-flex items-center justify-center min-w-[22px] px-1.5 py-0.5 rounded border border-border bg-secondary text-[11px] font-mono text-foreground ${className}`}
    >
      {children}
    </kbd>
  );
}

export function Tooltip({ text, children }) {
  const [open, setOpen] = useState(false);
  if (!text) return children;
  return (
    <span
      className="relative inline-flex"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      {children}
      {open && (
        <span
          role="tooltip"
          className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 z-40 whitespace-nowrap rounded border border-border bg-popover px-2.5 py-1 text-[11px] font-mono text-foreground shadow-lg"
        >
          {text}
        </span>
      )}
    </span>
  );
}

export function Tabs({ tabs, activeTab, onChange, className = '' }) {
  return (
    <div
      role="tablist"
      className={`inline-flex flex-wrap items-center gap-1 rounded-lg bg-foreground/5 p-1 border border-border ${className}`}
    >
      {tabs.map((t) => {
        const active = activeTab === t.id;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(t.id)}
            className={`min-h-[44px] sm:min-h-[34px] px-3 py-1.5 rounded-md text-xs font-mono font-medium transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
              active
                ? 'bg-primary text-primary-foreground font-semibold'
                : 'text-muted-foreground hover:text-foreground hover:bg-accent'
            }`}
          >
            <span>{t.label}</span>
            {typeof t.count === 'number' && (
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] ${
                  active ? 'bg-black/25 text-white' : 'bg-secondary text-muted-foreground'
                }`}
              >
                {t.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function ProgressBar({ value = 0, total = 1, label, rightLabel, tone = 'primary' }) {
  const safeTotal = Math.max(1, total);
  const pct = Math.min(100, Math.max(0, Math.round((value / safeTotal) * 100)));
  const barCls =
    tone === 'success'
      ? 'bg-success'
      : tone === 'warning'
      ? 'bg-warning'
      : tone === 'destructive'
      ? 'bg-destructive'
      : 'bg-primary';
  return (
    <div className="space-y-1.5">
      {(label || rightLabel) && (
        <div className="flex items-center justify-between gap-2 text-xs font-mono">
          <span className="text-foreground/85 truncate">{label}</span>
          <span className="text-muted-foreground shrink-0">{rightLabel ?? `${pct}%`}</span>
        </div>
      )}
      <div
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-2 w-full rounded-full bg-secondary overflow-hidden border border-border"
      >
        <div className={`h-full ${barCls} transition-all duration-300`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function Skeleton({ rows = 4, variant = 'list' }) {
  if (variant === 'grid') {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4" aria-busy="true" aria-label="Loading">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="rounded-lg p-1.5 bg-pop border border-border animate-pulse">
            <div className="h-7 px-2 flex items-center gap-2">
              <div className="size-2.5 rounded-[1.5px] bg-secondary" />
              <div className="h-3 w-28 rounded bg-secondary" />
            </div>
            <div className="h-24 rounded bg-card" />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="space-y-2.5" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="rounded-lg p-1.5 bg-pop border border-border animate-pulse">
          <div className="h-12 rounded bg-card" />
        </div>
      ))}
    </div>
  );
}

export function EmptyState({ title, description, action, icon: Icon }) {
  return (
    <div className="rounded-lg p-1.5 bg-pop border border-border">
      <div className="rounded bg-card p-8 text-center space-y-2">
        {Icon && (
          <div className="mx-auto size-9 rounded-md bg-accent border border-border flex items-center justify-center text-muted-foreground">
            <Icon className="size-4" />
          </div>
        )}
        <div className="text-sm font-mono font-semibold text-foreground">{title}</div>
        {description && <p className="text-xs text-muted-foreground max-w-md mx-auto">{description}</p>}
        {action && <div className="pt-2">{action}</div>}
      </div>
    </div>
  );
}

export function ErrorPanel({ message, onRetry }) {
  return (
    <div
      role="alert"
      className="rounded-lg p-1.5 bg-destructive/10 border border-destructive/60"
    >
      <div className="rounded bg-card px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm text-destructive">
          <AlertTriangleIcon className="size-4 shrink-0" />
          <span>{message || 'Failed to load data.'}</span>
        </div>
        {onRetry && (
          <Button size="sm" variant="secondary" onClick={onRetry}>
            Retry
          </Button>
        )}
      </div>
    </div>
  );
}
