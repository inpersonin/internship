import React, { useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { useResource } from '../hooks/useResource.js';
import {
  Button,
  ErrorPanel,
  ProgressBar,
  StatusChip,
  formatLabel,
} from '../components/ui.jsx';

export function ImpactPage({ navigate, pushToast }) {
  const [selectedDocId, setSelectedDocId] = useState('');
  const [versionFile, setVersionFile] = useState(null);
  const [uploadingVersion, setUploadingVersion] = useState(false);
  const [versionJobId, setVersionJobId] = useState('');
  const [observedResult, setObservedResult] = useState(null);

  const [hypothetical, setHypothetical] = useState('');
  const [simQId, setSimQId] = useState('');
  const [simulating, setSimulating] = useState(false);
  const [simResult, setSimResult] = useState(null);

  const docsRes = useResource('documents', (signal) => apiRequest('/api/documents', { signal }));
  const qRes = useResource('questionnaires', (signal) => apiRequest('/api/questionnaires', { signal }));

  const versionJobRes = useResource(
    versionJobId ? `job:${versionJobId}` : null,
    (signal) => apiRequest(`/api/jobs/${versionJobId}`, { signal }),
    { enabled: Boolean(versionJobId), pollMs: 1500 }
  );

  const docs = useMemo(() => (Array.isArray(docsRes.data) ? docsRes.data : []), [docsRes.data]);
  const questionnaires = useMemo(() => (Array.isArray(qRes.data) ? qRes.data : []), [qRes.data]);

  const activeDocId = selectedDocId || docs[0]?.id || '';
  const job = versionJobRes.data;

  useEffect(() => {
    if (!versionJobId || !job) return;
    if (job.status === 'done' || job.status === 'failed') {
      if (job.status === 'done') {
        setObservedResult({
          ...(job.counts || {}),
          docTitle: job.current_label,
        });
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
    } catch (err) {
      pushToast(err.message || 'Simulation failed.', 'error');
    } finally {
      setSimulating(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-white">Change Impact Analysis</h1>
        <p className="text-xs text-slate-400">
          Compare observed policy updates that stale existing approvals against read-only what-if simulations.
        </p>
      </div>

      {/* Observed Policy Version Upload */}
      <form
        onSubmit={handleVersionUpload}
        className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-semibold text-white">1. Upload Updated Policy Version</div>
            <div className="text-xs text-slate-400">
              Creates a new version, computes passage diffs, and marks impacted approved answers as stale.
            </div>
          </div>
          <StatusChip status="OBSERVED" />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1" htmlFor="imp-doc">
              Target Policy Document
            </label>
            <select
              id="imp-doc"
              value={activeDocId}
              onChange={(e) => setSelectedDocId(e.target.value)}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white min-h-[44px]"
            >
              {docs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title} (v{d.version_number})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1" htmlFor="imp-file">
              Updated File (.txt, .pdf, .docx, .csv)
            </label>
            <input
              id="imp-file"
              type="file"
              accept=".txt,.pdf,.docx,.csv"
              onChange={(e) => setVersionFile(e.target.files?.[0] || null)}
              className="block w-full text-xs text-slate-300 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:bg-slate-800 file:text-slate-100 hover:file:bg-slate-700"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <Button type="submit" loading={uploadingVersion} disabled={!activeDocId || !versionFile}>
            Upload New Version & Compute Impact
          </Button>
        </div>

        {versionJobId && job && (
          <ProgressBar
            value={job.done}
            total={job.total || 1}
            label={`Analyzing ${job.current_label || 'new version'}...`}
          />
        )}

        {observedResult && (
          <div className="bg-slate-950 border border-blue-800/70 rounded-xl p-4 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-white">Observed Diff Summary</span>
              <StatusChip status="OBSERVED" />
            </div>
            <div className="text-slate-300">
              Affected answers invalidated:{' '}
              <span className="font-semibold text-red-300">{observedResult.affected_answers_count ?? 0}</span>
            </div>
            {observedResult.diff && (
              <div className="text-slate-400">
                Passages added: {observedResult.diff.added?.length ?? 0} · removed:{' '}
                {observedResult.diff.removed?.length ?? 0} · modified:{' '}
                {observedResult.diff.modified?.length ?? 0}
              </div>
            )}
            <Button size="sm" variant="secondary" onClick={() => navigate('#/review')}>
              Review Stale Answers
            </Button>
          </div>
        )}
      </form>

      {/* What-If Simulator */}
      <form
        onSubmit={runSimulation}
        className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-semibold text-white">2. What-If Change Simulator</div>
            <div className="text-xs text-slate-400">
              Read-only impact projection across current approved answers. Never modifies database approvals.
            </div>
          </div>
          <StatusChip status="SIMULATED" />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-300 mb-1" htmlFor="sim-text">
              Hypothetical Policy / Infrastructure Change
            </label>
            <input
              id="sim-text"
              type="text"
              value={hypothetical}
              onChange={(e) => setHypothetical(e.target.value)}
              placeholder="e.g., Hosting moves from Mumbai to Frankfurt and AES key rotation drops to 180 days"
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white min-h-[44px]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1" htmlFor="sim-q">
              Questionnaire Scope
            </label>
            <select
              id="sim-q"
              value={simQId}
              onChange={(e) => setSimQId(e.target.value)}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white min-h-[44px]"
            >
              <option value="">All Questionnaires</option>
              {questionnaires.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.title}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex justify-end">
          <Button type="submit" loading={simulating}>
            Run Simulation
          </Button>
        </div>

        {simResult && (
          <div className="bg-slate-950 border border-blue-800/70 rounded-xl p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <StatusChip status="SIMULATED" />
                <span className="text-xs text-blue-200">{simResult.notice}</span>
              </div>
              <div className="flex flex-wrap gap-3 text-xs text-slate-300">
                <span>Affected: <strong>{simResult.affected_answers_count}</strong></span>
                <span>Unaffected: <strong>{simResult.unaffected_answers_count}</strong></span>
                <span>Approved At Risk: <strong className="text-red-300">{simResult.approved_at_risk_count ?? 0}</strong></span>
                <span>Evidence Passages: <strong>{simResult.affected_evidence_count ?? 0}</strong></span>
              </div>
            </div>

            {simResult.affected_evidence?.length > 0 && (
              <details className="bg-slate-900/80 border border-slate-800 rounded-lg p-3 text-xs">
                <summary className="cursor-pointer font-semibold text-slate-200">
                  Impacted KB Evidence Passages ({simResult.affected_evidence.length})
                </summary>
                <div className="mt-2 space-y-2">
                  {simResult.affected_evidence.slice(0, 8).map((ev) => (
                    <div key={ev.passage_id} className="border-t border-slate-800 pt-2">
                      <div className="font-medium text-blue-300">
                        {ev.doc_title} · {ev.page_or_section}
                      </div>
                      <div className="text-slate-400">{ev.snippet}...</div>
                    </div>
                  ))}
                </div>
              </details>
            )}

            {simResult.affected_answers?.length > 0 && (
              <div className="space-y-2.5">
                <div className="text-xs font-semibold uppercase text-slate-400">
                  Projected Impacted Answers — Before vs. Simulated
                </div>
                {simResult.affected_answers.map((a) => (
                  <div
                    key={a.answer_id}
                    className="bg-slate-900 border border-slate-800 rounded-lg p-3.5 space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 flex-1 min-w-0">
                        <div>
                          <span className="font-semibold text-blue-400 mr-2">Q{a.question_index}</span>
                          <span className="text-slate-100 font-medium">{a.question_text}</span>
                        </div>
                        {a.reason && (
                          <div className="text-slate-300">
                            <span className="text-amber-300 font-medium">Why affected:</span> {a.reason}
                          </div>
                        )}
                        {a.difference_from_original && (
                          <div className="text-slate-400">
                            <span className="text-blue-300 font-medium">Difference vs original:</span>{' '}
                            {a.difference_from_original}
                          </div>
                        )}
                        {a.dependent_claims?.length > 0 && (
                          <div className="text-slate-400 pt-0.5">
                            Impacted claims: {a.dependent_claims.map((c) => `"${c.claim_text.slice(0, 70)}"`).join('; ')}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-col items-end gap-1.5 shrink-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusChip status={a.current_status || a.answer_status} label={`Was: ${formatLabel(a.current_status || a.answer_status)}`} />
                          <span className="text-slate-500">→</span>
                          <StatusChip status={a.projected_status || 'REVALIDATION_REQUIRED'} />
                          {a.projected_risk && <StatusChip status={a.projected_risk} />}
                        </div>
                        <Button size="sm" variant="ghost" onClick={() => navigate(`/review/${a.answer_id}`)}>
                          Open Question →
                        </Button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </form>

      {docsRes.error && <ErrorPanel message={docsRes.error} onRetry={docsRes.refresh} />}
    </div>
  );
}
