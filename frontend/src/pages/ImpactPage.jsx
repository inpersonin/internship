import React, { useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { invalidateResourceKey, prefetchResource, useResource } from '../hooks/useResource.js';
import { PageFrame } from '../components/Layout.jsx';
import {
  Badge,
  Button,
  DashboardCard,
  EmptyState,
  ErrorPanel,
  GitBranchIcon,
  ProgressBar,
  RefreshIcon,
  StatusChip,
  formatLabel,
} from '../components/ui.jsx';
import { FlowMap, SegmentedBar } from '../components/charts/index.js';

export function ImpactPage({ user, pushToast, onUnsavedSimChange }) {
  const [selectedDocId, setSelectedDocId] = useState('');
  const [versionFile, setVersionFile] = useState(null);
  const [uploadingVersion, setUploadingVersion] = useState(false);
  const [versionJobId, setVersionJobId] = useState('');
  const [observedResult, setObservedResult] = useState(null);

  const [hypothetical, setHypothetical] = useState('');
  const [simQId, setSimQId] = useState('');
  const [simulating, setSimulating] = useState(false);
  const [simResult, setSimResult] = useState(null);
  const [simSavedId, setSimSavedId] = useState('');
  const [savingSim, setSavingSim] = useState(false);
  const [deletingSimId, setDeletingSimId] = useState('');

  const docsRes = useResource('documents', (signal) => apiRequest('/api/documents', { signal }));
  const qRes = useResource('questionnaires', (signal) => apiRequest('/api/questionnaires', { signal }));
  const savedSimsRes = useResource('impact:simulations', (signal) =>
    apiRequest('/api/impact/simulations', { signal })
  );

  const versionJobRes = useResource(
    versionJobId ? `job:${versionJobId}` : null,
    (signal) => apiRequest(`/api/jobs/${versionJobId}`, { signal }),
    { enabled: Boolean(versionJobId), pollMs: 1500 }
  );

  const docs = useMemo(() => (Array.isArray(docsRes.data) ? docsRes.data : []), [docsRes.data]);
  const questionnaires = useMemo(() => (Array.isArray(qRes.data) ? qRes.data : []), [qRes.data]);
  const savedSims = useMemo(
    () => (Array.isArray(savedSimsRes.data) ? savedSimsRes.data : []),
    [savedSimsRes.data]
  );

  useEffect(() => {
    return () => {
      if (onUnsavedSimChange) onUnsavedSimChange(null);
    };
  }, [onUnsavedSimChange]);

  const activeDocId = selectedDocId || docs[0]?.id || '';
  const job = versionJobRes.data;

  useEffect(() => {
    if (!versionJobId || !job) return;
    if (job.status === 'done' || job.status === 'failed') {
      if (job.status === 'done') {
        setObservedResult({ ...(job.counts || {}), docTitle: job.current_label });
        pushToast('Policy diff computed and stale answers flagged.', 'success');
      } else {
        pushToast(job.error || 'Version diff failed.', 'error');
      }
      setVersionJobId('');
      docsRes.refresh();
    }
  }, [versionJobId, job?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleVersionUpload(e) {
    e.preventDefault();
    if (!activeDocId || !versionFile) {
      pushToast('Select a target document and upload a new version file.', 'error');
      return;
    }
    setUploadingVersion(true);
    setObservedResult(null);
    try {
      const fd = new FormData();
      fd.append('file', versionFile);
      const res = await apiRequest(`/api/documents/${activeDocId}/versions`, {
        method: 'POST',
        body: fd,
        isForm: true,
      });
      setVersionFile(null);
      setVersionJobId(res.job_id);
      pushToast(`Queued v${res.version_number} diff analysis.`, 'info');
    } catch (err) {
      pushToast(err.message || 'Version upload failed.', 'error');
    } finally {
      setUploadingVersion(false);
    }
  }

  async function runSimulation(e) {
    e.preventDefault();
    if (hypothetical.trim().length < 5) {
      pushToast('Describe the hypothetical change (at least 5 characters).', 'error');
      return;
    }
    setSimulating(true);
    try {
      const res = await apiRequest('/api/impact/simulate', {
        method: 'POST',
        body: {
          hypothetical_change: hypothetical.trim(),
          questionnaire_doc_id: simQId || null,
        },
      });
      setSimResult(res);
      setSimSavedId('');
      if (onUnsavedSimChange) {
        onUnsavedSimChange({
          hypothetical_change: hypothetical.trim(),
          questionnaire_doc_id: simQId || null,
          result: res,
        });
      }
    } catch (err) {
      pushToast(err.message || 'Simulation failed.', 'error');
    } finally {
      setSimulating(false);
    }
  }

  async function handleSaveSimulation() {
    if (!simResult) return;
    setSavingSim(true);
    try {
      const saved = await apiRequest('/api/impact/simulations', {
        method: 'POST',
        body: {
          hypothetical_change: hypothetical.trim() || simResult.hypothetical_change || 'What-If Simulation',
          questionnaire_doc_id: simQId || null,
          result: simResult,
        },
      });
      setSimSavedId(saved.id);
      if (onUnsavedSimChange) onUnsavedSimChange(null);
      invalidateResourceKey('impact:simulations');
      savedSimsRes.refresh();
      pushToast('Simulation saved.', 'success');
    } catch (err) {
      pushToast(err.message || 'Could not save simulation.', 'error');
    } finally {
      setSavingSim(false);
    }
  }

  function handleLoadSimulation(s) {
    setHypothetical(s.hypothetical_change || '');
    setSimQId(s.questionnaire_doc_id || '');
    setSimResult(s.result || null);
    setSimSavedId(s.id);
    if (onUnsavedSimChange) onUnsavedSimChange(null);
    pushToast('Loaded saved simulation.', 'info');
  }

  async function handleDeleteSimulation(simId) {
    setDeletingSimId(simId);
    try {
      await apiRequest(`/api/impact/simulations/${simId}`, { method: 'DELETE' });
      if (simSavedId === simId) setSimSavedId('');
      invalidateResourceKey('impact:simulations');
      savedSimsRes.refresh();
      pushToast('Saved simulation removed.', 'success');
    } catch (err) {
      pushToast(err.message || 'Could not delete simulation.', 'error');
    } finally {
      setDeletingSimId('');
    }
  }

  const topBand = (
    <>
      {/* 1. Observed Policy Version Upload */}
      <DashboardCard title="1. Upload Updated Policy Version" intent="default" addon={<StatusChip status="OBSERVED" />}>
        <form onSubmit={handleVersionUpload} className="space-y-4">
          <div className="text-xs font-mono text-muted-foreground">
            Creates a new version, computes passage diffs, and marks impacted approved answers as stale while preserving immutable historical approvals.
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-mono text-muted-foreground mb-1" htmlFor="imp-doc">
                Target Policy Document
              </label>
              <select
                id="imp-doc"
                value={activeDocId}
                onChange={(e) => setSelectedDocId(e.target.value)}
                className="w-full rounded bg-muted border border-border px-3 py-2 text-sm font-mono text-foreground min-h-[44px]"
              >
                {docs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title} (v{d.version_number})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-mono text-muted-foreground mb-1" htmlFor="imp-file">
                Updated File (.txt, .pdf, .docx, .csv)
              </label>
              <input
                id="imp-file"
                type="file"
                accept=".txt,.pdf,.docx,.csv"
                onChange={(e) => setVersionFile(e.target.files?.[0] || null)}
                className="block w-full text-xs font-mono text-foreground file:mr-3 file:py-2 file:px-3 file:rounded file:border file:border-border file:bg-secondary file:text-foreground hover:file:bg-accent"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <Button type="submit" loading={uploadingVersion} disabled={!activeDocId || !versionFile}>
              Upload New Version &amp; Compute Impact
            </Button>
          </div>

          {versionJobId && job && (
            <ProgressBar
              value={job.done}
              total={job.total || 1}
              label={`Processing version diff: ${job.current_label || ''}`}
              rightLabel={`${job.done}/${job.total || 1}`}
            />
          )}

          {observedResult && (
            <div className="bg-accent border border-primary/50 rounded p-3.5 text-xs space-y-2.5">
              <div className="font-mono font-semibold text-foreground">Observed Version Impact Summary</div>
              <SegmentedBar
                ariaLabel="Observed passage impact"
                segments={[
                  { label: 'Added Passages', value: observedResult.added_passages ?? 0, tone: 'success' },
                  { label: 'Modified Passages', value: observedResult.modified_passages ?? 0, tone: 'warning' },
                  { label: 'Removed Passages', value: observedResult.removed_passages ?? 0, tone: 'destructive' },
                  { label: 'Stale Answers', value: observedResult.stale_answers_flagged ?? 0, tone: 'critical' },
                ]}
              />
            </div>
          )}
        </form>
      </DashboardCard>

      {/* 2. What-If Change Simulator Controls */}
      <DashboardCard title="2. What-If Change Simulator" intent="default" addon={<StatusChip status="SIMULATED" />}>
        <form onSubmit={runSimulation} className="space-y-4">
          <div className="text-xs font-mono text-muted-foreground">
            Models downstream risk before making changes. Never modifies stored answers or approvals.
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="md:col-span-2">
              <label className="block text-xs font-mono text-muted-foreground mb-1" htmlFor="sim-input">
                Hypothetical Change Scenario
              </label>
              <input
                id="sim-input"
                type="text"
                value={hypothetical}
                onChange={(e) => setHypothetical(e.target.value)}
                placeholder="e.g., Hosting moves from Mumbai to Frankfurt"
                className="w-full rounded bg-muted border border-border px-3 py-2 text-sm text-foreground min-h-[44px]"
              />
            </div>
            <div>
              <label className="block text-xs font-mono text-muted-foreground mb-1" htmlFor="sim-q">
                Scope to Questionnaire
              </label>
              <select
                id="sim-q"
                value={simQId}
                onChange={(e) => setSimQId(e.target.value)}
                className="w-full rounded bg-muted border border-border px-3 py-2 text-sm font-mono text-foreground min-h-[44px]"
              >
                <option value="">All Questionnaires</option>
                {questionnaires.map((q) => (
                  <option key={q.id} value={q.id}>{q.title}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              {[
                'Hosting moves from Mumbai to Frankfurt',
                'Key rotation changes from 90 days to 365 days',
                'ISO 27001 certification lapses without renewal',
              ].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setHypothetical(preset)}
                  className="text-xs font-mono px-2.5 py-1 rounded bg-accent hover:bg-secondary text-muted-foreground hover:text-foreground border border-border cursor-pointer"
                >
                  {preset}
                </button>
              ))}
            </div>
            <Button type="submit" loading={simulating} disabled={hypothetical.trim().length < 5}>
              Run Simulation
            </Button>
          </div>
        </form>
      </DashboardCard>
    </>
  );

  return (
    <PageFrame
      title="Change Impact"
      description="Track observed policy updates that stale approvals and simulate hypothetical changes"
      icon={GitBranchIcon}
      topBand={topBand}
    >
      {/* Full-Width Simulation Results Below Top Band */}
      {simResult && (
        <DashboardCard
          title="Simulation Impact Results"
          intent="default"
          addon={<StatusChip status="SIMULATED" />}
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono text-foreground/90">{simResult.notice}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {simSavedId ? (
                  <Badge variant="success">Saved</Badge>
                ) : (
                  <Button type="button" size="sm" variant="secondary" loading={savingSim} onClick={handleSaveSimulation}>
                    Save Simulation
                  </Button>
                )}
              </div>
            </div>

            <SegmentedBar
              ariaLabel="Simulated impact breakdown"
              showTableToggle
              segments={[
                { label: 'Approved At Risk', value: simResult.approved_at_risk_count ?? 0, tone: 'critical' },
                { label: 'Affected Answers', value: simResult.affected_answers_count ?? 0, tone: 'destructive' },
                { label: 'Unaffected Answers', value: simResult.unaffected_answers_count ?? 0, tone: 'success' },
                { label: 'Evidence Passages', value: simResult.affected_evidence_count ?? 0, tone: 'primary' },
              ]}
            />

            {/* 3-Column Bezier FlowMap Lineage */}
            <div className="pt-2 border-t border-border space-y-2">
              <div className="text-xs font-mono font-semibold uppercase text-muted-foreground">
                Dependency Lineage Flow (Evidence → Claims → Answers)
              </div>
              <FlowMap
                evidence={simResult.affected_evidence || []}
                answers={simResult.affected_answers || []}
              />
            </div>

            {simResult.affected_evidence?.length > 0 && (
              <details className="bg-card border border-border rounded p-3 text-xs">
                <summary className="cursor-pointer font-mono font-semibold text-foreground">
                  Impacted KB Evidence Passages ({simResult.affected_evidence.length})
                </summary>
                <div className="mt-2 space-y-2">
                  {simResult.affected_evidence.slice(0, 8).map((ev) => (
                    <div key={ev.passage_id} className="border-t border-border pt-2">
                      <div className="font-mono font-medium text-primary">
                        {ev.doc_title} · {ev.page_or_section}
                      </div>
                      <div className="text-muted-foreground">{ev.snippet}...</div>
                    </div>
                  ))}
                </div>
              </details>
            )}

            {simResult.affected_answers?.length > 0 && (
              <div className="space-y-2.5">
                <div className="text-xs font-mono font-semibold uppercase text-muted-foreground">
                  Projected Impacted Answers — Before vs. Simulated
                </div>
                {simResult.affected_answers.map((a) => (
                  <div key={a.answer_id} className="bg-card border border-border rounded p-3.5 space-y-2 text-xs">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 flex-1 min-w-0">
                        <div>
                          <span className="font-mono font-semibold text-primary mr-2">Q{a.question_index}</span>
                          <span className="text-foreground font-medium">{a.question_text}</span>
                        </div>
                        {a.reason && (
                          <div className="text-foreground/85">
                            <span className="text-warning font-mono font-medium">Why affected:</span> {a.reason}
                          </div>
                        )}
                        {a.difference_from_original && (
                          <div className="text-muted-foreground">
                            <span className="text-primary font-mono font-medium">Difference vs original:</span>{' '}
                            {a.difference_from_original}
                          </div>
                        )}
                        {a.dependent_claims?.length > 0 && (
                          <div className="text-muted-foreground pt-0.5 font-mono">
                            Impacted claims: {a.dependent_claims.map((c) => `"${c.claim_text.slice(0, 70)}"`).join('; ')}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-col items-end gap-1.5 shrink-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusChip status={a.current_status || a.answer_status} label={`Was: ${formatLabel(a.current_status || a.answer_status)}`} />
                          <span className="text-muted-foreground">→</span>
                          <StatusChip status={a.projected_status || 'REVALIDATION_REQUIRED'} />
                          {a.projected_risk && <StatusChip status={a.projected_risk} />}
                        </div>
                        <a
                          href={`#/review/${a.answer_id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          onMouseEnter={() => {
                            if (user?.org_id && a.answer_id) {
                              prefetchResource(`answer-detail:${user.org_id}:${a.answer_id}`, () =>
                                apiRequest(`/api/answers/${a.answer_id}`)
                              );
                            }
                          }}
                          className="inline-flex items-center justify-center min-h-[34px] px-3 py-1.5 text-xs font-mono rounded font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                        >
                          Open Question
                        </a>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </DashboardCard>
      )}

      {/* 3. Saved What-If Simulations */}
      <DashboardCard
        title="3. Saved What-If Simulations"
        addon={
          <Button variant="secondary" size="sm" onClick={savedSimsRes.refresh} loading={savedSimsRes.validating}>
            <RefreshIcon className="size-3.5" />
            <span>Refresh</span>
          </Button>
        }
      >
        {savedSims.length === 0 ? (
          <EmptyState
            title="No saved simulations yet"
            description="Run a simulation above and click Save Simulation, or confirm saving when navigating to another page."
          />
        ) : (
          <div className="space-y-2">
            {savedSims.map((s) => (
              <div
                key={s.id}
                className={`bg-accent border rounded p-3 flex flex-wrap items-center justify-between gap-3 text-xs ${
                  simSavedId === s.id ? 'border-primary' : 'border-border'
                }`}
              >
                <div className="space-y-0.5 min-w-0 flex-1">
                  <div className="font-semibold text-foreground truncate">{s.hypothetical_change}</div>
                  <div className="font-mono text-muted-foreground">
                    Affected: {s.result?.affected_answers_count ?? 0} · Approved at risk:{' '}
                    {s.result?.approved_at_risk_count ?? 0} · Saved{' '}
                    {s.created_at ? new Date(s.created_at).toLocaleString() : '—'}
                  </div>
                </div>
                <div className="flex gap-2 shrink-0">
                  <Button type="button" size="sm" variant="secondary" onClick={() => handleLoadSimulation(s)}>
                    Load
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    loading={deletingSimId === s.id}
                    onClick={() => handleDeleteSimulation(s.id)}
                  >
                    Delete
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </DashboardCard>

      {docsRes.error && <ErrorPanel message={docsRes.error} onRetry={docsRes.refresh} />}
    </PageFrame>
  );
}

export default ImpactPage;
