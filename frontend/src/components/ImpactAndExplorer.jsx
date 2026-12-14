import React, { useEffect, useState } from 'react';
import { apiRequest } from '../api.js';
import { badgeClass } from './WorkspacePanel.jsx';

export function ClaimExplorerPanel({ session, claims, setError }) {
  const [selected, setSelected] = useState(null);

  async function inspectClaim(id) {
    setError('');
    try {
      const data = await apiRequest(`/api/claims/${id}`, { session });
      setSelected(data);
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <div className="lg:col-span-6 space-y-2 max-h-[72vh] overflow-y-auto pr-1">
        {claims.length === 0 ? (
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 text-sm text-slate-400">
            No decomposed claims yet. Run the verification pipeline on a questionnaire first.
          </div>
        ) : (
          claims.map((c) => (
            <button
              key={c.id}
              onClick={() => inspectClaim(c.id)}
              className="w-full text-left bg-slate-900 hover:bg-slate-800/80 border border-slate-800 rounded-xl p-3.5 space-y-1 cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-blue-400 font-semibold">Q{c.question_index}</span>
                <span className={`px-2 py-0.5 rounded border ${badgeClass(c.status)}`}>{c.status}</span>
              </div>
              <div className="text-sm text-slate-100">{c.claim_text}</div>
              <div className="text-xs text-slate-400">
                {c.doc_title || 'No source'} {c.page_or_section ? `(${c.page_or_section})` : ''}
              </div>
            </button>
          ))
        )}
      </div>
      <div className="lg:col-span-6">
        {!selected ? (
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 text-sm text-slate-400">
            Click any claim to inspect its exact supporting/contradicting passage, evidence date, scope, and all
            dependent answers.
          </div>
        ) : (
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4 text-sm">
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-semibold text-white">{selected.claim.claim_text}</h3>
              <span className={`px-2 py-0.5 text-xs rounded border ${badgeClass(selected.claim.status)}`}>
                {selected.claim.status}
              </span>
            </div>
            <p className="text-xs text-slate-300">{selected.claim.rationale}</p>
            <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 text-xs space-y-1">
              <div className="text-blue-300 font-semibold">
                {selected.claim.doc_title} · {selected.claim.page_or_section}
              </div>
              <div className="text-slate-400">
                Evidence Date: {selected.claim.evidence_date || '—'} · Expiry: {selected.claim.expiry_date || '—'} ·
                Scope: {selected.claim.passage_scope || 'Unspecified'}
              </div>
              <p className="text-slate-200 pt-1 whitespace-pre-wrap">{selected.claim.passage_text}</p>
            </div>
            <div className="text-xs space-y-1">
              <div className="font-semibold text-slate-300">
                Related Answers Depending on This Passage ({selected.related_answers.length})
              </div>
              {selected.related_answers.map((ra) => (
                <div key={ra.id} className="text-slate-400">
                  Q{ra.question_index}: {ra.question_text} ({ra.answer_status} / {ra.validity_status})
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function ChangeImpactPanel({ session, documents, selectedQId, onRefreshAll, setError, setNotice }) {
  const [whatIfText, setWhatIfText] = useState('Hosting moves from Mumbai to Singapore');
  const [simResult, setSimResult] = useState(null);
  const [targetDocId, setTargetDocId] = useState(documents[0]?.id || '');
  const [verFile, setVerFile] = useState(null);
  const [reuploadResult, setReuploadResult] = useState(null);

  useEffect(() => {
    if (documents.length === 0) {
      setTargetDocId('');
    } else if (!targetDocId || !documents.some((d) => d.id === targetDocId)) {
      setTargetDocId(documents[0].id);
    }
  }, [documents]);

  async function handleSimulate(e) {
    e.preventDefault();
    setError('');
    try {
      const res = await apiRequest('/api/impact/simulate', {
        method: 'POST',
        body: {
          hypothetical_change: whatIfText,
          questionnaire_doc_id: selectedQId || null,
        },
        session,
      });
      setSimResult(res);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleNewVersion(e) {
    e.preventDefault();
    if (!targetDocId || !verFile) return;
    setError('');
    try {
      const fd = new FormData();
      fd.append('file', verFile);
      const res = await apiRequest(`/api/documents/${targetDocId}/versions`, {
        method: 'POST',
        body: fd,
        session,
        isForm: true,
      });
      setReuploadResult(res);
      setNotice(
        `Uploaded v${res.version_number} (OBSERVED): ${res.diff.modified_count} modified, ${res.diff.removed_count} removed passages; ${res.affected_answers.length} answer(s) marked stale while preserving historical approvals.`
      );
      setVerFile(null);
      await onRefreshAll();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="space-y-6">
      {/* (a) Document Re-Upload (OBSERVED) */}
      {session.role === 'admin' && (
        <form onSubmit={handleNewVersion} className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
          <div className="text-sm font-semibold text-white">
            1. Upload New Document Version (OBSERVED Change)
          </div>
          <div className="flex flex-wrap items-end gap-4">
            <div>
              <label className="block text-xs text-slate-400 mb-1">Existing Knowledge Document</label>
              <select
                value={targetDocId}
                onChange={(e) => setTargetDocId(e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded px-3 py-1.5 text-sm min-w-60"
              >
                <option value="">Select document...</option>
                {documents.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title} (v{d.version_number})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">Updated File</label>
              <input
                type="file"
                accept=".pdf,.docx,.txt,.csv"
                onChange={(e) => setVerFile(e.target.files?.[0] || null)}
                className="text-sm text-slate-200"
              />
            </div>
            <button
              type="submit"
              disabled={!targetDocId || !verFile}
              className="px-4 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded-lg text-sm font-medium cursor-pointer"
            >
              Diff & Flag Affected Answers
            </button>
          </div>
          {reuploadResult && (
            <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 text-xs space-y-1">
              <div className="text-amber-300 font-semibold">
                OBSERVED Update v{reuploadResult.version_number}: {reuploadResult.diff.modified_count} modified ·{' '}
                {reuploadResult.diff.removed_count} removed · {reuploadResult.affected_answers.length} dependent
                answer(s) marked STALE_SOURCE_CHANGED (prior approvals preserved).
              </div>
            </div>
          )}
        </form>
      )}

      {/* (b) What-If Simulator (SIMULATED) */}
      <form onSubmit={handleSimulate} className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
        <div className="text-sm font-semibold text-white">
          2. What-If Change Simulator (SIMULATED — Never Alters Approvals)
        </div>
        <div className="flex flex-wrap gap-3">
          <input
            value={whatIfText}
            onChange={(e) => setWhatIfText(e.target.value)}
            className="flex-1 min-w-64 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm"
            placeholder="e.g., Hosting moves from Mumbai to Singapore"
          />
          <button
            type="submit"
            className="px-4 py-2 bg-blue-600 hover:bg-blue-500 rounded-lg text-sm font-medium cursor-pointer"
          >
            Run Simulation
          </button>
        </div>

        {simResult && (
          <div className="space-y-4 pt-2">
            <div className="bg-blue-950/50 border border-blue-700/60 text-blue-200 rounded-lg p-2.5 text-xs">
              <span className="font-semibold">[{simResult.change_type}]</span> {simResult.notice}
            </div>
            <div className="grid grid-cols-3 gap-3 text-xs">
              <div className="bg-slate-950 border border-slate-800 rounded p-3">
                <div className="text-slate-400">Affected Passages</div>
                <div className="text-2xl font-bold text-amber-400">{simResult.affected_evidence_count}</div>
              </div>
              <div className="bg-slate-950 border border-slate-800 rounded p-3">
                <div className="text-slate-400">Dependent Answers</div>
                <div className="text-2xl font-bold text-red-400">{simResult.affected_answers_count}</div>
              </div>
              <div className="bg-slate-950 border border-slate-800 rounded p-3">
                <div className="text-slate-400">No Detected Dependency</div>
                <div className="text-2xl font-bold text-emerald-400">{simResult.unaffected_answers_count}</div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-2">
                <div className="font-semibold text-red-300">Affected Answers & Reasons</div>
                {simResult.affected_answers.map((a) => (
                  <div key={a.answer_id} className="border-b border-slate-800 pb-2">
                    <div className="text-slate-100 font-medium">
                      Q{a.question_index}: {a.question_text}
                    </div>
                    <div className="text-slate-400 mt-0.5">{a.reason}</div>
                  </div>
                ))}
              </div>
              <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-1.5 max-h-80 overflow-y-auto">
                <div className="font-semibold text-emerald-300">Answers With No Detected Dependency</div>
                {simResult.unaffected_answers.map((a) => (
                  <div key={a.answer_id} className="text-slate-400">
                    Q{a.question_index}: {a.question_text}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </form>
    </div>
  );
}
