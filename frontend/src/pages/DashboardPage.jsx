import React, { useState } from 'react';
import { apiRequest } from '../api/client.js';
import { clearResourceCache, useResource } from '../hooks/useResource.js';
import { Button, ConfirmDialog, ErrorPanel, Skeleton, StatusChip } from '../components/ui.jsx';
import { toHashHref } from '../hooks/useHashRoute.js';

export default function DashboardPage({ user, navigate, pushToast }) {
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const { data, loading, error, refresh } = useResource(
    `dashboard:${user?.org_id}`,
    (signal) => apiRequest('/api/dashboard', { signal })
  );

  async function handleResetDemo() {
    setResetting(true);
    try {
      const res = await apiRequest('/api/demo/reset', { method: 'POST' });
      clearResourceCache();
      setResetConfirmOpen(false);
      await refresh();
      if (pushToast) {
        pushToast(
          `Demo reset complete (${res.documents_loaded} KB docs, ${res.questions_loaded} questions restored).`,
          'success'
        );
      }
    } catch (err) {
      if (pushToast) pushToast(err.message || 'Reset failed.', 'error');
    } finally {
      setResetting(false);
    }
  }

  if (loading && !data) return <Skeleton rows={5} />;
  if (error && !data) return <ErrorPanel message={error} onRetry={refresh} />;

  const metrics = data?.metrics || {};
  const riskDist = metrics.risk_distribution || { LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 };
  const riskTotal = Math.max(1, riskDist.LOW + riskDist.MEDIUM + riskDist.HIGH + riskDist.CRITICAL);
  const isAdmin = user?.role === 'admin';

  const attentionItems = [
    {
      label: 'Answers Needing Review',
      count: metrics.needs_review || 0,
      tone: 'HIGH',
      hint: 'Verify or edit drafts flagged by claim verifier, firewall, or auditor.',
      to: '/review?filter=needs_review',
    },
    {
      label: 'Unsupported Claims',
      count: metrics.unsupported_claims || 0,
      tone: 'UNSUPPORTED',
      hint: 'Claims lacking direct supporting passages in your knowledge base.',
      to: '/risk?tab=claims&status=UNSUPPORTED',
    },
    {
      label: 'Expired Evidence Claims',
      count: metrics.expired_evidence || 0,
      tone: 'EXPIRED',
      hint: 'Citations past their verified expiry date.',
      to: isAdmin ? '/knowledge' : '/risk?tab=claims&status=EXPIRED',
    },
    {
      label: 'Stale Answers',
      count: metrics.answers_affected_by_changes || 0,
      tone: 'STALE_SOURCE_CHANGED',
      hint: 'Previously verified answers whose source documents changed or expired.',
      to: '/review?filter=stale',
    },
    ...(isAdmin
      ? [
          {
            label: 'Unassigned Tasks',
            count: metrics.unassigned_tasks || 0,
            tone: 'OPEN',
            hint: 'Evidence requests and commitment reviews awaiting an owner.',
            to: '/tasks',
          },
          {
            label: 'Running Jobs',
            count: metrics.running_jobs || 0,
            tone: 'RUNNING',
            hint: 'Active background verification or document-processing jobs.',
            to: '/questionnaires',
          },
          {
            label: 'Failed Jobs',
            count: metrics.failed_jobs || 0,
            tone: 'FAILED',
            hint: 'Jobs with errors or partial question failures ready to retry.',
            to: '/questionnaires',
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-white">
            {isAdmin ? 'Admin Command Center' : 'Reviewer Overview'}
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Live verification health for workspace <span className="text-slate-200">{user?.org_id}</span>.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={refresh}>
            Refresh
          </Button>
          {isAdmin && user?.org_id === 'demo' && (
            <Button variant="warning" size="sm" onClick={() => setResetConfirmOpen(true)}>
              Reset demo data
            </Button>
          )}
          <a
            href="#/review"
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[36px] px-3 py-1.5 text-xs rounded-lg font-medium inline-flex items-center justify-center gap-2 transition-colors bg-blue-600 hover:bg-blue-500 text-white"
          >
            Open Review Queue ↗
          </a>
        </div>
      </div>

      {/* Needs Attention */}
      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-slate-200 uppercase tracking-wider">Needs Attention</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
          {attentionItems.map((item) => {
            const href = toHashHref(item.to);
            const openNew = item.to.startsWith('/review');
            return (
              <a
                key={item.label}
                href={href}
                target={openNew ? '_blank' : undefined}
                rel={openNew ? 'noopener noreferrer' : undefined}
                onClick={(e) => {
                  if (openNew || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                  e.preventDefault();
                  navigate(item.to);
                }}
                className="block text-left bg-slate-900 hover:bg-slate-800/80 border border-slate-800 hover:border-slate-700 rounded-xl p-4 space-y-2 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-white">
                    {item.label}{openNew ? ' ↗' : ''}
                  </span>
                  <StatusChip status={item.count > 0 ? item.tone : 'CURRENT'} label={`${item.count}`} />
                </div>
                <p className="text-xs text-slate-400">{item.hint}</p>
              </a>
            );
          })}
        </div>
      </section>

      {/* Honest Metrics */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { label: 'Total Questions', value: metrics.total_questions ?? 0, cls: 'text-white' },
          { label: 'Approved Ready to Export', value: metrics.approved_questions ?? 0, cls: 'text-emerald-400' },
          { label: 'Insufficient Evidence', value: metrics.insufficient_evidence ?? 0, cls: 'text-red-400' },
          { label: 'KB Documents', value: metrics.kb_documents ?? 0, cls: 'text-blue-400' },
        ].map((m) => (
          <div key={m.label} className="bg-slate-900 border border-slate-800 rounded-xl p-4">
            <div className="text-xs text-slate-400">{m.label}</div>
            <div className={`text-2xl sm:text-3xl font-bold mt-1.5 ${m.cls}`}>{m.value}</div>
          </div>
        ))}
      </section>

      {/* Risk Distribution */}
      <section className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
        <div className="text-sm font-semibold text-white">Risk Distribution Across Questions</div>
        <div className="h-3.5 w-full bg-slate-800 rounded-full overflow-hidden flex">
          <div style={{ width: `${(riskDist.LOW / riskTotal) * 100}%` }} className="bg-emerald-500" />
          <div style={{ width: `${(riskDist.MEDIUM / riskTotal) * 100}%` }} className="bg-amber-500" />
          <div style={{ width: `${(riskDist.HIGH / riskTotal) * 100}%` }} className="bg-orange-500" />
          <div style={{ width: `${(riskDist.CRITICAL / riskTotal) * 100}%` }} className="bg-red-600" />
        </div>
        <div className="flex flex-wrap gap-4 text-xs text-slate-300">
          <span>Low: {riskDist.LOW}</span>
          <span>Medium: {riskDist.MEDIUM}</span>
          <span>High: {riskDist.HIGH}</span>
          <span>Critical: {riskDist.CRITICAL}</span>
        </div>
      </section>

      {data?.models?.data_handling_note && (
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 text-xs text-slate-300">
          <span className="font-semibold text-blue-300">Model &amp; Data-Handling Disclosure: </span>
          {data.models.data_handling_note}
        </div>
      )}

      <ConfirmDialog
        open={resetConfirmOpen}
        title="Reset Synthetic Demo Data"
        confirmLabel="Restore Seeded Demo"
        variant="warning"
        loading={resetting}
        onCancel={() => setResetConfirmOpen(false)}
        onConfirm={handleResetDemo}
        body="This restores all 9 fictional CloudDesk policy documents, 60 questionnaire rows, pre-seeded baselines, and logs DEMO_DATA_RESET in the Audit Log. Any temporary edits in the demo org will be reset cleanly."
      />
    </div>
  );
}
