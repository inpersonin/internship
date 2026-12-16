import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../api/client.js';
import { Button } from './Primitives.jsx';

const HEALTH_CACHE_KEY = 'pg_health_ok';

function useFocusTrap(active, containerRef) {
  useEffect(() => {
    if (!active || !containerRef.current) return;
    const prevFocus = document.activeElement;
    const el = containerRef.current;
    const getFocusable = () =>
      Array.from(
        el.querySelectorAll(
          'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
    const items = getFocusable();
    if (items.length > 0 && !el.contains(document.activeElement)) {
      items[0].focus();
    }
    const onKeyDown = (e) => {
      if (e.key !== 'Tab') return;
      const list = getFocusable();
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (prevFocus && typeof prevFocus.focus === 'function') {
        prevFocus.focus();
      }
    };
  }, [active, containerRef]);
}

export function Drawer({
  open,
  onClose,
  title,
  children,
  side = 'left',
  blocking = false,
}) {
  const panelRef = useRef(null);
  useFocusTrap(open && blocking, panelRef);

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
    <div className={`fixed inset-0 z-40 flex ${blocking ? 'pointer-events-auto' : 'pointer-events-none'}`}>
      {blocking && <div className="fixed inset-0 bg-black/75" onClick={onClose} aria-hidden="true" />}
      <div
        ref={panelRef}
        role="dialog"
        aria-modal={blocking ? 'true' : undefined}
        aria-label={title || 'Drawer'}
        className={`pointer-events-auto relative z-10 w-[88vw] sm:w-[54vw] md:w-[36vw] lg:w-[32vw] min-w-[320px] max-w-[92vw] bg-background border-border h-full overflow-y-auto p-4 sm:p-5 flex flex-col shadow-2xl ring-2 ring-primary/35 ${
          side === 'right' ? 'ml-auto border-l' : 'mr-auto border-r'
        }`}
      >
        <div className="flex items-center justify-between pb-3 mb-3 border-b border-border gap-2">
          <span className="text-sm font-mono font-semibold uppercase tracking-wide text-foreground truncate">
            {title}
          </span>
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
  const dialogRef = useRef(null);
  useFocusTrap(open, dialogRef);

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
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-md rounded-lg p-1.5 bg-pop ring-2 ring-border shadow-2xl"
      >
        <div className="rounded bg-card p-5 space-y-4">
          <h3 className="text-base font-display font-bold text-foreground">{title}</h3>
          <div className="text-sm text-muted-foreground">{body}</div>
          <div className="flex flex-wrap justify-end gap-2 pt-1">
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
    </div>
  );
}

export function useToast() {
  const [toasts, setToasts] = useState([]);

  const pushToast = useCallback((message, tone = 'info') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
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
          className={`p-3 rounded-lg border shadow-xl text-sm flex items-start justify-between gap-3 ${
            t.tone === 'error'
              ? 'bg-background border-destructive text-destructive'
              : t.tone === 'success'
              ? 'bg-background border-success text-success'
              : 'bg-background border-border text-foreground'
          }`}
        >
          <span className="text-foreground">
            {typeof t.message === 'string'
              ? t.message
              : Array.isArray(t.message)
              ? t.message.map((x) => (typeof x === 'string' ? x : x?.msg || JSON.stringify(x))).join('; ')
              : JSON.stringify(t.message)}
          </span>
          <button
            type="button"
            onClick={() => onDismiss(t.id)}
            className="text-xs font-mono text-muted-foreground hover:text-foreground cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      ))}
    </div>
  );
}

export function WakingBanner({ onHealthReady }) {
  const [status, setStatus] = useState('checking');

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
      // ignore storage errors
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
            // ignore storage errors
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
    <div className="bg-warning/15 border-b border-warning/60 px-4 py-2 text-xs font-mono text-warning flex items-center justify-center gap-2">
      <span className="h-3 w-3 rounded-full border-2 border-warning border-t-transparent animate-spin" />
      <span>Waking up the server and database... retrying automatically.</span>
    </div>
  );
}
