import React, { useMemo, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { prefetchResource, useResource } from '../hooks/useResource.js';
import { toHashHref } from '../hooks/useHashRoute.js';
import {
  Button,
  Drawer,
  EmptyState,
  ErrorPanel,
  Skeleton,
  StatusChip,
  formatLabel,
} from '../components/ui.jsx';

const PAGE_SIZE = 25;

export function RiskCenterPage({ user, navigate, pushToast }) {
  const isAdmin = user?.role === 'admin';
  const [tab, setTab] = useState('claims'); // claims | commitments | audit
  const [claimStatus, setClaimStatus] = useState('');
  const [claimOffset, setClaimOffset] = useState(0);
  const [selectedClaimId, setSelectedClaimId] = useState('');

  const [riskFilter, setRiskFilter] = useState('');
  const [commitOffset, setCommitOffset] = useState(0);
  const [creatingTaskId, setCreatingTaskId] = useState('');

  const [auditEntity, setAuditEntity] = useState('');
  const [auditOffset, setAuditOffset] = useState(0);
  const [expandedAuditId, setExpandedAuditId] = useState('');

  function getEntityRoute(entityType, entityId) {
    switch (entityType) {
      case 'answer':
        return entityId ? `/review/${entityId}` : '/review';
      case 'document':
        return '/knowledge';
      case 'task':
        return '/tasks';
      case 'user':
        return '/users';
      case 'simulation':
        return '/impact';
      case 'export':
      case 'questionnaire':
        return '/questionnaires';
      default:
        return '';
    }
  }

  function formatAuditSummary(payload) {
    if (!payload || typeof payload !== 'object') return [];
    return Object.entries(payload)
      .filter(([, v]) => v !== null && v !== undefined && v !== '')
      .slice(0, 8)
      .map(([k, v]) => [
        formatLabel(k),
        typeof v === 'object' ? JSON.stringify(v) : String(v),
      ]);
  }

  const claimsUrl = `/api/claims?limit=${PAGE_SIZE}&offset=${claimOffset}${
    claimStatus ? `&status=${encodeURIComponent(claimStatus)}` : ''
  }`;
  const commitsUrl = `/api/commitments?limit=${PAGE_SIZE}&offset=${commitOffset}${
    riskFilter ? `&risk_class=${encodeURIComponent(riskFilter)}` : ''
  }`;
  const auditUrl = `/api/audit-log?limit=${PAGE_SIZE}&offset=${auditOffset}${
    auditEntity ? `&entity_type=${encodeURIComponent(auditEntity)}` : ''
  }`;

  const claimsRes = useResource(
    tab === 'claims' ? claimsUrl : null,
    (signal) => apiRequest(claimsUrl, { signal }),
    { enabled: tab === 'claims' }
  );
  const commitsRes = useResource(
    tab === 'commitments' ? commitsUrl : null,
    (signal) => apiRequest(commitsUrl, { signal }),
    { enabled: tab === 'commitments' }
  );
  const auditRes = useResource(
    tab === 'audit' ? auditUrl : null,
    (signal) => apiRequest(auditUrl, { signal }),
    { enabled: tab === 'audit' }
  );
  const claimDetailRes = useResource(
    selectedClaimId ? `/api/claims/${selectedClaimId}` : null,
    (signal) => apiRequest(`/api/claims/${selectedClaimId}`, { signal }),
    { enabled: Boolean(selectedClaimId) }
  );

  const claimsData = claimsRes.data || { items: [], total: 0 };
  const commitsData = commitsRes.data || { items: [], total: 0 };
  const auditData = auditRes.data || { items: [], total: 0 };

  const groupedCommitments = useMemo(() => {
    const groups = {};
    for (const c of commitsData.items || []) {
      const key = c.commitment_type || 'GENERAL';
      if (!groups[key]) groups[key] = [];
      groups[key].push(c);
    }
    return Object.entries(groups);
  }, [commitsData.items]);

  async function assignCommitmentTask(item) {
    setCreatingTaskId(item.answer_id);
    const reasonText = (item.explanation || item.extracted_statement || 'Commitment review required').trim();
    try {
      await apiRequest('/api/tasks', {
        method: 'POST',
        body: {
          answer_id: item.answer_id,
          task_type: 'COMMITMENT_REVIEW',
          title: `Sign-off: ${formatLabel(item.commitment_type || 'Commitment')} on Q${item.question_index}`.slice(0, 200),
          missing_evidence: reasonText.length >= 5 ? reasonText : `${reasonText} — review required`,
          suggested_owner_dept: (item.recommended_reviewer || 'Security / Legal').trim(),
          priority: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(item.risk_class) ? item.risk_class : 'HIGH',
        },
      });
      pushToast(`Created sign-off task for Q${item.question_index}.`, 'success');
    } catch (err) {
      pushToast(err.message || 'Could not create task.', 'error');
    } finally {
      setCreatingTaskId('');
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-white">Risk Center</h1>
        <p className="text-xs text-slate-400">
          Inspect claim verification verdicts, non-overridable commitment firewalls, and immutable audit logs.
        </p>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-3">
        {[
          { id: 'claims', label: 'Atomic Claims' },
          { id: 'commitments', label: 'Commitment Firewall' },
          ...(isAdmin ? [{ id: 'audit', label: 'Audit Log' }] : []),
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3.5 py-2 rounded-lg text-sm font-medium cursor-pointer min-h-[44px] sm:min-h-[36px] ${
              tab === t.id
                ? 'bg-blue-600 text-white'
                : 'bg-slate-900 border border-slate-800 text-slate-300 hover:bg-slate-800'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Claims Tab */}
      {tab === 'claims' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            {['', 'SUPPORTED', 'PARTIALLY_SUPPORTED', 'UNSUPPORTED', 'CONTRADICTED', 'EXPIRED'].map((s) => (
              <button
                key={s || 'ALL'}
                type="button"
                onClick={() => {
                  setClaimStatus(s);
                  setClaimOffset(0);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs cursor-pointer ${
                  claimStatus === s
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-900 border border-slate-800 text-slate-300'
                }`}
              >
                {s ? formatLabel(s) : 'All Statuses'}
              </button>
            ))}
          </div>

          {claimsRes.error && <ErrorPanel message={claimsRes.error} onRetry={claimsRes.refresh} />}
          {claimsRes.loading && !claimsData.items.length && <Skeleton rows={4} />}
          {!claimsRes.loading && !claimsData.items.length && (
            <EmptyState title="No claims match this filter" />
          )}

          <div className="space-y-3 md:hidden">
            {claimsData.items.map((c) => (
              <div key={c.id} className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-blue-400">Q{c.question_index}</span>
                  <StatusChip status={c.status} />
                </div>
                <div className="text-sm text-white">{c.claim_text}</div>
                <div className="text-xs text-slate-400">{c.doc_title || 'No source matched'}</div>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button size="sm" variant="secondary" onClick={() => setSelectedClaimId(c.id)}>
                    Inspect Evidence
                  </Button>
                  <a
                    href={`#/review/${c.answer_id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    onMouseEnter={() => {
                      if (user?.org_id && c.answer_id) {
                        prefetchResource(`answer-detail:${user.org_id}:${c.answer_id}`, () =>
                          apiRequest(`/api/answers/${c.answer_id}`)
                        );
                      }
                    }}
                    className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 text-xs rounded-lg font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
                  >
                    Open Answer
                  </a>
                </div>
              </div>
            ))}
          </div>

          {claimsData.items.length > 0 && (
            <div className="hidden md:block bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-950/70 text-xs uppercase text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="px-4 py-3">Question</th>
                    <th className="px-4 py-3">Atomic Claim</th>
                    <th className="px-4 py-3">Verdict</th>
                    <th className="px-4 py-3">Evidence</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {claimsData.items.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-800/40">
                      <td className="px-4 py-3 text-blue-400 font-medium whitespace-nowrap">
                        Q{c.question_index}
                      </td>
                      <td className="px-4 py-3 text-slate-200 max-w-md">{c.claim_text}</td>
                      <td className="px-4 py-3">
                        <StatusChip status={c.status} />
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-400">
                        <div>{c.doc_title || 'Unmatched'}</div>
                        {c.page_or_section && <div>{c.page_or_section}</div>}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                        <Button size="sm" variant="secondary" onClick={() => setSelectedClaimId(c.id)}>
                          Evidence
                        </Button>
                        <a
                          href={`#/review/${c.answer_id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          onMouseEnter={() => {
                            if (user?.org_id && c.answer_id) {
                              prefetchResource(`answer-detail:${user.org_id}:${c.answer_id}`, () =>
                                apiRequest(`/api/answers/${c.answer_id}`)
                              );
                            }
                          }}
                          className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 text-xs rounded-lg font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
                        >
                          Review
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <PaginationFooter
            offset={claimOffset}
            limit={PAGE_SIZE}
            total={claimsData.total}
            onChange={setClaimOffset}
          />
        </div>
      )}

      {/* Commitments Tab */}
      {tab === 'commitments' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {['', 'CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((r) => (
              <button
                key={r || 'ALL'}
                type="button"
                onClick={() => {
                  setRiskFilter(r);
                  setCommitOffset(0);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs cursor-pointer ${
                  riskFilter === r
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-900 border border-slate-800 text-slate-300'
                }`}
              >
                {r ? formatLabel(r) : 'All Risks'}
              </button>
            ))}
          </div>

          {commitsRes.error && <ErrorPanel message={commitsRes.error} onRetry={commitsRes.refresh} />}
          {commitsRes.loading && !commitsData.items.length && <Skeleton rows={4} />}
          {!commitsRes.loading && !commitsData.items.length && (
            <EmptyState title="No commitment flags match this filter" />
          )}

          {groupedCommitments.map(([type, items]) => (
            <div key={type} className="space-y-2.5">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                {formatLabel(type)} ({items.length})
              </div>
              <div className="space-y-2">
                {items.map((c, idx) => (
                  <div
                    key={`${c.answer_id}-${idx}`}
                    className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-blue-400">Q{c.question_index}</span>
                        <StatusChip status={c.risk_class} />
                        {!c.override_allowed && (
                          <StatusChip status="CRITICAL" label="Non-overridable" />
                        )}
                      </div>
                      <div className="text-sm text-white">{c.extracted_statement}</div>
                      <div className="text-xs text-slate-400">
                        Reviewer: {c.recommended_reviewer} · {c.explanation}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2 shrink-0">
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={creatingTaskId === c.answer_id}
                        onClick={() => assignCommitmentTask(c)}
                      >
                        Create Task
                      </Button>
                      <a
                        href={`#/review/${c.answer_id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onMouseEnter={() => {
                          if (user?.org_id && c.answer_id) {
                            prefetchResource(`answer-detail:${user.org_id}:${c.answer_id}`, () =>
                              apiRequest(`/api/answers/${c.answer_id}`)
                            );
                          }
                        }}
                        className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 text-xs rounded-lg font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
                      >
                        Review
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}

          <PaginationFooter
            offset={commitOffset}
            limit={PAGE_SIZE}
            total={commitsData.total}
            onChange={setCommitOffset}
          />
        </div>
      )}

      {/* Audit Log Tab */}
      {tab === 'audit' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {['', 'answer', 'document', 'questionnaire', 'task', 'user'].map((e) => (
              <button
                key={e || 'ALL'}
                type="button"
                onClick={() => {
                  setAuditEntity(e);
                  setAuditOffset(0);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs cursor-pointer ${
                  auditEntity === e
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-900 border border-slate-800 text-slate-300'
                }`}
              >
                {e ? formatLabel(e) : 'All Events'}
              </button>
            ))}
          </div>

          {auditRes.error && <ErrorPanel message={auditRes.error} onRetry={auditRes.refresh} />}
          {auditRes.loading && !auditData.items.length && <Skeleton rows={4} />}
          {!auditRes.loading && !auditData.items.length && <EmptyState title="No audit events found" />}

          <div className="space-y-2 md:hidden">
            {auditData.items.map((a) => {
              const targetRoute = getEntityRoute(a.entity_type, a.entity_id);
              const isOpen = expandedAuditId === a.id;
              const rows = formatAuditSummary(a.payload);
              return (
                <div key={a.id} className="bg-slate-900 border border-slate-800 rounded-xl p-3 text-xs space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-white">{formatLabel(a.action)}</span>
                    <span className="text-slate-400">{formatLabel(a.entity_type)}</span>
                  </div>
                  <div className="text-slate-400">
                    {a.actor} ({formatLabel(a.actor_role)}) · {new Date(a.created_at).toLocaleString()}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setExpandedAuditId(isOpen ? '' : a.id)}>
                      {isOpen ? 'Hide Details' : 'Details'}
                    </Button>
                    {targetRoute && (
                      <a
                        href={toHashHref(targetRoute)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 text-xs rounded-lg font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
                      >
                        Open {formatLabel(a.entity_type)}
                      </a>
                    )}
                  </div>
                  {isOpen && (
                    <div className="bg-slate-950 border border-slate-800 rounded-lg p-2.5 space-y-1 text-[11px]">
                      {rows.length === 0 ? (
                        <div className="text-slate-500">No additional metadata recorded.</div>
                      ) : (
                        rows.map(([k, val]) => (
                          <div key={k} className="text-slate-300 break-words">
                            <span className="text-slate-400 font-medium">{k}:</span> {val}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {auditData.items.length > 0 && (
            <div className="hidden md:block bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-950/70 text-xs uppercase text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="px-4 py-3">Timestamp</th>
                    <th className="px-4 py-3">Entity</th>
                    <th className="px-4 py-3">Action</th>
                    <th className="px-4 py-3">Actor</th>
                    <th className="px-4 py-3 text-right">Details &amp; Link</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {auditData.items.map((a) => {
                    const targetRoute = getEntityRoute(a.entity_type, a.entity_id);
                    const isOpen = expandedAuditId === a.id;
                    const rows = formatAuditSummary(a.payload);
                    return (
                      <React.Fragment key={a.id}>
                        <tr className="hover:bg-slate-800/40">
                          <td className="px-4 py-3 text-xs text-slate-400 whitespace-nowrap">
                            {new Date(a.created_at).toLocaleString()}
                          </td>
                          <td className="px-4 py-3 text-slate-300">{formatLabel(a.entity_type)}</td>
                          <td className="px-4 py-3 text-white font-medium">{formatLabel(a.action)}</td>
                          <td className="px-4 py-3 text-xs text-slate-300">
                            {a.actor} ({formatLabel(a.actor_role)})
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => setExpandedAuditId(isOpen ? '' : a.id)}
                            >
                              {isOpen ? 'Hide' : 'Details'}
                            </Button>
                            {targetRoute && (
                              <a
                                href={toHashHref(targetRoute)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 text-xs rounded-lg font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
                              >
                                Open
                              </a>
                            )}
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="bg-slate-950/80">
                            <td colSpan={5} className="px-4 py-3 text-xs">
                              <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-slate-800 mb-2">
                                <span className="font-semibold text-slate-200">
                                  Change Details · {formatLabel(a.entity_type)} ({a.entity_id})
                                </span>
                                {targetRoute && (
                                  <a
                                    href={toHashHref(targetRoute)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 text-xs rounded-lg font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
                                  >
                                    Go to {formatLabel(a.entity_type)}
                                  </a>
                                )}
                              </div>
                              {rows.length === 0 ? (
                                <div className="text-slate-500">No additional metadata recorded.</div>
                              ) : (
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
                                  {rows.map(([k, val]) => (
                                    <div key={k} className="text-slate-300 break-words">
                                      <span className="text-slate-400 font-medium">{k}:</span> {val}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <PaginationFooter
            offset={auditOffset}
            limit={PAGE_SIZE}
            total={auditData.total}
            onChange={setAuditOffset}
          />
        </div>
      )}

      {/* Claim Evidence Drawer */}
      <Drawer
        open={Boolean(selectedClaimId)}
        onClose={() => setSelectedClaimId('')}
        title="Claim Evidence Detail"
        side="right"
      >
        {claimDetailRes.loading && <Skeleton rows={3} />}
        {claimDetailRes.data?.claim && (
          <div className="space-y-4 text-xs">
            <div className="space-y-1">
              <div className="text-slate-400 uppercase font-semibold">Claim</div>
              <div className="text-sm text-white">{claimDetailRes.data.claim.claim_text}</div>
              <StatusChip status={claimDetailRes.data.claim.status} />
            </div>
            {claimDetailRes.data.claim.rationale && (
              <div className="space-y-1">
                <div className="text-slate-400 uppercase font-semibold">Why this verdict</div>
                <div className="text-slate-300">{claimDetailRes.data.claim.rationale}</div>
              </div>
            )}
            <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-1">
              <div className="text-slate-400 font-semibold">
                {claimDetailRes.data.claim.doc_title || 'No source document'} ·{' '}
                {claimDetailRes.data.claim.page_or_section || '—'}
              </div>
              <div className="text-slate-200 whitespace-pre-wrap">
                {claimDetailRes.data.claim.passage_text || 'No passage text recorded.'}
              </div>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}

function PaginationFooter({ offset, limit, total, onChange }) {
  if (!total || total <= limit) return null;
  const page = Math.floor(offset / limit) + 1;
  const pages = Math.ceil(total / limit);
  return (
    <div className="flex items-center justify-between text-xs text-slate-400 pt-1">
      <span>
        Showing {offset + 1}–{Math.min(offset + limit, total)} of {total}
      </span>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>
          Previous
        </Button>
        <span className="self-center px-2">
          Page {page} / {pages}
        </span>
        <Button
          size="sm"
          variant="secondary"
          disabled={offset + limit >= total}
          onClick={() => onChange(offset + limit)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}
