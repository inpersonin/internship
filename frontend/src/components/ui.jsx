import React, { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../api/client.js';

const VARIANT_CLASSES = {
  primary: 'bg-blue-600 hover:bg-blue-500 text-white border-transparent',
  secondary: 'bg-slate-800 hover:bg-slate-700 text-slate-100 border-slate-700',
  success: 'bg-emerald-600 hover:bg-emerald-500 text-white border-transparent',
  warning: 'bg-amber-600 hover:bg-amber-500 text-white border-transparent',
  danger: 'bg-red-700 hover:bg-red-600 text-white border-transparent',
  ghost: 'bg-transparent hover:bg-slate-800 text-slate-300 border-transparent',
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
      className={`inline-flex items-center justify-center gap-2 rounded-lg border font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${sizeCls} ${
        VARIANT_CLASSES[variant] || VARIANT_CLASSES.primary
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

const STATUS_MAP = {
  // Green: verified / approved / low risk / done
  APPROVED: { cls: 'bg-emerald-950/90 text-emerald-300 border-emerald-700/70', label: 'Approved' },
  VERIFIED: { cls: 'bg-emerald-950/90 text-emerald-300 border-emerald-700/70', label: 'Verified' },
  LOW: { cls: 'bg-emerald-950/90 text-emerald-300 border-emerald-700/70', label: 'Low Risk' },
  PASSED: { cls: 'bg-emerald-950/90 text-emerald-300 border-emerald-700/70', label: 'Audit Passed' },
  CURRENT: { cls: 'bg-emerald-950/90 text-emerald-300 border-emerald-700/70', label: 'Current' },
  RESOLVED: { cls: 'bg-emerald-950/90 text-emerald-300 border-emerald-700/70', label: 'Resolved' },
  ACTIVE: { cls: 'bg-emerald-950/90 text-emerald-300 border-emerald-700/70', label: 'Active' },
  DONE: { cls: 'bg-emerald-950/90 text-emerald-300 border-emerald-700/70', label: 'Completed' },

  // Amber: needs review / drafted / medium / running
  NEEDS_REVIEW: { cls: 'bg-amber-950/90 text-amber-300 border-amber-700/70', label: 'Needs Review' },
  DRAFTED: { cls: 'bg-amber-950/90 text-amber-200 border-amber-700/70', label: 'Draft Ready' },
  MEDIUM: { cls: 'bg-amber-950/90 text-amber-300 border-amber-700/70', label: 'Medium Risk' },
  PARTIALLY_SUPPORTED: { cls: 'bg-amber-950/90 text-amber-300 border-amber-700/70', label: 'Partial Evidence' },
  HUMAN_ATTESTED: { cls: 'bg-amber-950/90 text-amber-200 border-amber-600/80', label: 'Human Attested' },
  PASSED_WITH_CAVEATS: { cls: 'bg-amber-950/90 text-amber-300 border-amber-700/70', label: 'Passed w/ Caveats' },
  IN_PROGRESS: { cls: 'bg-amber-950/90 text-amber-300 border-amber-700/70', label: 'In Progress' },
  OPEN: { cls: 'bg-amber-950/90 text-amber-300 border-amber-700/70', label: 'Open' },
  PROCESSING: { cls: 'bg-amber-950/90 text-amber-300 border-amber-700/70', label: 'Processing' },
  VERIFYING: { cls: 'bg-blue-950/90 text-blue-200 border-blue-600/80', label: 'Verifying...' },
  QUEUED: { cls: 'bg-amber-950/90 text-amber-300 border-amber-700/70', label: 'Queued' },
  RUNNING: { cls: 'bg-amber-950/90 text-amber-300 border-amber-700/70', label: 'Running' },

  // Red: blocked / high or critical risk / failed / stale
  CRITICAL: { cls: 'bg-red-950/90 text-red-200 border-red-600/80', label: 'Critical' },
  HIGH: { cls: 'bg-red-950/90 text-red-300 border-red-700/70', label: 'High Risk' },
  FAILED: { cls: 'bg-red-950/90 text-red-300 border-red-700/70', label: 'Failed' },
  CONTRADICTED: { cls: 'bg-red-950/90 text-red-300 border-red-700/70', label: 'Contradicted' },
  EXPIRED: { cls: 'bg-red-950/90 text-red-300 border-red-700/70', label: 'Expired' },
  UNSUPPORTED: { cls: 'bg-red-950/90 text-red-300 border-red-700/70', label: 'Unsupported' },
  INSUFFICIENT_EVIDENCE: { cls: 'bg-red-950/90 text-red-300 border-red-700/70', label: 'Insufficient Evidence' },
  REJECTED: { cls: 'bg-red-950/90 text-red-300 border-red-700/70', label: 'Rejected' },
  STALE_SOURCE_CHANGED: { cls: 'bg-red-950/90 text-red-300 border-red-700/70', label: 'Stale: Source Changed' },
  STALE_SOURCE_EXPIRED: { cls: 'bg-red-950/90 text-red-300 border-red-700/70', label: 'Stale: Source Expired' },
  REVALIDATION_REQUIRED: { cls: 'bg-red-950/90 text-red-300 border-red-700/70', label: 'Revalidation Required' },

  // Blue: info / observed / simulated
  OBSERVED: { cls: 'bg-blue-950/90 text-blue-300 border-blue-700/70', label: 'Observed Change' },
  SIMULATED: { cls: 'bg-blue-950/90 text-blue-300 border-blue-700/70', label: 'Simulated Only' },
  ADMIN: { cls: 'bg-blue-950/90 text-blue-300 border-blue-700/70', label: 'Admin' },
  REVIEWER: { cls: 'bg-blue-950/90 text-blue-300 border-blue-700/70', label: 'Reviewer' },

  // Gray: neutral
  PENDING: { cls: 'bg-slate-800 text-slate-300 border-slate-700', label: 'Pending' },
  CANCELLED: { cls: 'bg-slate-800 text-slate-300 border-slate-700', label: 'Cancelled' },
  SUPERSEDED: { cls: 'bg-slate-800 text-slate-400 border-slate-700', label: 'Superseded' },
  INACTIVE: { cls: 'bg-slate-800 text-slate-400 border-slate-700', label: 'Inactive' },
};

const UPPER_WORDS = new Set(['sla', 'dr', 'pii', 'hipaa', 'iso', 'soc', 'pci', 'dss', 'mfa', 'sso', 'rto', 'rpo', 'kb', 'ui', 'api', 'csv', 'pdf']);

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

export function StatusChip({ status, label }) {
  const key = String(status || 'PENDING').toUpperCase();
  const cfg = STATUS_MAP[key] || {
    cls: 'bg-slate-800 text-slate-300 border-slate-700',
    label: status || 'Unknown',
  };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-md border text-xs font-medium whitespace-nowrap ${cfg.cls}`}>
      {label || cfg.label}
    </span>
  );
}

