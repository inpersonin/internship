import React, { useState } from 'react';
import { apiRequest } from '../api.js';

export function badgeClass(status) {
  if (['APPROVED', 'VERIFIED', 'LOW', 'PASSED', 'CURRENT', 'RESOLVED'].includes(status)) {
    return 'bg-emerald-950/80 text-emerald-300 border-emerald-700/70';
  }
  if (
    ['DRAFTED', 'NEEDS_REVIEW', 'MEDIUM', 'PARTIALLY_SUPPORTED', 'PASSED_WITH_CAVEATS', 'IN_PROGRESS'].includes(
      status
    )
  ) {
    return 'bg-amber-950/80 text-amber-300 border-amber-700/70';
  }
  return 'bg-red-950/80 text-red-300 border-red-700/70';
}

export default function WorkspacePanel({
  session,
  questionnaires,
  selectedQId,
  setSelectedQId,
  answers,
  statusFilter,
  setStatusFilter,
  detailMode,
  setDetailMode,
  running,
  onRunPipeline,
  onRefreshAnswers,
  setError,
  setNotice,
}) {
  const [selectedDetail, setSelectedDetail] = useState(null);
  const [editDraft, setEditDraft] = useState('');
  const [overrideReason, setOverrideReason] = useState('');

  async function inspectAnswer(answerId) {
    setError('');
    try {
      const data = await apiRequest(`/api/answers/${answerId}`, { session });
      setSelectedDetail(data);
      setEditDraft(data.answer.edited_text || data.answer.draft_text || '');
      setOverrideReason('');
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleSaveEdit(answerId) {
    setError('');
    try {
      await apiRequest(`/api/answers/${answerId}`, {
        method: 'PATCH',
        body: { edited_text: editDraft },
        session,
      });
      setNotice('Saved edit and re-ran claim verification, commitment firewall, and auditor.');
      await onRefreshAnswers();
      await inspectAnswer(answerId);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleReview(answerId, decision, overrideBlocked = false) {
    setError('');
    try {
      await apiRequest(`/api/answers/${answerId}/review`, {
        method: 'POST',
        body: {
          decision,
          override_blocked: overrideBlocked,
          override_reason: overrideBlocked ? overrideReason : null,
        },
        session,
      });
      setNotice(`Recorded ${decision} by ${session.userName}.`);
      await onRefreshAnswers();
      await inspectAnswer(answerId);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleReprocess(answerId, mode) {
    setError('');
    try {
      await apiRequest(`/api/answers/${answerId}/reprocess?detail_mode=${mode}`, {
        method: 'POST',
        session,
      });
      setNotice(`Reprocessed in "${mode}" mode (prior draft preserved in audit log).`);
      await onRefreshAnswers();
      if (selectedDetail?.answer?.id === answerId) {
        await inspectAnswer(answerId);
      }
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleReuse(answerId) {
    setError('');
    try {
      const res = await apiRequest(`/api/answers/${answerId}/reuse`, { method: 'POST', session });
      setNotice(
        `Reused prior approved answer (similarity ${(res.question_similarity * 100).toFixed(0)}%) and revalidated -> ${res.revalidated_status}.`
      );
      await onRefreshAnswers();
      await inspectAnswer(answerId);
    } catch (err) {
      setError(err.message);
    }
  }

  const activeAns = selectedDetail?.answer;
  const hasCriticalCommitment = (activeAns?.commitment_flags || []).some(
    (f) => f.risk_class === 'CRITICAL'
  );
  const isBlocked =
    activeAns && (['HIGH', 'CRITICAL'].includes(activeAns.risk_level) || activeAns.answer_status === 'INSUFFICIENT_EVIDENCE');

  return (
    <div className="space-y-6">
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Active Questionnaire</label>
            <select
              value={selectedQId}
              onChange={(e) => setSelectedQId(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded px-3 py-1.5 text-sm min-w-60"
            >
              {questionnaires.length === 0 && <option value="">None uploaded</option>}
              {questionnaires.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.title} ({q.total_questions} Qs)
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Filter</label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded px-3 py-1.5 text-sm"
            >
              <option value="">All Questions</option>
              <option value="verified">Verified Claims</option>
              <option value="unsupported">Unsupported Claims</option>
              <option value="contradicted">Contradicted Claims</option>
              <option value="expired">Expired Evidence</option>
              <option value="high_risk">High / Critical Risk</option>
              <option value="needs_review">Needs Review</option>
              <option value="insufficient">Insufficient Evidence</option>
              <option value="approved">Approved</option>
              <option value="stale">Stale / Affected</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Detail Mode</label>
            <select
              value={detailMode}
              onChange={(e) => setDetailMode(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded px-3 py-1.5 text-sm"
            >
              <option value="concise">Concise</option>
              <option value="detailed">Detailed</option>
            </select>
          </div>
        </div>
        {session.role === 'admin' && selectedQId && (
          <button
            onClick={onRunPipeline}
            disabled={running}
            className="px-4 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg text-sm font-medium cursor-pointer"
          >
            {running ? 'Running Full Verification...' : 'Run Full Verification Pipeline'}
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Question List */}
        <div className="lg:col-span-5 space-y-2.5 max-h-[72vh] overflow-y-auto pr-1">
          {answers.length === 0 ? (
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 text-center text-sm text-slate-400">
              No questions match this filter.
            </div>
          ) : (
            answers.map((ans) => (
              <button
                key={ans.id}
                onClick={() => inspectAnswer(ans.id)}
                className={`w-full text-left p-3.5 rounded-xl border transition-colors cursor-pointer ${
                  activeAns?.id === ans.id
                    ? 'bg-slate-800/90 border-blue-500'
                    : 'bg-slate-900 border-slate-800 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs mb-1">
                  <span className="text-blue-400 font-semibold">Q{ans.question_index}</span>
                  <div className="flex gap-1.5 flex-wrap">
                    <span className={`px-1.5 py-0.5 rounded border ${badgeClass(ans.answer_status)}`}>
                      {ans.answer_status}
                    </span>
                    <span className={`px-1.5 py-0.5 rounded border ${badgeClass(ans.risk_level)}`}>
                      {ans.risk_level}
                    </span>
                    {ans.validity_status !== 'CURRENT' && (
                      <span className="px-1.5 py-0.5 rounded border bg-red-950 text-red-300 border-red-700">
                        {ans.validity_status}
                      </span>
                    )}
                  </div>
                </div>
                <div className="text-sm text-slate-100 line-clamp-2">{ans.question_text}</div>
              </button>
            ))
          )}
        </div>

        {/* Detailed Verification Inspector */}
        <div className="lg:col-span-7">
          {!activeAns ? (
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-8 text-center text-sm text-slate-400">
              Select a question on the left to inspect atomic claims, sub-scores, commitment flags, auditor
              findings, and approve/edit/reject controls.
            </div>
          ) : (
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-5">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-slate-400">
                    Q{activeAns.question_index} · {activeAns.sheet_name} Row {activeAns.row_index}
                  </span>
                  <div className="flex gap-2 text-xs">
                    <span className={`px-2 py-0.5 rounded border ${badgeClass(activeAns.answer_status)}`}>
                      {activeAns.answer_status}
                    </span>
                    <span className={`px-2 py-0.5 rounded border ${badgeClass(activeAns.risk_level)}`}>
                      Risk: {activeAns.risk_level}
                    </span>
                    <span className={`px-2 py-0.5 rounded border ${badgeClass(activeAns.validity_status)}`}>
                      Validity: {activeAns.validity_status}
                    </span>
                  </div>
                </div>
                <h3 className="text-base font-semibold text-white mt-1">{activeAns.question_text}</h3>
              </div>

              {/* Editable Answer Box */}
              <div className="space-y-2">
                <label className="block text-xs text-slate-400">
                  Draft / Edited Answer (saving immediately re-runs Claim Verification, Firewall & Auditor)
                </label>
                <textarea
                  rows={4}
                  value={editDraft}
                  onChange={(e) => setEditDraft(e.target.value)}
                  placeholder="INSUFFICIENT EVIDENCE — no fabricated answer generated."
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg p-3 text-sm text-slate-100"
                />
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => handleSaveEdit(activeAns.id)}
                    className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 rounded text-xs font-medium cursor-pointer"
                  >
                    Save Edit & Re-Verify
                  </button>
                  {session.role === 'admin' && (
                    <>
                      <button
                        onClick={() =>
                          handleReprocess(
                            activeAns.id,
                            activeAns.detail_mode === 'concise' ? 'detailed' : 'concise'
                          )
                        }
                        className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded text-xs cursor-pointer"
                      >
                        Switch to {activeAns.detail_mode === 'concise' ? 'Detailed' : 'Concise'}
                      </button>
                      <button
                        onClick={() => handleReuse(activeAns.id)}
                        className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded text-xs cursor-pointer"
                      >
                        Reuse Prior Approved (Revalidate)
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Transparent 7 Sub-Scores */}
              <div className="bg-slate-950/70 border border-slate-800 rounded-lg p-3 space-y-2">
                <div className="text-xs font-semibold text-blue-300">
                  Rule-Based Risk Sub-Scores (No Single LLM Confidence %)
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  {Object.entries(activeAns.sub_scores || {}).map(([k, v]) => (
                    <div key={k} className="bg-slate-900 border border-slate-800 rounded p-2">
                      <div className="text-slate-400 capitalize">{k.replace(/_/g, ' ')}</div>
                      <div className="font-semibold text-slate-100 mt-0.5">
                        {typeof v === 'number' ? `${(v * 100).toFixed(0)}%` : String(v)}
                      </div>
                    </div>
                  ))}
                </div>
                <p className="text-xs text-slate-300">{activeAns.risk_explanation}</p>
              </div>

              {/* Atomic Claims */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-300">
                  Atomic Claim Verification ({selectedDetail.claims?.length || 0})
                </div>
                {(selectedDetail.claims || []).map((c) => (
                  <div key={c.id} className="bg-slate-950/70 border border-slate-800 rounded-lg p-3 text-xs space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-slate-100 font-medium">{c.claim_text}</span>
                      <span className={`px-2 py-0.5 rounded border shrink-0 ${badgeClass(c.status)}`}>
                        {c.status}
                      </span>
                    </div>
                    <div className="text-slate-400">{c.rationale}</div>
                    {c.doc_title && (
                      <div className="text-blue-300">
                        Source: {c.doc_title} ({c.page_or_section})
                        {c.applicable_scope ? ` · Scope: ${c.applicable_scope}` : ''}
                        {c.expiry_date ? ` · Expires: ${c.expiry_date}` : ''}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Commitment Firewall */}
              {(activeAns.commitment_flags || []).length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-red-300">
                    Commitment Firewall — Potential Commitments for Human Review (Not Legal Advice)
                  </div>
                  {activeAns.commitment_flags.map((f, i) => (
                    <div key={i} className="bg-red-950/40 border border-red-800/70 rounded-lg p-3 text-xs space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-red-200">
                          {f.commitment_type} · Reviewer: {f.recommended_reviewer}
                        </span>
                        <span className={`px-2 py-0.5 rounded border ${badgeClass(f.risk_class)}`}>
                          {f.risk_class} {!f.override_allowed ? '(Must Edit — No Override)' : ''}
                        </span>
                      </div>
                      <div className="text-slate-200">{f.explanation}</div>
                    </div>
                  ))}
                </div>
              )}

              {/* Independent Auditor */}
              {activeAns.auditor_findings?.verdict && (
                <div className="bg-slate-950/70 border border-slate-800 rounded-lg p-3 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-200">
                      Second-Pass Auditor ({activeAns.auditor_findings.auditor_model})
                    </span>
                    <span className={`px-2 py-0.5 rounded border ${badgeClass(activeAns.auditor_findings.verdict)}`}>
                      {activeAns.auditor_findings.verdict}
                    </span>
                  </div>
                  <div className="text-slate-300">{activeAns.auditor_findings.challenge}</div>
                  {activeAns.auditor_findings.suggested_correction && (
                    <div className="text-amber-300">
                      Suggested edit: {activeAns.auditor_findings.suggested_correction}
                    </div>
                  )}
                </div>
              )}

              {/* Cross-Answer Consistency */}
              {(activeAns.consistency_flags || []).length > 0 && (
                <div className="bg-amber-950/40 border border-amber-700/60 rounded-lg p-3 text-xs text-amber-200">
                  <div className="font-semibold mb-1">Cross-Answer Consistency Warning</div>
                  {activeAns.consistency_flags.map((cf, i) => (
                    <div key={i}>
                      {cf.topic} (conflicts with Q{cf.conflicts_with_question_index}): {cf.message}
                    </div>
                  ))}
                </div>
              )}

              {/* Approve / Reject Controls */}
              <div className="pt-3 border-t border-slate-800 space-y-2">
                {hasCriticalCommitment && (
                  <div className="text-xs text-red-300">
                    CRITICAL commitment detected: approval is blocked and cannot be overridden. Edit the answer to
                    resolve the commitment first.
                  </div>
                )}
                {isBlocked && !hasCriticalCommitment && session.role === 'admin' && (
                  <input
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder="Admin override rationale (required for HIGH-risk override, logged to audit trail)"
                    className="w-full bg-slate-950 border border-amber-700/70 rounded px-3 py-1.5 text-xs"
                  />
                )}
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => handleReview(activeAns.id, 'APPROVED', false)}
                    disabled={hasCriticalCommitment || isBlocked}
                    className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 rounded text-xs font-medium cursor-pointer"
                  >
                    Approve Answer
                  </button>
                  {isBlocked && !hasCriticalCommitment && session.role === 'admin' && (
                    <button
                      onClick={() => handleReview(activeAns.id, 'APPROVED', true)}
                      disabled={!overrideReason.trim()}
                      className="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-500 disabled:opacity-40 rounded text-xs font-medium cursor-pointer"
                    >
                      Admin Override & Approve
                    </button>
                  )}
                  <button
                    onClick={() => handleReview(activeAns.id, 'REJECTED', false)}
                    className="px-3.5 py-1.5 bg-red-700 hover:bg-red-600 rounded text-xs font-medium cursor-pointer"
                  >
                    Reject
                  </button>
                </div>
              </div>

              {/* Historical Approvals (Preserved separately from current validity) */}
              {(selectedDetail.approvals || []).length > 0 && (
                <div className="pt-3 border-t border-slate-800 text-xs space-y-1">
                  <div className="font-semibold text-slate-300">Historical Approval Record (Immutable)</div>
                  {selectedDetail.approvals.map((ap) => (
                    <div key={ap.id} className="text-slate-400">
                      {ap.decision} by <span className="text-slate-200">{ap.approver_name}</span> ({ap.approver_role})
                      {ap.was_override ? ` [ADMIN OVERRIDE: ${ap.override_reason}]` : ''} · Risk at approval:{' '}
                      {ap.risk_at_approval}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
