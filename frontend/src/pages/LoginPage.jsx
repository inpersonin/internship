import React, { useEffect, useRef, useState } from 'react';
import { apiRequest } from '../api/client.js';
import {
  Bullet,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorPanel,
  ProofGuardMark,
  ShieldCheckIcon,
  Tabs,
} from '../components/ui.jsx';

const DEMO_CREDENTIALS = {
  admin: {
    email: import.meta.env.VITE_DEMO_ADMIN_EMAIL || 'demo-admin@proofguard.demo',
    password: import.meta.env.VITE_DEMO_ADMIN_PASSWORD || 'DemoAdmin!2026',
  },
  reviewer: {
    email: import.meta.env.VITE_DEMO_REVIEWER_EMAIL || 'demo-reviewer@proofguard.demo',
    password: import.meta.env.VITE_DEMO_REVIEWER_PASSWORD || 'DemoReviewer!2026',
  },
};

const WAKE_BACKOFF_MS = [3000, 5000, 7000, 10000, 12000, 15000];

function isTransientWakeError(err) {
  if (!err) return true;
  if (!err.status || err.status >= 500) return true;
  return /failed to fetch|network|timeout|abort|load failed|bad gateway|service unavailable/i.test(
    err.message || ''
  );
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
    <div className="min-h-screen bg-muted text-foreground flex items-center justify-center p-3 sm:p-6">
      <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Login Card (First on mobile so one-click demo buttons need zero scrolling on 360px) */}
        <div className="lg:col-span-6 lg:order-2">
          <Card className="h-full ring-2 ring-pop">
            <CardHeader>
              <CardTitle>
                <Bullet variant="primary" />
                <span>Access Gateway</span>
              </CardTitle>
              <Badge variant="outline">Synthetic Demo</Badge>
            </CardHeader>
            <CardContent className="p-4 sm:p-6 space-y-5">
              <div className="space-y-1">
                <div className="flex items-center gap-2.5 lg:hidden">
                  <div className="size-8 rounded bg-primary text-primary-foreground flex items-center justify-center shrink-0">
                    <ProofGuardMark className="size-5" />
                  </div>
                  <span className="font-display font-bold text-lg">PROOFGUARD AI</span>
                </div>
                <h1 className="text-xl sm:text-2xl font-display font-bold text-foreground">
                  One-Click Live Demo &amp; Sign In
                </h1>
                <p className="text-xs font-mono text-muted-foreground">
                  Demo uses synthetic CloudDesk data only.
                </p>
              </div>

              {/* Prominent One-Click Demo Buttons */}
              <div className="bg-accent border border-primary/40 rounded-lg p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-mono font-semibold text-foreground uppercase">
                    Instant Demo Access
                  </span>
                  <Badge variant="outline">1-Click</Badge>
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
                    className="flex items-center gap-2.5 text-xs font-mono text-warning bg-warning/10 border border-warning/50 rounded p-2.5"
                  >
                    <span
                      aria-hidden="true"
                      className="h-3.5 w-3.5 rounded-full border-2 border-warning border-t-transparent animate-spin shrink-0"
                    />
                    <span>{wakingMsg}</span>
                  </div>
                )}
              </div>

              {error && (
                <ErrorPanel
                  message={error}
                  onRetry={failedDemoRole ? () => handleDemoLogin(failedDemoRole) : undefined}
                />
              )}

              {/* Standard Account Form */}
              <div className="pt-3 border-t border-border space-y-3">
                <Tabs
                  className="w-full"
                  activeTab={role}
                  onChange={(nextRole) => {
                    if (anyBusy) return;
                    setRole(nextRole);
                    setError('');
                    setFailedDemoRole('');
                  }}
                  tabs={[
                    { id: 'admin', label: 'Admin sign-in' },
                    { id: 'reviewer', label: 'Reviewer sign-in' },
                  ]}
                />

                <form onSubmit={handleSubmit} className="space-y-3">
                  <div>
                    <label htmlFor="login-email" className="block text-xs font-mono text-muted-foreground mb-1">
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
                      className="w-full min-h-[44px] bg-muted border border-border rounded px-3 py-2 text-sm text-foreground"
                    />
                  </div>

                  <div>
                    <label htmlFor="login-password" className="block text-xs font-mono text-muted-foreground mb-1">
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
                      className="w-full min-h-[44px] bg-muted border border-border rounded px-3 py-2 text-sm text-foreground"
                    />
                  </div>

                  <Button type="submit" loading={loading} disabled={anyBusy} className="w-full">
                    {role === 'admin' ? 'Sign in as Admin' : 'Sign in as Reviewer'}
                  </Button>
                </form>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Left Brand / Architecture Panel */}
        <div className="hidden lg:block lg:col-span-6 lg:order-1">
          <Card className="h-full ring-2 ring-pop">
            <CardHeader>
              <CardTitle>
                <Bullet variant="success" />
                <span>ProofGuard Verification Engine</span>
              </CardTitle>
              <Badge variant="success">Evidence-First</Badge>
            </CardHeader>
            <CardContent className="p-6 flex flex-col justify-between gap-6 bg-accent">
              <div className="space-y-4">
                <div className="flex items-center gap-3.5">
                  <div className="size-12 rounded-md bg-primary text-primary-foreground flex items-center justify-center shrink-0">
                    <ProofGuardMark className="size-7" />
                  </div>
                  <div>
                    <div className="font-display font-bold text-2xl tracking-wide text-foreground">
                      PROOFGUARD AI
                    </div>
                    <div className="text-xs font-mono uppercase tracking-widest text-muted-foreground">
                      Security Questionnaire Governance
                    </div>
                  </div>
                </div>

                <p className="text-sm text-foreground/85 prose-measure">
                  Every drafted security response is decomposed into atomic factual claims, checked against
                  dated and scoped knowledge passages, audited by a second-pass critic, and gated behind
                  human sign-off.
                </p>
              </div>

              <div className="space-y-2.5">
                {[
                  {
                    title: '01 / Claim-Level Verification',
                    desc: 'Checks every sentence independently against retrieved KB passages with date & scope guards.',
                    tone: 'success',
                  },
                  {
                    title: '02 / Commitment Firewall',
                    desc: 'Flags SLA uptime, liability, or certification promises; blocks critical ungrounded claims.',
                    tone: 'warning',
                  },
                  {
                    title: '03 / Change Impact & Lineage',
                    desc: 'Version diffs invalidate stale approvals while preserving immutable historical records.',
                    tone: 'primary',
                  },
                ].map((f) => (
                  <div key={f.title} className="bg-card border border-border rounded p-3 space-y-1">
                    <div className="flex items-center gap-2 text-xs font-mono font-semibold text-foreground">
                      <Bullet size="sm" variant={f.tone} />
                      <span>{f.title}</span>
                    </div>
                    <p className="text-xs text-muted-foreground">{f.desc}</p>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between text-[11px] font-mono text-muted-foreground border-t border-border pt-3">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheckIcon className="size-3.5 text-success" />
                  <span>scrypt + HMAC-SHA256 sessions</span>
                </span>
                <span>CloudDesk Synthetic Dataset</span>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