export function Skeleton({ rows = 4 }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-14 rounded-xl bg-slate-900 border border-slate-800 animate-pulse" />
      ))}
    </div>
  );
}

export function EmptyState({ title, description, action }) {
  return (
    <div className="bg-slate-900 border border-slate-800 rounded-xl p-8 text-center space-y-2">
      <div className="text-sm font-semibold text-slate-100">{title}</div>
      {description && <p className="text-xs text-slate-400 max-w-md mx-auto">{description}</p>}
      {action && <div className="pt-2">{action}</div>}
    </div>
  );
}

export function ErrorPanel({ message, onRetry }) {
  return (
    <div
      role="alert"
      className="bg-red-950/60 border border-red-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3"
    >
      <div className="text-sm text-red-200">{message || 'Failed to load data.'}</div>
      {onRetry && (
        <Button size="sm" variant="secondary" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}

export function ProgressBar({ value = 0, total = 1, label, rightLabel }) {
  const safeTotal = Math.max(1, total);
  const pct = Math.min(100, Math.max(0, Math.round((value / safeTotal) * 100)));
  return (
    <div className="space-y-1.5">
      {(label || rightLabel) && (
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="text-slate-300 truncate">{label}</span>
          <span className="text-slate-400 shrink-0">{rightLabel ?? `${pct}%`}</span>
        </div>
      )}
      <div className="h-2.5 w-full rounded-full bg-slate-800 overflow-hidden">
        <div
          className="h-full bg-blue-500 transition-all duration-300"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

export function Drawer({ open, onClose, title, children, side = 'left' }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex">
      <div className="fixed inset-0 bg-black/70" onClick={onClose} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title || 'Menu'}
        className={`relative z-10 w-72 max-w-[85vw] bg-slate-900 border-slate-800 h-full overflow-y-auto p-4 flex flex-col ${
          side === 'right' ? 'ml-auto border-l' : 'mr-auto border-r'
        }`}
      >
        <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-800">
          <span className="text-sm font-semibold text-white">{title}</span>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close">
            Close
          </Button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  secondaryLabel,
  secondaryVariant = 'danger',
  onSecondary,
  variant = 'primary',
  loading,
  onConfirm,
  onCancel,
}) {
  useEffect(() => {
    if (!open || loading) return;
    const onKey = (e) => {
      if (e.key === 'Escape' && onCancel) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, loading, onCancel]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75">
      <div role="dialog" aria-modal="true" className="w-full max-w-md bg-slate-900 border border-slate-700 rounded-xl p-5 space-y-4">
        <h3 className="text-base font-semibold text-white">{title}</h3>
        <div className="text-sm text-slate-300">{body}</div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onCancel} disabled={loading}>
            {cancelLabel}
          </Button>
          {secondaryLabel && onSecondary && (
            <Button variant={secondaryVariant} onClick={onSecondary} disabled={loading}>
              {secondaryLabel}
            </Button>
          )}
          <Button variant={variant} loading={loading} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function useToast() {
  const [toasts, setToasts] = useState([]);

  const pushToast = useCallback((message, tone = 'info') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev, { id, message, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  return { toasts, pushToast, dismissToast };
}

export function ToastContainer({ toasts, onDismiss }) {
  if (!toasts.length) return null;
  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)]">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={`p-3 rounded-xl border shadow-lg text-sm flex items-start justify-between gap-3 ${
            t.tone === 'error'
              ? 'bg-red-950 border-red-700 text-red-100'
              : t.tone === 'success'
              ? 'bg-emerald-950 border-emerald-700 text-emerald-100'
              : 'bg-slate-900 border-slate-700 text-slate-100'
          }`}
        >
          <span>
            {typeof t.message === 'string'
              ? t.message
              : Array.isArray(t.message)
              ? t.message.map((x) => (typeof x === 'string' ? x : x?.msg || JSON.stringify(x))).join('; ')
              : JSON.stringify(t.message)}
          </span>
          <button
            onClick={() => onDismiss(t.id)}
            className="text-xs opacity-75 hover:opacity-100 cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      ))}
    </div>
  );
}

const HEALTH_CACHE_KEY = 'pg_health_ok';

export function WakingBanner({ onHealthReady }) {
  const [status, setStatus] = useState('checking'); // checking | waking | ready

  useEffect(() => {
    try {
      const raw = localStorage.getItem(HEALTH_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.ts && Date.now() - parsed.ts < 60000 && parsed.data?.status === 'ok') {
          setStatus('ready');
          if (onHealthReady) onHealthReady(parsed.data);
          return;
        }
      }
    } catch {
      // ignore
    }

    let active = true;
    let timer = null;
    let slowTimer = null;

    async function probe() {
      slowTimer = setTimeout(() => {
        if (active) setStatus((s) => (s === 'ready' ? 'ready' : 'waking'));
      }, 2500);
      try {
        const res = await apiRequest('/api/health', { auth: false });
        clearTimeout(slowTimer);
        if (!active) return;
        if (res.status === 'ok') {
          setStatus('ready');
          try {
            localStorage.setItem(HEALTH_CACHE_KEY, JSON.stringify({ ts: Date.now(), data: res }));
          } catch {
            // ignore
          }
          if (onHealthReady) onHealthReady(res);
        } else {
          setStatus('waking');
          timer = setTimeout(probe, 4000);
        }
      } catch {
        clearTimeout(slowTimer);
        if (!active) return;
        setStatus('waking');
        timer = setTimeout(probe, 4000);
      }
    }
    probe();
    return () => {
      active = false;
      clearTimeout(timer);
      clearTimeout(slowTimer);
    };
  }, [onHealthReady]);

  if (status !== 'waking') return null;
  return (
    <div className="bg-amber-950/90 border-b border-amber-700 px-4 py-2 text-xs text-amber-200 flex items-center justify-center gap-2">
      <span className="h-3 w-3 rounded-full border-2 border-amber-300 border-t-transparent animate-spin" />
      <span>Waking up the server and database... retrying automatically.</span>
    </div>
  );
}
