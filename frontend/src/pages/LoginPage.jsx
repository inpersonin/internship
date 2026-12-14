import React, { useState } from 'react';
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

export default function LoginPage({ onLogin, navigate }) {
  const [role, setRole] = useState('admin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  function fillDemo(targetRole) {
    setRole(targetRole);
    setEmail(DEMO_CREDENTIALS[targetRole].email);
    setPassword(DEMO_CREDENTIALS[targetRole].password);
    setError('');
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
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

  return (
    <div className="min-h-screen bg-bg-canvas text-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-6 sm:p-8 space-y-6 shadow-2xl">
        <div className="space-y-1">
          <div className="text-xs uppercase tracking-widest text-blue-400 font-semibold">
            ProofGuard AI
          </div>
          <h1 className="text-2xl font-bold text-white">Sign in to Workspace</h1>
          <p className="text-xs text-slate-400">
            Separate role-authenticated sessions verified with scrypt &amp; HMAC-SHA256 tokens.
          </p>
        </div>

        {/* Two clear role entries */}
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
              onClick={() => {
                setRole(tab.id);
                setError('');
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

        <p className="text-xs text-slate-400 bg-slate-950/70 border border-slate-800 rounded-lg p-3">
          {role === 'admin'
            ? 'Admin access: upload knowledge documents, run verification jobs, manage users & tasks, simulate change impact, and export approved workbooks.'
            : 'Reviewer access: triage the risk-sorted answer queue, inspect atomic evidence, edit/approve/reject answers, and request missing evidence.'}
        </p>

        {error && <ErrorPanel message={error} />}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="login-email" className="block text-xs font-medium text-slate-300 mb-1.5">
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
            <label htmlFor="login-password" className="block text-xs font-medium text-slate-300 mb-1.5">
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

          <Button type="submit" loading={loading} className="w-full">
            {role === 'admin' ? 'Sign in as Admin' : 'Sign in as Reviewer'}
          </Button>
        </form>

        {/* Judge-friendly one-click synthetic demo access */}
        <div className="pt-4 border-t border-slate-800 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-200">Judge / Demo Quick Access</span>
            <span className="text-[11px] px-2 py-0.5 rounded bg-blue-950/80 border border-blue-800 text-blue-200">
              Synthetic Data Only
            </span>
          </div>
          <p className="text-xs text-slate-400">
            Prefills isolated sandbox accounts with fictional CloudDesk policies and resettable 60-Q data.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => fillDemo('admin')}
              disabled={loading}
            >
              Use demo admin
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => fillDemo('reviewer')}
              disabled={loading}
            >
              Use demo reviewer
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
