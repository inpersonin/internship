import React, { useEffect, useState } from 'react';
import { apiRequest } from './api.js';
import WorkspacePanel, { badgeClass } from './components/WorkspacePanel.jsx';
import { ChangeImpactPanel, ClaimExplorerPanel } from './components/ImpactAndExplorer.jsx';

const PAGES = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'knowledge', label: 'Knowledge Center' },
  { id: 'workspace', label: 'Questionnaire Workspace' },
  { id: 'claims', label: 'Claim Explorer' },
  { id: 'commitments', label: 'Commitment Risk' },
  { id: 'impact', label: 'Change Impact' },
  { id: 'gaps', label: 'Knowledge Gaps' },
  { id: 'audit', label: 'Audit & Export' },
];

export default function App() {
  // Simple state-based page switching (no router library)
  const [page, setPage] = useState('dashboard');
  const [session, setSession] = useState({
    orgId: 'clouddesk',
    role: 'admin',
    userName: 'Priya Nair',
  });

  const [health, setHealth] = useState(null);
  const [dashboard, setDashboard] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [questionnaires, setQuestionnaires] = useState([]);
  const [selectedQId, setSelectedQId] = useState('');
  const [answers, setAnswers] = useState([]);
  const [claims, setClaims] = useState([]);
  const [commitments, setCommitments] = useState([]);
  const [tasks, setTasks] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);

  const [statusFilter, setStatusFilter] = useState('');
  const [detailMode, setDetailMode] = useState('concise');
  const [running, setRunning] = useState(false);

  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Upload & metadata edit states
  const [kbFile, setKbFile] = useState(null);
  const [kbCategory, setKbCategory] = useState('policy');
  const [qFile, setQFile] = useState(null);
  const [editingDoc, setEditingDoc] = useState(null);
  const [metaForm, setMetaForm] = useState({
    effective_date: '',
    expiry_date: '',
    validity_period: '',
    scope_tag: '',
  });
  const [taskOwners, setTaskOwners] = useState({});

  async function refreshAll() {
    setError('');
    try {
      const [h, d, docs, qs, cl, comm, tks, logs] = await Promise.all([
        apiRequest('/api/health', { session }),
        apiRequest('/api/dashboard', { session }),
        apiRequest('/api/documents', { session }),
        apiRequest('/api/questionnaires', { session }),
        apiRequest('/api/claims', { session }),
        apiRequest('/api/commitments', { session }),
        apiRequest('/api/tasks', { session }),
        apiRequest('/api/audit-log?limit=100', { session }),
      ]);
      setHealth(h);
      setDashboard(d);
      setDocuments(docs);
      setQuestionnaires(qs);
      setClaims(cl);
      setCommitments(comm);
      setTasks(tks);
      setAuditLogs(logs);
      if (qs.length === 0) {
        setSelectedQId('');
      } else if (!qs.some((q) => q.id === selectedQId)) {
        setSelectedQId(qs[0].id);
      }
    } catch (err) {
      setError(err.message);
    }
  }

  async function loadAnswers(qId = selectedQId, filter = statusFilter) {
    if (!qId) {
      setAnswers([]);
      return;
    }
    try {
      const qs = filter ? `?status_filter=${encodeURIComponent(filter)}` : '';
      const data = await apiRequest(`/api/questionnaires/${qId}/answers${qs}`, { session });
      setAnswers(data);
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    refreshAll();
  }, [session.orgId, session.role]);

  useEffect(() => {
    if (selectedQId) {
      loadAnswers(selectedQId, statusFilter);
    }
  }, [selectedQId, statusFilter, session.orgId]);

  async function handleKbUpload(e) {
    e.preventDefault();
    if (!kbFile) return;
    setError('');
    setNotice('');
    try {
      const fd = new FormData();
      fd.append('file', kbFile);
      fd.append('category', kbCategory);
      const res = await apiRequest('/api/documents', {
        method: 'POST',
        body: fd,
        session,
        isForm: true,
      });
      setNotice(
        `Uploaded & embedded "${res.title}" (${res.passage_count} passages${
          res.injection_warnings ? `, ${res.injection_warnings} injection warning(s) flagged` : ''
        }).`
      );
      setKbFile(null);
      await refreshAll();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleQuestionnaireUpload(e) {
    e.preventDefault();
    if (!qFile) return;
    setError('');
    setNotice('');
    try {
      const fd = new FormData();
      fd.append('file', qFile);
      const res = await apiRequest('/api/questionnaires', {
        method: 'POST',
        body: fd,
        session,
        isForm: true,
      });
      setNotice(`Parsed "${res.title}" (${res.questions_parsed} questions preserved with cell map).`);
      setQFile(null);
      setSelectedQId(res.questionnaire_doc_id);
      await refreshAll();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleRunPipeline() {
    if (!selectedQId) return;
    setRunning(true);
    setError('');
    setNotice('Running verification pipeline in batches of 5 questions...');
    try {
      const batchSize = 5;
      let offset = 0;
      let totalProcessed = 0;
      let totalDrafted = 0;
      let totalInsufficient = 0;
      let totalHighRisk = 0;
      let totalApiCalls = 0;
      let totalCacheHits = 0;
      let totalQuestions = null;

      while (totalQuestions === null || offset < totalQuestions) {
        const res = await apiRequest(
          `/api/questionnaires/${selectedQId}/run?detail_mode=${detailMode}&limit=${batchSize}&offset=${offset}`,
          { method: 'POST', session }
        );
        totalQuestions = res.total_questions ?? totalProcessed;
        totalProcessed += res.processed;
        totalDrafted += res.drafted;
        totalInsufficient += res.insufficient_evidence;
        totalHighRisk += res.high_or_critical_risk;
        totalApiCalls += res.llm_api_calls;
        totalCacheHits += res.llm_cache_hits;
        offset += batchSize;
        setNotice(
          `Processed ${Math.min(totalProcessed, totalQuestions)}/${totalQuestions} Qs...`
        );
        if (res.processed === 0) break;
      }

      setNotice(
        `Processed ${totalProcessed} Qs: ${totalDrafted} drafted, ${totalInsufficient} INSUFFICIENT_EVIDENCE, ${totalHighRisk} HIGH/CRITICAL risk (API calls: ${totalApiCalls}, cache hits: ${totalCacheHits}).`
      );
      await refreshAll();
      await loadAnswers(selectedQId, statusFilter);
    } catch (err) {
      setError(err.message);
    } finally {
      setRunning(false);
    }
  }

  async function handleSaveMetadata(e) {
    e.preventDefault();
    if (!editingDoc) return;
    setError('');
    try {
      const payload = {};
      if (metaForm.effective_date) payload.effective_date = metaForm.effective_date;
      if (metaForm.expiry_date) payload.expiry_date = metaForm.expiry_date;
      if (metaForm.validity_period) payload.validity_period = metaForm.validity_period;
      if (metaForm.scope_tag) payload.scope_tag = metaForm.scope_tag;
      await apiRequest(`/api/documents/${editingDoc.id}/metadata`, {
        method: 'PATCH',
        body: payload,
        session,
      });
      setNotice(`Updated verified metadata for "${editingDoc.title}".`);
      setEditingDoc(null);
      await refreshAll();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleTaskUpdate(taskId, updates) {
    setError('');
    try {
      await apiRequest(`/api/tasks/${taskId}`, {
        method: 'PATCH',
        body: updates,
        session,
      });
      setNotice('Updated task assignment/status.');
      await refreshAll();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleExportExcel(qDoc) {
    setError('');
    try {
      const blob = await apiRequest(`/api/questionnaires/${qDoc.id}/export/excel`, {
        method: 'POST',
        session,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `filled_${qDoc.filename}`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice(`Exported format-preserving workbook: filled_${qDoc.filename}`);
      await refreshAll();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleExportCsvReport(qDoc) {
    setError('');
    try {
      const blob = await apiRequest(`/api/questionnaires/${qDoc.id}/export/audit-report`, {
        method: 'GET',
        session,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `proofguard_audit_report_${qDoc.id.slice(0, 8)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice('Downloaded CSV claim-verification & approval lineage report.');
    } catch (err) {
      setError(err.message);
    }
  }

  const metrics = dashboard?.metrics || {};
  const riskDist = metrics.risk_distribution || { LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 };
  const riskTotal = Math.max(1, riskDist.LOW + riskDist.MEDIUM + riskDist.HIGH + riskDist.CRITICAL);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex">
      {/* Sidebar */}
      <aside className="w-64 bg-slate-900 border-r border-slate-800 flex flex-col justify-between p-4 shrink-0">
        <div>
          <div className="mb-6">
            <div className="text-xs uppercase tracking-widest text-blue-400 font-semibold">
              Evidence-First RFP Agent
            </div>
            <h1 className="text-xl font-bold text-white mt-0.5">ProofGuard AI</h1>
            <p className="text-xs text-slate-400 mt-1">
              Never confuse a plausible answer with a verified answer.
            </p>
          </div>

          <nav className="space-y-1">
            {PAGES.map((p) => (
              <button
                key={p.id}
                onClick={() => setPage(p.id)}
                className={`w-full text-left px-3 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  page === p.id
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                {p.label}
              </button>
            ))}
          </nav>
        </div>

        <div className="mt-6 pt-4 border-t border-slate-800 space-y-2.5 text-xs">
          <div className="bg-amber-950/50 border border-amber-700/60 text-amber-200 rounded p-2">
            Demo role switch, not real authentication.
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Workspace Org</label>
            <input
              value={session.orgId}
              onChange={(e) => setSession((s) => ({ ...s, orgId: e.target.value }))}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Approver Name (X-User)</label>
            <input
              value={session.userName}
              onChange={(e) => setSession((s) => ({ ...s, userName: e.target.value }))}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Role (X-Role)</label>
            <div className="grid grid-cols-2 gap-1">
              {['admin', 'reviewer'].map((r) => (
                <button
                  key={r}
                  onClick={() => setSession((s) => ({ ...s, role: r }))}
                  className={`py-1 rounded font-medium capitalize cursor-pointer ${
                    session.role === r
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 p-6 overflow-y-auto">
        <header className="flex flex-wrap items-center justify-between gap-4 pb-4 mb-6 border-b border-slate-800">
          <div>
            <h2 className="text-2xl font-semibold text-white">
              {PAGES.find((p) => p.id === page)?.label}
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Org: <span className="text-slate-200 font-medium">{session.orgId}</span> · User:{' '}
              <span className="text-slate-200 font-medium">{session.userName}</span> ({session.role})
              {health?.models && (
                <>
                  {' '}
                  · Generator: <span className="text-blue-300">{health.models.generator_model}</span> ·
                  Auditor: <span className="text-blue-300">{health.models.auditor_model}</span>
                </>
              )}
            </p>
          </div>
          <button
            onClick={refreshAll}
            className="px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg cursor-pointer"
          >
            Refresh
          </button>
        </header>

        {error && (
          <div className="mb-4 p-3 rounded-lg bg-red-950/70 border border-red-700 text-red-200 text-sm">
            {error}
          </div>
        )}
        {notice && (
          <div className="mb-4 p-3 rounded-lg bg-emerald-950/70 border border-emerald-700 text-emerald-200 text-sm">
            {notice}
          </div>
        )}

        {page === 'dashboard' && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {[
                { label: 'Questions Answered', value: metrics.questions_answered ?? 0, tone: 'text-emerald-400' },
                { label: 'Needs Review', value: metrics.needs_review ?? 0, tone: 'text-amber-400' },
                { label: 'Unsupported Claims', value: metrics.unsupported_claims ?? 0, tone: 'text-red-400' },
                { label: 'Expired Evidence', value: metrics.expired_evidence ?? 0, tone: 'text-red-400' },
                { label: 'High-Risk Commitments', value: metrics.high_risk_commitments ?? 0, tone: 'text-red-400' },
                { label: 'Pending Gap Tasks', value: metrics.pending_tasks ?? 0, tone: 'text-amber-400' },
                { label: 'Affected by Changes', value: metrics.answers_affected_by_changes ?? 0, tone: 'text-amber-400' },
                { label: 'Insufficient Evidence', value: metrics.insufficient_evidence ?? 0, tone: 'text-red-400' },
              ].map((m) => (
                <div key={m.label} className="bg-slate-900 border border-slate-800 rounded-xl p-4">
                  <div className="text-xs text-slate-400">{m.label}</div>
                  <div className={`text-3xl font-bold mt-2 ${m.tone}`}>{m.value}</div>
                </div>
              ))}
            </div>

            {/* Simple Tailwind-only bar visual (no chart library) */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
              <div className="text-sm font-semibold text-white">Risk Distribution Across Questions</div>
              <div className="h-4 w-full bg-slate-800 rounded-full overflow-hidden flex">
                <div style={{ width: `${(riskDist.LOW / riskTotal) * 100}%` }} className="bg-emerald-500" />
                <div style={{ width: `${(riskDist.MEDIUM / riskTotal) * 100}%` }} className="bg-amber-500" />
                <div style={{ width: `${(riskDist.HIGH / riskTotal) * 100}%` }} className="bg-orange-500" />
                <div style={{ width: `${(riskDist.CRITICAL / riskTotal) * 100}%` }} className="bg-red-600" />
              </div>
              <div className="flex flex-wrap gap-4 text-xs text-slate-300">
                <span>LOW: {riskDist.LOW}</span>
                <span>MEDIUM: {riskDist.MEDIUM}</span>
                <span>HIGH: {riskDist.HIGH}</span>
                <span>CRITICAL: {riskDist.CRITICAL}</span>
              </div>
            </div>

            {health?.models?.data_handling_note && (
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 text-xs text-slate-300">
                <span className="font-semibold text-blue-300">Model & Data-Handling Disclosure: </span>
                {health.models.data_handling_note}
              </div>
            )}
          </div>
        )}

        {page === 'knowledge' && (
          <div className="space-y-6">
            {session.role === 'admin' && (
              <form
                onSubmit={handleKbUpload}
                className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-wrap items-end gap-4"
              >
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    Upload Knowledge Document (PDF, DOCX, TXT, CSV)
                  </label>
                  <input
                    type="file"
                    accept=".pdf,.docx,.txt,.csv"
                    onChange={(e) => setKbFile(e.target.files?.[0] || null)}
                    className="text-sm text-slate-200"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Category</label>
                  <select
                    value={kbCategory}
                    onChange={(e) => setKbCategory(e.target.value)}
                    className="bg-slate-950 border border-slate-700 rounded px-3 py-1.5 text-sm"
                  >
                    <option value="policy">Policy</option>
                    <option value="sla">SLA</option>
                    <option value="certificate">Certificate</option>
                    <option value="dr_report">DR Report</option>
                    <option value="subprocessor">Subprocessor</option>
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={!kbFile}
                  className="px-4 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded-lg text-sm font-medium cursor-pointer"
                >
                  Upload & Embed
                </button>
              </form>
            )}

            <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-800/70 text-xs uppercase text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Document</th>
                    <th className="px-4 py-3">Version</th>
                    <th className="px-4 py-3">Effective / Expiry</th>
                    <th className="px-4 py-3">Scope Tag</th>
                    <th className="px-4 py-3">Passages</th>
                    <th className="px-4 py-3">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {documents.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                        No knowledge documents uploaded yet.
                      </td>
                    </tr>
                  ) : (
                    documents.map((doc) => (
                      <tr key={doc.id} className="hover:bg-slate-800/40">
                        <td className="px-4 py-3">
                          <div className="font-medium text-white">{doc.title}</div>
                          <div className="text-xs text-slate-400">
                            {doc.filename} · {doc.category}
                            {doc.injection_warnings > 0 && (
                              <span className="ml-2 text-red-400 font-semibold">
                                [{doc.injection_warnings} injection warning]
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-slate-300">v{doc.version_number}</td>
                        <td className="px-4 py-3 text-xs text-slate-300">
                          <div>Eff: {doc.effective_date || '—'}</div>
                          <div className={doc.expiry_date ? 'text-amber-300' : ''}>
                            Exp: {doc.expiry_date || '—'}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-300">{doc.scope_tag || '—'}</td>
                        <td className="px-4 py-3 text-slate-300">{doc.passage_count}</td>
                        <td className="px-4 py-3">
                          {session.role === 'admin' && (
                            <button
                              onClick={() => {
                                setEditingDoc(doc);
                                setMetaForm({
                                  effective_date: doc.effective_date || '',
                                  expiry_date: doc.expiry_date || '',
                                  validity_period: doc.validity_period || '',
                                  scope_tag: doc.scope_tag || '',
                                });
                              }}
                              className="px-2.5 py-1 text-xs bg-slate-800 hover:bg-slate-700 rounded border border-slate-700 cursor-pointer"
                            >
                              Edit Metadata
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {editingDoc && (
              <form
                onSubmit={handleSaveMetadata}
                className="bg-slate-900 border border-blue-700/60 rounded-xl p-4 space-y-3"
              >
                <div className="font-medium text-white text-sm">
                  Edit Verified Metadata: {editingDoc.title}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
                  <input
                    placeholder="Effective YYYY-MM-DD"
                    value={metaForm.effective_date}
                    onChange={(e) => setMetaForm((f) => ({ ...f, effective_date: e.target.value }))}
                    className="bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5"
                  />
                  <input
                    placeholder="Expiry YYYY-MM-DD"
                    value={metaForm.expiry_date}
                    onChange={(e) => setMetaForm((f) => ({ ...f, expiry_date: e.target.value }))}
                    className="bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5"
                  />
                  <input
                    placeholder="Validity Period"
                    value={metaForm.validity_period}
                    onChange={(e) => setMetaForm((f) => ({ ...f, validity_period: e.target.value }))}
                    className="bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5"
                  />
                  <input
                    placeholder="Scope Tag"
                    value={metaForm.scope_tag}
                    onChange={(e) => setMetaForm((f) => ({ ...f, scope_tag: e.target.value }))}
                    className="bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    type="submit"
                    className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 rounded text-xs font-medium cursor-pointer"
                  >
                    Save Metadata
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingDoc(null)}
                    className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 rounded text-xs cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        {page === 'workspace' && (
          <WorkspacePanel
            session={session}
            questionnaires={questionnaires}
            selectedQId={selectedQId}
            setSelectedQId={setSelectedQId}
            answers={answers}
            statusFilter={statusFilter}
            setStatusFilter={setStatusFilter}
            detailMode={detailMode}
            setDetailMode={setDetailMode}
            running={running}
            onRunPipeline={handleRunPipeline}
            onRefreshAnswers={() => loadAnswers(selectedQId, statusFilter)}
            setError={setError}
            setNotice={setNotice}
          />
        )}

        {page === 'claims' && (
          <ClaimExplorerPanel session={session} claims={claims} setError={setError} />
        )}

        {page === 'commitments' && (
          <div className="space-y-4">
            <div className="bg-amber-950/40 border border-amber-700/60 text-amber-200 rounded-xl p-3 text-xs">
              All items below are labeled <strong>Potential commitment for human review</strong> — never legal advice.
              CRITICAL commitments cannot be overridden and must be edited before approval.
            </div>
            {commitments.length === 0 ? (
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-8 text-center text-sm text-slate-400">
                No risky commitments detected yet.
              </div>
            ) : (
              commitments.map((c, idx) => (
                <div key={idx} className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-1.5 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-blue-300">
                      Q{c.question_index} · {c.commitment_type} · Recommended Reviewer: {c.recommended_reviewer}
                    </span>
                    <span className={`px-2 py-0.5 rounded border ${badgeClass(c.risk_class)}`}>
                      {c.risk_class} {!c.override_allowed ? '(No Override)' : ''}
                    </span>
                  </div>
                  <div className="text-slate-100">{c.extracted_statement}</div>
                  <div className="text-xs text-slate-400">{c.explanation}</div>
                </div>
              ))
            )}
          </div>
        )}

        {page === 'impact' && (
          <ChangeImpactPanel
            session={session}
            documents={documents}
            selectedQId={selectedQId}
            onRefreshAll={refreshAll}
            setError={setError}
            setNotice={setNotice}
          />
        )}

        {page === 'gaps' && (
          <div className="space-y-3">
            {tasks.length === 0 ? (
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-8 text-center text-sm text-slate-400">
                No open evidence-gap or commitment-review tasks.
              </div>
            ) : (
              tasks.map((t) => (
                <div key={t.id} className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-white text-sm">{t.title}</span>
                    <div className="flex gap-2">
                      <span className="px-2 py-0.5 rounded border border-slate-700 bg-slate-800 text-slate-300">
                        {t.task_type}
                      </span>
                      <span className={`px-2 py-0.5 rounded border ${badgeClass(t.priority)}`}>
                        {t.priority}
                      </span>
                      <span className={`px-2 py-0.5 rounded border ${badgeClass(t.status)}`}>
                        {t.status}
                      </span>
                    </div>
                  </div>
                  <p className="text-slate-300">{t.missing_evidence}</p>
                  <div className="text-slate-400">
                    Suggested Dept (not owner): <span className="text-slate-200">{t.suggested_owner_dept}</span> ·
                    Assigned Owner: <span className="text-blue-300">{t.assigned_owner || 'Unassigned'}</span>
                  </div>
                  {session.role === 'admin' && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        placeholder="Assign owner name..."
                        value={taskOwners[t.id] ?? t.assigned_owner ?? ''}
                        onChange={(e) => setTaskOwners((m) => ({ ...m, [t.id]: e.target.value }))}
                        className="bg-slate-950 border border-slate-700 rounded px-2.5 py-1 text-xs"
                      />
                      <button
                        onClick={() =>
                          handleTaskUpdate(t.id, {
                            assigned_owner: taskOwners[t.id] || t.assigned_owner || 'Infra Lead',
                            status: 'IN_PROGRESS',
                          })
                        }
                        className="px-2.5 py-1 bg-blue-600 hover:bg-blue-500 rounded font-medium cursor-pointer"
                      >
                        Assign
                      </button>
                      <button
                        onClick={() => handleTaskUpdate(t.id, { status: 'RESOLVED' })}
                        className="px-2.5 py-1 bg-emerald-700 hover:bg-emerald-600 rounded font-medium cursor-pointer"
                      >
                        Mark Resolved
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {page === 'audit' && (
          <div className="space-y-6">
            {session.role === 'admin' && (
              <form
                onSubmit={handleQuestionnaireUpload}
                className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-wrap items-end gap-4"
              >
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    Upload Questionnaire (XLSX or CSV)
                  </label>
                  <input
                    type="file"
                    accept=".xlsx,.csv"
                    onChange={(e) => setQFile(e.target.files?.[0] || null)}
                    className="text-sm text-slate-200"
                  />
                </div>
                <button
                  type="submit"
                  disabled={!qFile}
                  className="px-4 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded-lg text-sm font-medium cursor-pointer"
                >
                  Upload & Parse Sheet
                </button>
              </form>
            )}

            <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-800/70 text-xs uppercase text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Questionnaire</th>
                    <th className="px-4 py-3">Questions</th>
                    <th className="px-4 py-3">Approved</th>
                    <th className="px-4 py-3">Insufficient</th>
                    <th className="px-4 py-3">Exports (Human Approval Required)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {questionnaires.map((q) => (
                    <tr key={q.id} className="hover:bg-slate-800/40">
                      <td className="px-4 py-3">
                        <div className="font-medium text-white">{q.title}</div>
                        <div className="text-xs text-slate-400">{q.filename}</div>
                      </td>
                      <td className="px-4 py-3">{q.total_questions}</td>
                      <td className="px-4 py-3 text-emerald-400">{q.approved_count}</td>
                      <td className="px-4 py-3 text-red-400">{q.insufficient_count}</td>
                      <td className="px-4 py-3 flex flex-wrap gap-2">
                        {session.role === 'admin' && (
                          <button
                            onClick={() => handleExportExcel(q)}
                            className="px-3 py-1 text-xs bg-blue-600 hover:bg-blue-500 rounded font-medium cursor-pointer"
                          >
                            Export Filled XLSX
                          </button>
                        )}
                        <button
                          onClick={() => handleExportCsvReport(q)}
                          className="px-3 py-1 text-xs bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded font-medium cursor-pointer"
                        >
                          Export Audit CSV
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2">
              <div className="text-sm font-semibold text-white">Append-Only Audit Log (Latest 100 Events)</div>
              <div className="max-h-72 overflow-y-auto divide-y divide-slate-800 text-xs">
                {auditLogs.map((log) => (
                  <div key={log.id} className="py-2 flex flex-wrap justify-between gap-2">
                    <div>
                      <span className="text-blue-300 font-semibold">{log.action}</span>{' '}
                      <span className="text-slate-400">
                        ({log.entity_type}) by {log.actor} [{log.actor_role}]
                      </span>
                    </div>
                    <div className="text-slate-500">{log.created_at}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
