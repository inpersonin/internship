import React, { useEffect, useRef, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { Button, ErrorPanel } from '../components/ui.jsx';

const DEMO_CREDENTIALS = {
  admin: {
    email: 'demo-admin@proofguard.demo',
    password: 'DemoAdmin!2026',
  },
  reviewer: {
    email: 'demo-reviewer@proofguard.demo',
    password: 'DemoReviewer!2026',
  },
};

const WAKE_BACKOFF_MS = [2000, 3000, 4000, 6000, 8000, 10000, 10000, 10000];

function isTransientWakeError(err) {
  if (!err) return true;
  if (!err.status) return true; // network error / timeout / CORS on 502/503 proxy
  return err.status >= 500 || err.status === 408 || err.status === 429;
}

export default function LoginPage({ onLogin, navigate }) {
  const [role, setRole] = useState('admin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [demoLoadingRole, setDemoLoadingRole] = useState('');
  const [wakingMsg, setWakingMsg] = useState('');
  const [failedDemoRole, setFailedDemoRole] = useState('');
  const [error, setError] = useState('');
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  async function waitForServerHealth(signal) {
    for (let i = 0; i < WAKE_BACKOFF_MS.length; i += 1) {
      if (!mountedRef.current || signal?.aborted) return false;
      try {
        const res = await apiRequest('/api/health', { auth: false, signal });
        if (res && res.status === 'ok') return true;
      } catch {
        // still waking
      }
      await new Promise((r) => setTimeout(r, WAKE_BACKOFF_MS[i]));
    }
    return false;
  }

  async function handleDemoLogin(targetRole) {
    const creds = DEMO_CREDENTIALS[targetRole];
    if (!creds || demoLoadingRole || loading) return;

    setRole(targetRole);
    setEmail(creds.email);
    setPassword(creds.password);
    setError('');
    setFailedDemoRole('');
    setDemoLoadingRole(targetRole);
    setWakingMsg('');

    const slowTimer = setTimeout(() => {
      if (mountedRef.current) {
        setWakingMsg('Waking up the server, this can take up to a minute...');
      }
    }, 2000);

    try {
      const user = await onLogin({ email: creds.email, password: creds.password, role: targetRole });
      clearTimeout(slowTimer);
      if (mountedRef.current) {
        navigate(user.role === 'reviewer' ? '/review' : '/dashboard');
      }
      return;
    } catch (err) {
      clearTimeout(slowTimer);
      if (!mountedRef.current) return;

      if (!isTransientWakeError(err)) {
        setError(err.message || 'Demo sign-in failed.');
        setFailedDemoRole(targetRole);
        setDemoLoadingRole('');
        setWakingMsg('');
        return;
      }

      // Sleeping HF Space / cold-start recovery loop
      setWakingMsg('Waking up the server, this can take up to a minute...');
      const ready = await waitForServerHealth();
      if (!mountedRef.current) return;

      if (ready) {
        try {
          const user = await onLogin({ email: creds.email, password: creds.password, role: targetRole });
          if (mountedRef.current) {
            navigate(user.role === 'reviewer' ? '/review' : '/dashboard');
          }
          return;
        } catch (retryErr) {
          if (mountedRef.current) {
            setError(retryErr.message || 'Server woke up, but demo sign-in failed. Please retry.');
            setFailedDemoRole(targetRole);
          }
        }
      } else if (mountedRef.current) {
        setError('Server is still waking up after ~55 seconds. Click Retry to try again.');
        setFailedDemoRole(targetRole);
      }
    } finally {
      clearTimeout(slowTimer);
      if (mountedRef.current) {
        setDemoLoadingRole('');
        setWakingMsg('');
      }
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setFailedDemoRole('');
    setLoading(true);
    try {
      const user = await onLogin({ email: email.trim(), password, role });
      navigate(user.role === 'reviewer' ? '/review' : '/dashboard');
    } catch (err) {
      setError(err.message || 'Sign-in failed.');
    } finally {
      setLoading(false);
    }
  }

  const anyBusy = Boolean(loading || demoLoadingRole);

  return (
    <div className="min-h-screen bg-bg-canvas text-slate-100 flex items-center justify-center p-3 sm:p-4">
      <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-7 space-y-4 sm:space-y-5 shadow-2xl">
        <div className="space-y-1">
          <div className="text-xs uppercase tracking-widest text-blue-400 font-semibold">
            ProofGuard AI
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-white">One-Click Live Demo &amp; Sign In</h1>
          <p className="text-xs text-slate-300">
            Demo uses synthetic CloudDesk data only.
          </p>
        </div>

        {/* One-Click Demo Buttons at the top (visible immediately on 360px mobile) */}
        <div className="bg-slate-950/90 border border-blue-800/60 rounded-xl p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-blue-200">Instant Demo Access (One Click)</span>
            <span className="text-[11px] px-2 py-0.5 rounded bg-blue-950/90 border border-blue-700/70 text-blue-200">
              No Password Needed
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2">
            <Button
              variant="primary"
              loading={demoLoadingRole === 'admin'}
              disabled={anyBusy}
              onClick={() => handleDemoLogin('admin')}
              className="w-full"
            >
              {demoLoadingRole === 'admin' ? 'Signing in as Demo Admin...' : 'Demo Login — Admin'}
            </Button>
            <Button
              variant="secondary"
              loading={demoLoadingRole === 'reviewer'}
              disabled={anyBusy}
              onClick={() => handleDemoLogin('reviewer')}
              className="w-full"
            >
              {demoLoadingRole === 'reviewer' ? 'Signing in as Demo Reviewer...' : 'Demo Login — Reviewer'}
            </Button>
          </div>

          {wakingMsg && (
            <div
              role="status"
              className="flex items-center gap-2.5 text-xs text-amber-200 bg-amber-950/60 border border-amber-700/70 rounded-lg p-2.5"
            >
              <span
                aria-hidden="true"
                className="h-3.5 w-3.5 rounded-full border-2 border-amber-300 border-t-transparent animate-spin shrink-0"
              />
              <span>{wakingMsg}</span>
            </div>
          )}
        </div>

        {error && (
          <div className="space-y-2">
            <ErrorPanel
              message={error}
              onRetry={failedDemoRole ? () => handleDemoLogin(failedDemoRole) : undefined}
            />
          </div>
        )}

        {/* Standard Email + Password Form */}
        <div className="pt-2 border-t border-slate-800 space-y-3">
          <div className="grid grid-cols-2 gap-2 bg-slate-950 p-1 rounded-xl border border-slate-800" role="tablist">
            {[
              { id: 'admin', label: 'Admin sign-in' },
              { id: 'reviewer', label: 'Reviewer sign-in' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={role === tab.id}
                disabled={anyBusy}
                onClick={() => {
                  setRole(tab.id);
                  setError('');
                  setFailedDemoRole('');
                }}
                className={`min-h-[44px] rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  role === tab.id
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-300 hover:text-white hover:bg-slate-800/70'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <form onSubmit={handleSubmit} className="space-y-3">
            <div>
              <label htmlFor="login-email" className="block text-xs font-medium text-slate-300 mb-1">
                Work Email
              </label>
              <input
                id="login-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={role === 'admin' ? 'admin@clouddesk.io' : 'reviewer@clouddesk.io'}
                className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white"
              />
            </div>

            <div>
              <label htmlFor="login-password" className="block text-xs font-medium text-slate-300 mb-1">
                Password
              </label>
              <input
                id="login-password"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white"
              />
            </div>

            <Button type="submit" loading={loading} disabled={anyBusy} className="w-full">
              {role === 'admin' ? 'Sign in as Admin' : 'Sign in as Reviewer'}
            </Button>
          </form>
        </div>
      </div>
    </div>
  );
}
