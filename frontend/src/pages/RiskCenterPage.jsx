import React, { useMemo, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { prefetchResource, useResource } from '../hooks/useResource.js';
import { toHashHref } from '../hooks/useHashRoute.js';
import { PageFrame } from '../components/Layout.jsx';
import {
  Button,
  DashboardCard,
  Drawer,
  EmptyState,
  ErrorPanel,
  ShieldAlertIcon,
  Skeleton,
  StatusChip,
  Tabs,
  formatLabel,
} from '../components/ui.jsx';
import { BarChart, SegmentedBar, TimelineChart } from '../components/charts/index.js';

const PAGE_SIZE = 25;

export function RiskCenterPage({ user, pushToast }) {
  const isAdmin = user?.role === 'admin';
  const [tab, setTab] = useState('claims');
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
      .map(([k, v]) => [formatLabel(k), typeof v === 'object' ? JSON.stringify(v) : String(v)]);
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

  const claimsRes = useResource(claimsUrl, (signal) => apiRequest(claimsUrl, { signal }), { enabled: tab === 'claims' });
  const commitsRes = useResource(commitsUrl, (signal) => apiRequest(commitsUrl, { signal }), { enabled: tab === 'commitments' });
  const auditRes = useResource(auditUrl, (signal) => apiRequest(auditUrl, { signal }), { enabled: tab === 'audit' });

  const claimDetailRes = useResource(
    selectedClaimId ? `claim:${selectedClaimId}` : null,
    (signal) => apiRequest(`/api/claims/${selectedClaimId}`, { signal }),
    { enabled: Boolean(selectedClaimId) }
  );

  const claimsData = claimsRes.data || { items: [], total: 0 };
  const commitsData = commitsRes.data || { items: [], total: 0 };
  const auditData = auditRes.data || { items: [], total: 0 };

  const claimChartSegments = useMemo(() => {
    const counts = {};
    claimsData.items.forEach((c) => {
      counts[c.status] = (counts[c.status] || 0) + 1;
    });
    return [
      { label: 'Verified', value: counts.VERIFIED || 0, tone: 'success' },
      { label: 'Partial', value: counts.PARTIALLY_SUPPORTED || 0, tone: 'warning' },
      { label: 'Attested', value: counts.HUMAN_ATTESTED || 0, tone: 'attested' },
      { label: 'Unsupported', value: counts.UNSUPPORTED || 0, tone: 'destructive' },
      { label: 'Expired', value: counts.EXPIRED || 0, tone: 'destructive' },
      { label: 'Contradicted', value: counts.CONTRADICTED || 0, tone: 'critical' },
    ];
  }, [claimsData.items]);

  const groupedCommitments = useMemo(() => {
    const map = {};
    for (const c of commitsData.items) {
      const k = c.commitment_type || 'OTHER';
      map[k] = map[k] || [];
      map[k].push(c);
    }
    return Object.entries(map);
  }, [commitsData.items]);

  const commitmentsByTypeChart = useMemo(
    () =>
      groupedCommitments.map(([k, list]) => ({
        label: formatLabel(k),
        value: list.length,
        tone: 'warning',
      })),
    [groupedCommitments]
  );

  const commitmentsByReviewerChart = useMemo(() => {
    const map = {};
    commitsData.items.forEach((c) => {
      const rv = formatLabel(c.recommended_reviewer || 'legal');
      map[rv] = (map[rv] || 0) + 1;
    });
    return Object.entries(map).map(([label, value]) => ({ label, value, tone: 'primary' }));
  }, [commitsData.items]);

  const auditActionChart = useMemo(() => {
    const map = {};
    auditData.items.forEach((a) => {
      const lbl = formatLabel(a.action);
      map[lbl] = (map[lbl] || 0) + 1;
    });
    return Object.entries(map)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([label, value]) => ({ label, value, tone: 'primary' }));
  }, [auditData.items]);

  const auditTimelineItems = useMemo(
    () =>
      auditData.items.slice(0, 8).map((a) => ({
        id: a.id,
        title: `${formatLabel(a.action)} · ${formatLabel(a.entity_type)}`,
        subtitle: `By ${a.actor} (${formatLabel(a.actor_role)})`,
        dateLabel: new Date(a.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        tone: /FAIL|REJECT|EXPIRED/.test(a.action) ? 'destructive' : /APPROV/.test(a.action) ? 'success' : 'primary',
      })),
    [auditData.items]
  );

  async function assignCommitmentTask(c) {
    if (!isAdmin) return;
    setCreatingTaskId(c.answer_id);
    try {
      await apiRequest('/api/tasks', {
        method: 'POST',
        body: {
          answer_id: c.answer_id,
          task_type: 'COMMITMENT_REVIEW',
          title: `Commitment Review (${formatLabel(c.commitment_type)}): Q${c.question_index}`,
          missing_evidence: c.explanation || c.extracted_statement,
          suggested_owner_dept: c.recommended_reviewer || 'legal',
          priority: c.risk_class === 'CRITICAL' ? 'CRITICAL' : 'HIGH',
        },
      });
      pushToast('Created commitment review task.', 'success');
    } catch (err) {
      pushToast(err.message || 'Could not create task.', 'error');
    } finally {
      setCreatingTaskId('');
    }
  }

  return (
    <PageFrame
      title="Risk Center"
      description="Inspect claim verification verdicts, non-overridable commitment firewalls, and audit logs"
      icon={ShieldAlertIcon}
    >
      <Tabs
        activeTab={tab}
        onChange={setTab}
        tabs={[
          { id: 'claims', label: 'Atomic Claims', count: claimsData.total || undefined },
          { id: 'commitments', label: 'Commitment Firewall', count: commitsData.total || undefined },
          { id: 'audit', label: 'Audit Log', count: auditData.total || undefined },
        ]}
      />

      {/* Claims Tab */}
      {tab === 'claims' && (
        <div className="space-y-4">
          {claimsData.items.length > 0 && (
            <DashboardCard title="Visible Page Claim Breakdown">
              <SegmentedBar segments={claimChartSegments} showTableToggle />
            </DashboardCard>
          )}

          <div className="flex flex-wrap gap-2">
            {['', 'UNSUPPORTED', 'CONTRADICTED', 'EXPIRED', 'PARTIALLY_SUPPORTED', 'HUMAN_ATTESTED', 'VERIFIED'].map((st) => (
              <button
                key={st || 'ALL'}
                type="button"
                onClick={() => {
                  setClaimStatus(st);
                  setClaimOffset(0);
                }}
                className={`px-3 py-1.5 rounded text-xs font-mono border cursor-pointer min-h-[44px] sm:min-h-[32px] ${
                  claimStatus === st
                    ? 'bg-primary border-primary text-primary-foreground'
                    : 'bg-background border-border text-muted-foreground hover:text-foreground'
                }`}
              >
                {st ? formatLabel(st) : 'All Claims'}
              </button>
            ))}
          </div>

          {claimsRes.error && <ErrorPanel message={claimsRes.error} onRetry={claimsRes.refresh} />}
          {claimsRes.loading && !claimsData.items.length && <Skeleton rows={5} />}
          {!claimsRes.loading && !claimsData.items.length && <EmptyState title="No claims match this filter" />}

          <div className="space-y-3 md:hidden">
            {claimsData.items.map((c) => (
              <div key={c.id} className="bg-background border border-border rounded p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-mono font-semibold text-primary">Q{c.question_index}</span>
                  <StatusChip status={c.status} />
                </div>
                <div className="text-sm text-foreground">{c.claim_text}</div>
                <div className="text-xs font-mono text-muted-foreground">
                  {c.doc_title || 'Unmatched'} {c.page_or_section ? `· ${c.page_or_section}` : ''}
                </div>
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
                    className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 text-xs font-mono rounded font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                  >
                    Open Answer
                  </a>
                </div>
              </div>
            ))}
          </div>

          {claimsData.items.length > 0 && (
            <div className="hidden md:block bg-background border border-border rounded-lg overflow-hidden">
              <table className="w-full text-left text-sm">
                <thead className="bg-accent text-xs font-mono uppercase text-muted-foreground border-b border-border">
                  <tr>
                    <th className="px-4 py-3">Question</th>
                    <th className="px-4 py-3">Atomic Claim</th>
                    <th className="px-4 py-3">Verdict</th>
                    <th className="px-4 py-3">Evidence</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {claimsData.items.map((c) => (
                    <tr key={c.id} className="hover:bg-accent/60">
                      <td className="px-4 py-3 text-primary font-mono font-medium whitespace-nowrap">
                        Q{c.question_index}
                      </td>
                      <td className="px-4 py-3 text-foreground max-w-md">{c.claim_text}</td>
                      <td className="px-4 py-3"><StatusChip status={c.status} /></td>
                      <td className="px-4 py-3 text-xs font-mono text-muted-foreground">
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
                          className="inline-flex items-center justify-center min-h-[34px] px-3 py-1.5 text-xs font-mono rounded font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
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

          <PaginationFooter offset={claimOffset} limit={PAGE_SIZE} total={claimsData.total} onChange={setClaimOffset} />
        </div>
      )}

      {/* Commitments Tab */}
      {tab === 'commitments' && (
        <div className="space-y-4">
          {commitsData.items.length > 0 && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <DashboardCard title="Commitments by Category" intent="warning">
                <BarChart data={commitmentsByTypeChart} series={[{ key: 'value', label: 'Flags', tone: 'warning' }]} />
              </DashboardCard>
              <DashboardCard title="Commitments by Reviewer" intent="default">
                <BarChart data={commitmentsByReviewerChart} series={[{ key: 'value', label: 'Flags', tone: 'primary' }]} />
              </DashboardCard>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {['', 'CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((r) => (
              <button
                key={r || 'ALL'}
                type="button"
                onClick={() => {
                  setRiskFilter(r);
                  setCommitOffset(0);
                }}
                className={`px-3 py-1.5 rounded text-xs font-mono border cursor-pointer min-h-[44px] sm:min-h-[32px] ${
                  riskFilter === r
                    ? 'bg-primary border-primary text-primary-foreground'
                    : 'bg-background border-border text-muted-foreground hover:text-foreground'
                }`}
              >
                {r ? formatLabel(r) : 'All Risks'}
              </button>
            ))}
          </div>

          {commitsRes.error && <ErrorPanel message={commitsRes.error} onRetry={commitsRes.refresh} />}
          {commitsRes.loading && !commitsData.items.length && <Skeleton rows={4} />}
          {!commitsRes.loading && !commitsData.items.length && <EmptyState title="No commitment flags match this filter" />}

          {groupedCommitments.map(([type, list]) => (
            <DashboardCard key={type} title={formatLabel(type)} intent="warning" addon={<span className="text-xs font-mono text-muted-foreground">{list.length} items</span>}>
              <div className="space-y-2">
                {list.map((c, idx) => (
                  <div
                    key={`${c.answer_id}-${idx}`}
                    className="bg-accent border border-border rounded p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-mono font-semibold text-primary">Q{c.question_index}</span>
                        <StatusChip status={c.risk_class} />
                        {!c.override_allowed && <StatusChip status="CRITICAL" label="Non-overridable" />}
                      </div>
                      <div className="text-sm text-foreground">{c.extracted_statement}</div>
                      <div className="text-xs font-mono text-muted-foreground">
                        Reviewer: {c.recommended_reviewer} · {c.explanation}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2 shrink-0">
                      {isAdmin && (
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={creatingTaskId === c.answer_id}
                          onClick={() => assignCommitmentTask(c)}
                        >
                          Create Task
                        </Button>
                      )}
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
                        className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 text-xs font-mono rounded font-medium text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
                      >
                        Review
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </DashboardCard>
          ))}

          <PaginationFooter offset={commitOffset} limit={PAGE_SIZE} total={commitsData.total} onChange={setCommitOffset} />
        </div>
      )}

      {/* Audit Log Tab */}
      {tab === 'audit' && (
        <div className="space-y-4">
          {auditData.items.length > 0 && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <DashboardCard title="Activity by Action Type">
                <BarChart data={auditActionChart} series={[{ key: 'value', label: 'Events', tone: 'primary' }]} />
              </DashboardCard>
              <DashboardCard title="Recent Event Timeline">
                <TimelineChart items={auditTimelineItems} />
              </DashboardCard>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {['', 'answer', 'document', 'questionnaire', 'task', 'user'].map((e) => (
              <button
                key={e || 'ALL'}
                type="button"
                onClick={() => {
                  setAuditEntity(e);
                  setAuditOffset(0);
                }}
                className={`px-3 py-1.5 rounded text-xs font-mono border cursor-pointer min-h-[44px] sm:min-h-[32px] ${
                  auditEntity === e
                    ? 'bg-primary border-primary text-primary-foreground'
                    : 'bg-background border-border text-muted-foreground hover:text-foreground'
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
                <div key={a.id} className="bg-background border border-border rounded p-3 text-xs space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-foreground">{formatLabel(a.action)}</span>
                    <span className="font-mono text-muted-foreground">{formatLabel(a.entity_type)}</span>
                  </div>
                  <div className="text-muted-foreground font-mono">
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
                        className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 text-xs font-mono rounded font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                      >
                        Open {formatLabel(a.entity_type)}
                      </a>
                    )}
                  </div>
                  {isOpen && (
                    <div className="bg-accent border border-border rounded p-2.5 space-y-1 text-[11px] font-mono">
                      {rows.length === 0 ? (
                        <div className="text-muted-foreground">No additional metadata recorded.</div>
                      ) : (
                        rows.map(([k, val]) => (
                          <div key={k} className="text-foreground/90 break-words">
                            <span className="text-muted-foreground font-medium">{k}:</span> {val}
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
            <div className="hidden md:block bg-background border border-border rounded-lg overflow-hidden">
              <table className="w-full text-left text-sm">
                <thead className="bg-accent text-xs font-mono uppercase text-muted-foreground border-b border-border">
                  <tr>
                    <th className="px-4 py-3">Timestamp</th>
                    <th className="px-4 py-3">Entity</th>
                    <th className="px-4 py-3">Action</th>
                    <th className="px-4 py-3">Actor</th>
                    <th className="px-4 py-3 text-right">Details &amp; Link</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {auditData.items.map((a) => {
                    const targetRoute = getEntityRoute(a.entity_type, a.entity_id);
                    const isOpen = expandedAuditId === a.id;
                    const rows = formatAuditSummary(a.payload);
                    return (
                      <React.Fragment key={a.id}>
                        <tr className="hover:bg-accent/50">
                          <td className="px-4 py-3 text-xs font-mono text-muted-foreground whitespace-nowrap">
                            {new Date(a.created_at).toLocaleString()}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-muted-foreground">{formatLabel(a.entity_type)}</td>
                          <td className="px-4 py-3 text-foreground font-mono font-medium text-xs">{formatLabel(a.action)}</td>
                          <td className="px-4 py-3 text-xs font-mono text-muted-foreground">
                            {a.actor} ({formatLabel(a.actor_role)})
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                            <Button size="sm" variant="secondary" onClick={() => setExpandedAuditId(isOpen ? '' : a.id)}>
                              {isOpen ? 'Hide' : 'Details'}
                            </Button>
                            {targetRoute && (
                              <a
                                href={toHashHref(targetRoute)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center justify-center min-h-[34px] px-3 py-1.5 text-xs font-mono rounded font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                              >
                                Open
                              </a>
                            )}
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="bg-accent/60">
                            <td colSpan={5} className="px-4 py-3 text-xs font-mono">
                              <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-border mb-2">
                                <span className="font-semibold text-foreground">
                                  Change Details · {formatLabel(a.entity_type)} ({a.entity_id})
                                </span>
                                {targetRoute && (
                                  <a
                                    href={toHashHref(targetRoute)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center justify-center min-h-[34px] px-3 py-1.5 text-xs rounded font-medium text-primary hover:underline"
                                  >
                                    Go to {formatLabel(a.entity_type)}
                                  </a>
                                )}
                              </div>
                              {rows.length === 0 ? (
                                <div className="text-muted-foreground">No additional metadata recorded.</div>
                              ) : (
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
                                  {rows.map(([k, val]) => (
                                    <div key={k} className="text-foreground/90 break-words">
                                      <span className="text-muted-foreground font-medium">{k}:</span> {val}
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

          <PaginationFooter offset={auditOffset} limit={PAGE_SIZE} total={auditData.total} onChange={setAuditOffset} />
        </div>
      )}

      {/* Claim Evidence Drawer */}
      <Drawer open={Boolean(selectedClaimId)} onClose={() => setSelectedClaimId('')} title="Claim Evidence Detail" side="right">
        {claimDetailRes.loading && <Skeleton rows={3} />}
        {claimDetailRes.data?.claim && (
          <div className="space-y-4 text-xs">
            <div className="space-y-1.5">
              <div className="text-muted-foreground font-mono uppercase font-semibold">Claim</div>
              <div className="text-sm text-foreground">{claimDetailRes.data.claim.claim_text}</div>
              <StatusChip status={claimDetailRes.data.claim.status} />
            </div>
            {claimDetailRes.data.claim.rationale && (
              <div className="space-y-1">
                <div className="text-muted-foreground font-mono uppercase font-semibold">Why this verdict</div>
                <div className="text-foreground/90">{claimDetailRes.data.claim.rationale}</div>
              </div>
            )}
            <div className="bg-accent border border-border rounded p-3 space-y-1">
              <div className="text-primary font-mono font-semibold">
                {claimDetailRes.data.claim.doc_title || 'No source document'} ·{' '}
                {claimDetailRes.data.claim.page_or_section || '—'}
              </div>
              <div className="text-foreground/90 whitespace-pre-wrap prose-measure text-sm pt-1">
                {claimDetailRes.data.claim.passage_text || 'No passage text recorded.'}
              </div>
            </div>
          </div>
        )}
      </Drawer>
    </PageFrame>
  );
}

function PaginationFooter({ offset, limit, total, onChange }) {
  if (!total || total <= limit) return null;
  const page = Math.floor(offset / limit) + 1;
  const pages = Math.ceil(total / limit);
  return (
    <div className="flex items-center justify-between text-xs font-mono text-muted-foreground pt-1">
      <span>
        Showing {offset + 1}–{Math.min(offset + limit, total)} of {total}
      </span>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>
          Previous
        </Button>
        <span className="self-center px-2">Page {page} / {pages}</span>
        <Button size="sm" variant="secondary" disabled={offset + limit >= total} onClick={() => onChange(offset + limit)}>
          Next
        </Button>
      </div>
    </div>
  );
}

export default RiskCenterPage;
