import React, { useState } from 'react';
import { apiRequest } from '../api/client.js';
import { prefetchResource } from '../hooks/useResource.js';
import { Button, Drawer, StatusChip } from './ui.jsx';
import { toHashHref } from '../hooks/useHashRoute.js';

function prefetchRoute(id, orgId) {
  switch (id) {
    case 'dashboard':
      prefetchResource(`dashboard:${orgId}`, () => apiRequest('/api/dashboard'));
      break;
    case 'review':
      prefetchResource(`questionnaires:${orgId}`, () => apiRequest('/api/questionnaires'));
      break;
    case 'knowledge':
      prefetchResource('documents', () => apiRequest('/api/documents'));
      break;
    case 'questionnaires':
      prefetchResource('questionnaires', () => apiRequest('/api/questionnaires'));
      break;
    case 'risk':
      prefetchResource('/api/claims?limit=25&offset=0', () =>
        apiRequest('/api/claims?limit=25&offset=0')
      );
      break;
    case 'impact':
      prefetchResource('impact:simulations', () => apiRequest('/api/impact/simulations'));
      break;
    case 'tasks':
      prefetchResource('/api/tasks?limit=50&offset=0&status=OPEN', () =>
        apiRequest('/api/tasks?limit=50&offset=0&status=OPEN')
      );
      break;
    case 'users':
      prefetchResource('users', () => apiRequest('/api/users'));
      break;
    default:
      break;
  }
}

function NavList({ items, currentPage, counts, orgId, onSelect }) {
  return (
    <nav className="space-y-1" aria-label="Main navigation">
      {items.map((item) => {
        const active = currentPage === item.id;
        const badge = item.badgeKey ? counts?.[item.badgeKey] : 0;
        const href = toHashHref(item.path);
        return (
          <a
            key={item.id}
            href={href}
            onMouseEnter={() => prefetchRoute(item.id, orgId)}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
              e.preventDefault();
              onSelect(item.path);
            }}
            className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 sm:py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer min-h-[44px] sm:min-h-[38px] ${
              active
                ? 'bg-blue-600 text-white'
                : 'text-slate-300 hover:bg-slate-800 hover:text-white'
            }`}
          >
            <span className="truncate">{item.label}</span>
            {badge > 0 && (
              <span
                className={`px-1.5 py-0.5 rounded-full text-[11px] font-semibold ${
                  active ? 'bg-blue-800 text-white' : 'bg-slate-800 text-amber-300'
                }`}
              >
                {badge}
              </span>
            )}
          </a>
        );
      })}
    </nav>
  );
}

export default function Layout({
  user,
  route,
  navigate,
  summary,
  health,
  onLogout,
  children,
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);

  const isAdmin = user?.role === 'admin';
  const counts = summary?.counts || {};
  const activeJobs = summary?.active_jobs || [];

  const navItems = isAdmin
    ? [
        { id: 'dashboard', path: '/dashboard', label: 'Home' },
        { id: 'review', path: '/review', label: 'Review Queue', badgeKey: 'needs_review' },
        { id: 'knowledge', path: '/knowledge', label: 'Knowledge' },
        { id: 'questionnaires', path: '/questionnaires', label: 'Questionnaires' },
        { id: 'risk', path: '/risk', label: 'Risk Center', badgeKey: 'unsupported_claims' },
        { id: 'impact', path: '/impact', label: 'Impact' },
        { id: 'tasks', path: '/tasks', label: 'Tasks', badgeKey: 'open_tasks' },
        { id: 'users', path: '/users', label: 'Users' },
      ]
    : [
        { id: 'review', path: '/review', label: 'Review Queue', badgeKey: 'needs_review' },
        { id: 'dashboard', path: '/dashboard', label: 'Overview' },
        { id: 'risk', path: '/risk', label: 'Claims & Commitments' },
      ];

  const sidebarFooter = (
    <div className="pt-4 border-t border-slate-800 space-y-3 text-xs">
      {activeJobs.length > 0 && (
        <button
          onClick={() => {
            navigate('/questionnaires');
            setDrawerOpen(false);
          }}
          className="w-full text-left bg-blue-950/60 border border-blue-800/70 rounded-lg p-2.5 text-blue-200 hover:bg-blue-950 cursor-pointer"
        >
          <div className="font-semibold">
            Running Job: {activeJobs[0].done}/{activeJobs[0].total}
          </div>
          <div className="text-[11px] text-blue-300 truncate">{activeJobs[0].current_label}</div>
        </button>
      )}
      <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-slate-100 truncate">{user?.name}</span>
          <StatusChip status={user?.role} />
        </div>
        <div className="text-slate-400 truncate">{user?.email}</div>
        <div className="text-slate-500">Workspace: {user?.org_id}</div>
      </div>
      <Button variant="secondary" size="sm" className="w-full" onClick={onLogout}>
        Sign Out
      </Button>
    </div>
  );

  return (
    <div className="min-h-screen bg-bg-canvas text-slate-100 flex flex-col lg:flex-row">
      {/* Mobile Top Bar */}
      <header className="lg:hidden sticky top-0 z-30 bg-slate-900/95 backdrop-blur border-b border-slate-800 px-4 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={() => setDrawerOpen(true)}
            aria-label="Open navigation menu"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg bg-slate-800 border border-slate-700 text-slate-100 cursor-pointer"
          >
            ☰
          </button>
          <div className="min-w-0">
            <div className="text-sm font-bold text-white truncate">ProofGuard AI</div>
            <div className="text-[11px] text-slate-400 truncate">
              {user?.name} · {user?.role}
            </div>
          </div>
        </div>
        <StatusChip status={user?.role} />
      </header>

      {/* Mobile Drawer */}
      <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} title="ProofGuard AI">
        <div className="flex-1 flex flex-col justify-between gap-4">
          <NavList
            items={navItems}
            currentPage={route.page}
            counts={counts}
            orgId={user?.org_id}
            onSelect={(p) => {
              navigate(p);
              setDrawerOpen(false);
            }}
          />
          {sidebarFooter}
        </div>
      </Drawer>

      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex w-64 shrink-0 bg-slate-900 border-r border-slate-800 flex-col justify-between p-4 sticky top-0 h-screen">
        <div className="space-y-6">
          <div>
            <div className="text-[11px] uppercase tracking-widest text-blue-400 font-semibold">
              Evidence-First Verification
            </div>
            <h1 className="text-xl font-bold text-white mt-0.5">ProofGuard AI</h1>
            <p className="text-xs text-slate-400 mt-1">
              Every claim verified against dated, scoped evidence.
            </p>
          </div>
          <NavList
            items={navItems}
            currentPage={route.page}
            counts={counts}
            orgId={user?.org_id}
            onSelect={navigate}
          />
        </div>
        {sidebarFooter}
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 p-4 sm:p-6 max-w-7xl w-full mx-auto">
        {health?.models && (
          <div className="mb-4 text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/70 pb-3">
            <span>
              Generator: <span className="text-slate-200">{health.models.generator_model}</span> · Auditor:{' '}
              <span className="text-slate-200">{health.models.auditor_model}</span> · Embeddings:{' '}
              <span className="text-slate-200">{health.embedding_status}</span>
            </span>
            <span className="text-slate-500">Authenticated workspace: {user?.org_id}</span>
          </div>
        )}
        {children}
      </main>
    </div>
  );
}
