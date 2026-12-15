import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../api/client.js';
import {
  invalidateResourceKey,
  isCacheFresh,
  prefetchResource,
  seedPersistentCache,
  useResource,
} from '../hooks/useResource.js';
import {
  Button,
  ConfirmDialog,
  Drawer,
  EmptyState,
  ErrorPanel,
  ProgressBar,
  Skeleton,
  StatusChip,
  formatLabel,
} from '../components/ui.jsx';

const FILTERS = [
  { id: '', label: 'All' },
  { id: 'needs_review', label: 'Needs Review' },
  { id: 'unsupported', label: 'Unsupported' },
  { id: 'contradicted', label: 'Contradicted' },
  { id: 'expired', label: 'Expired' },
  { id: 'high_risk', label: 'High Risk' },
  { id: 'stale', label: 'Stale' },
  { id: 'approved', label: 'Approved' },
];

export default function ReviewerPage({ user, route, navigate, pushToast }) {
  const isAdmin = user?.role === 'admin';
  const initialFilter = route.query.get('filter') || '';
  const [selectedQId, setSelectedQId] = useState(route.query.get('q') || '');
  const [filter, setFilter] = useState(initialFilter);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const limit = 50;

  const [selectedId, setSelectedId] = useState(route.param || '');
  const [expandedClaimId, setExpandedClaimId] = useState('');
  const [editText, setEditText] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [attestChecked, setAttestChecked] = useState(false);
  const [attestReason, setAttestReason] = useState('');
  const [busyAction, setBusyAction] = useState('');
  const [rejectModalOpen, setRejectModalOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [evidenceModalOpen, setEvidenceModalOpen] = useState(false);
  const [evidenceDesc, setEvidenceDesc] = useState('');
  const [helpOpen, setHelpOpen] = useState(false);
  const [verifyingMap, setVerifyingMap] = useState({}); // { [answerId]: { jobId, status, error, startedAt, text } }
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState('');
  const [riskFilter, setRiskFilter] = useState('');
  const [auditorFilter, setAuditorFilter] = useState('');
  const [sheetFilter, setSheetFilter] = useState('');
  const [onlyCommitments, setOnlyCommitments] = useState(false);
  const [onlyAttested, setOnlyAttested] = useState(false);
  const [onlyEdited, setOnlyEdited] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const editBoxRef = useRef(null);
  const draftEditsRef = useRef({});
  const handledMissingIdRef = useRef('');
  const prevOrgRef = useRef(user?.org_id);

  useEffect(() => {
    const f = route.query.get('filter');
    if (f !== null && f !== filter) {
      setFilter(f);
      setOffset(0);
    }
  }, [route.full]);

  useEffect(() => {
    if (route.param && route.param !== selectedId) {
      setSelectedId(route.param);
    }
  }, [route.param]);

  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
      setOffset(0);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  const { data: qList, loading: qLoading } = useResource(
    `questionnaires:${user?.org_id}`,
    (signal) => apiRequest('/api/questionnaires', { signal })
  );

  useEffect(() => {
    if (prevOrgRef.current === user?.org_id) return;
    prevOrgRef.current = user?.org_id;
    setSelectedQId('');
    setSelectedId('');
    setEditText('');
    setAttestChecked(false);
    setAttestReason('');
    setOverrideReason('');
    setExpandedClaimId('');
    setHistoryOpen(false);
    setVerifyingMap({});
    draftEditsRef.current = {};
    handledMissingIdRef.current = '';
  }, [user?.org_id]);

  useEffect(() => {
    if ((!selectedQId || (qList && !qList.some((q) => q.id === selectedQId))) && qList?.length > 0) {
      setSelectedQId(qList[0].id);
    }
  }, [qList, selectedQId]);

  const activeExtraFilterCount =
    (riskFilter ? 1 : 0) +
    (auditorFilter ? 1 : 0) +
    (sheetFilter ? 1 : 0) +
    (onlyCommitments ? 1 : 0) +
    (onlyAttested ? 1 : 0) +
    (onlyEdited ? 1 : 0);

  const effectiveQId = selectedQId || qList?.[0]?.id || '';
  const listKey = effectiveQId
    ? `answers:${user?.org_id}:${effectiveQId}:${filter}:${riskFilter}:${auditorFilter}:${sheetFilter}:${onlyCommitments}:${onlyAttested}:${onlyEdited}:${search}:${offset}`
    : '';
  const {
    data: listData,
    loading: listLoading,
    validating: listValidating,
    error: listError,
    refresh: refreshList,
    setData: setListData,
  } = useResource(
    listKey,
    (signal) => {
      const qs = new URLSearchParams({ sort: 'risk', limit: String(limit), offset: String(offset) });
      if (filter) qs.set('status_filter', filter);
      if (riskFilter) qs.set('risk_level', riskFilter);
      if (auditorFilter) qs.set('auditor_verdict', auditorFilter);
      if (sheetFilter) qs.set('sheet_name', sheetFilter);
      if (onlyCommitments) qs.set('has_commitments', 'true');
      if (onlyAttested) qs.set('attested_only', 'true');
      if (onlyEdited) qs.set('has_edit', 'true');
      if (search) qs.set('search', search);
      return apiRequest(`/api/questionnaires/${effectiveQId}/answers?${qs.toString()}`, { signal });
    },
    { enabled: Boolean(effectiveQId) }
  );

  const items = useMemo(() => listData?.items || [], [listData]);

  useEffect(() => {
    if (!user?.org_id || !effectiveQId || items.length === 0) return;
    const bundleKey = `details-bundle:${user.org_id}:${effectiveQId}`;
    if (isCacheFresh(bundleKey, 30000)) return;
    const ctrl = new AbortController();
    apiRequest(`/api/questionnaires/${effectiveQId}/details-bundle`, { signal: ctrl.signal })
      .then((res) => {
        if (ctrl.signal.aborted || !res?.items) return;
        const seeds = { [bundleKey]: true };
        Object.entries(res.items).forEach(([aid, detail]) => {
          seeds[`answer-detail:${user.org_id}:${aid}`] = detail;
        });
        seedPersistentCache(seeds);
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [user?.org_id, effectiveQId, items.length]);

  const {
    data: detailData,
    loading: detailLoading,
    validating: detailValidating,
    error: detailError,
    refresh: refreshDetail,
    setData: setDetailData,
  } = useResource(
    selectedId ? `answer-detail:${user?.org_id}:${selectedId}` : '',
    (signal) => apiRequest(`/api/answers/${selectedId}`, { signal }),
    { enabled: Boolean(selectedId) }
  );

  useEffect(() => {
    if (
      !detailLoading &&
      detailError &&
      /not found/i.test(detailError) &&
      selectedId &&
      handledMissingIdRef.current !== selectedId
    ) {
      handledMissingIdRef.current = selectedId;
      invalidateResourceKey(`answer-detail:${user?.org_id}:${selectedId}`);
      setSelectedId('');
      navigate('/review');
      refreshList();
      pushToast('Selected question belongs to another workspace or was reset — queue refreshed.', 'info');
    }
  }, [detailError, detailLoading, selectedId, user?.org_id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!selectedId) {
      setEditText('');
      setOverrideReason('');
      setAttestChecked(false);
      setAttestReason('');
      setExpandedClaimId('');
      return;
    }
    const ans = detailData?.answer?.id === selectedId ? detailData.answer : null;
    if (ans) {
      const savedDraft = draftEditsRef.current[ans.id];
      if (savedDraft) {
        setEditText(savedDraft.editText);
        setAttestChecked(savedDraft.attestChecked);
        setAttestReason(savedDraft.attestReason);
      } else {
        setEditText(ans.edited_text || ans.draft_text || '');
        setAttestChecked(Boolean(ans.attestation_info?.attested));
        setAttestReason(ans.attestation_info?.reason || '');
      }
      setOverrideReason('');
      setExpandedClaimId('');
    } else {
      const savedDraft = draftEditsRef.current[selectedId];
      setEditText(savedDraft ? savedDraft.editText : '');
      setAttestChecked(savedDraft ? savedDraft.attestChecked : false);
      setAttestReason(savedDraft ? savedDraft.attestReason : '');
      setOverrideReason('');
      setExpandedClaimId('');
    }
  }, [
    selectedId,
    detailData?.answer?.id,
    detailData?.answer?.draft_text,
    detailData?.answer?.edited_text,
    detailData?.answer?.updated_at,
  ]);

  const selectAnswer = useCallback(
    (id) => {
      if (selectedId && activeAns?.id === selectedId) {
        const savedText = (activeAns.edited_text || activeAns.draft_text || '').trim();
        const savedAttObj = activeAns.attestation_info || {};
        const dirtyNow =
          editText.trim() !== savedText ||
          attestChecked !== Boolean(savedAttObj.attested) ||
          (attestChecked && attestReason.trim() !== (savedAttObj.reason || '').trim());
        if (dirtyNow) {
          draftEditsRef.current[selectedId] = { editText, attestChecked, attestReason };
        } else {
          delete draftEditsRef.current[selectedId];
        }
      }
      if (id !== selectedId) {
        handledMissingIdRef.current = '';
      }
      setSelectedId(id);
      navigate(id ? `/review/${id}` : '/review');
    },
    [navigate, selectedId, detailData?.answer, editText, attestChecked, attestReason] // eslint-disable-line react-hooks/exhaustive-deps
  );

  const advanceToNext = useCallback(
    (currentId, listItems) => {
      const idx = listItems.findIndex((x) => x.id === currentId);
      if (idx >= 0 && idx + 1 < listItems.length) {
        selectAnswer(listItems[idx + 1].id);
      }
    },
    [selectAnswer]
  );

  const activeAns = detailData?.answer?.id === selectedId ? detailData.answer : null;
  const activeVerify = activeAns ? verifyingMap[activeAns.id] : null;
  const isVerifying = Boolean(
    activeAns && (activeAns.answer_status === 'VERIFYING' || activeVerify?.status === 'verifying')
  );
  const activeVerifyErr = activeVerify?.status === 'failed' ? activeVerify.error : '';

  const originalText = (activeAns?.edited_text || activeAns?.draft_text || '').trim();
  const savedAtt = activeAns?.attestation_info || {};
  const isDirty = Boolean(
    activeAns &&
      (editText.trim() !== originalText ||
        attestChecked !== Boolean(savedAtt.attested) ||
        (attestChecked && attestReason.trim() !== (savedAtt.reason || '').trim()))
  );
  const attestInvalid = Boolean(attestChecked && attestReason.trim().length < 5);
  const claims = activeAns ? detailData?.claims || [] : [];
  const commFlags = activeAns?.commitment_flags || [];
  const hasCriticalCommitment = commFlags.some((f) => f.risk_class === 'CRITICAL');
  const hasHardClaimFailure = claims.some((c) =>
    ['UNSUPPORTED', 'CONTRADICTED', 'EXPIRED', 'SCOPE_MISMATCH'].includes(c.status)
  );
  const attRequiresAdmin = Boolean(savedAtt.attested && savedAtt.requires_admin_approval);
  const attBlockedForRole = Boolean(attRequiresAdmin && !isAdmin);
  const canDirectAdminComplianceApprove = Boolean(
    isAdmin && attRequiresAdmin && !hasCriticalCommitment && !hasHardClaimFailure
  );
  const isBlocked = Boolean(
    activeAns &&
      (['HIGH', 'CRITICAL'].includes(activeAns.risk_level) ||
        activeAns.answer_status === 'INSUFFICIENT_EVIDENCE' ||
        activeAns.answer_status === 'VERIFYING')
  );

  // Poll any in-flight edit verification jobs in background without blocking navigation
  const activePollEntries = Object.entries(verifyingMap).filter(([, v]) => v.status === 'verifying' && v.jobId);
  const activePollKey = activePollEntries.map(([id, v]) => `${id}:${v.jobId}`).join('|');

  useEffect(() => {
    if (!activePollEntries.length) return;
    let cancelled = false;

    const tick = async () => {
      if (document.hidden || cancelled) return;
      await Promise.all(
        activePollEntries.map(async ([ansId, info]) => {
          if (Date.now() - info.startedAt > 120000) {
            if (!cancelled) {
              setVerifyingMap((prev) => ({
                ...prev,
                [ansId]: {
                  ...info,
                  status: 'failed',
                  error: 'Verification timed out after 120s. Click Retry Verification.',
                },
              }));
            }
            return;
          }
          try {
            const job = await apiRequest(`/api/jobs/${info.jobId}`);
            if (cancelled) return;
            if (job.status === 'done') {
              if (job.counts?.superseded) {
                setVerifyingMap((prev) => {
                  const next = { ...prev };
                  if (next[ansId]?.jobId === info.jobId) {
                    delete next[ansId];
                  }
                  return next;
                });
                return;
              }
              const finalStatus = job.counts?.answer_status || 'NEEDS_REVIEW';
              const finalRisk = job.counts?.risk_level;
              invalidateResourceKey(`answer-detail:${user?.org_id}:${ansId}`);
              setVerifyingMap((prev) => {
                const next = { ...prev };
                delete next[ansId];
                return next;
              });
              setListData((prev) =>
                prev
                  ? {
                      ...prev,
                      items: prev.items.map((it) =>
                        it.id === ansId
                          ? {
                              ...it,
                              answer_status: finalStatus,
                              ...(finalRisk ? { risk_level: finalRisk } : {}),
                              has_edit: true,
                            }
                          : it
                      ),
                    }
                  : prev
              );
              if (ansId === selectedId) {
                refreshDetail();
              }
              pushToast('Verification complete.', 'success');
            } else if (job.status === 'failed') {
              invalidateResourceKey(`answer-detail:${user?.org_id}:${ansId}`);
              setVerifyingMap((prev) => ({
                ...prev,
                [ansId]: {
                  ...info,
                  status: 'failed',
                  error: job.error || 'Verification failed.',
                },
              }));
              setListData((prev) =>
                prev
                  ? {
                      ...prev,
                      items: prev.items.map((it) =>
                        it.id === ansId ? { ...it, answer_status: 'NEEDS_REVIEW' } : it
                      ),
                    }
                  : prev
              );
              if (ansId === selectedId) {
                refreshDetail();
              }
            }
          } catch {
            // transient network error; retry on next poll tick
          }
        })
      );
    };

    const timer = setInterval(tick, 1200);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activePollKey, selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleSaveEdit(overrideText) {
    const nextText = (typeof overrideText === 'string' ? overrideText : editText).trim();
    if (!activeAns || !nextText) return null;
    if (attestInvalid) {
      pushToast('Enter a written attestation reason (at least 5 characters).', 'error');
      return null;
    }
    const ansId = activeAns.id;
    setBusyAction('edit');
    try {
      const res = await apiRequest(`/api/answers/${ansId}`, {
        method: 'PATCH',
        body: {
          edited_text: nextText,
          attest_without_evidence: attestChecked,
          attestation_reason: attestChecked ? attestReason.trim() : null,
        },
      });
      delete draftEditsRef.current[ansId];
      setListData((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((it) =>
                it.id === ansId
                  ? {
                      ...it,
                      answer_status: 'VERIFYING',
                      risk_level: 'MEDIUM',
                      has_edit: true,
                    }
                  : it
              ),
            }
          : prev
      );
      setDetailData((prev) =>
        prev && prev.answer?.id === ansId
          ? {
              ...prev,
              claims: [],
              answer: {
                ...prev.answer,
                edited_text: nextText,
                answer_status: 'VERIFYING',
                risk_level: 'MEDIUM',
                auditor_verdict: null,
                auditor_findings: {},
                commitment_flags: [],
              },
            }
          : prev
      );
      setVerifyingMap((prev) => ({
        ...prev,
        [ansId]: {
          jobId: res.job_id,
          status: 'verifying',
          error: '',
          startedAt: Date.now(),
          text: nextText,
        },
      }));
      pushToast('Saved edit. Re-verifying in background — you can review other items freely.', 'info');
      return res;
    } catch (err) {
      if (err?.status === 404) {
        selectAnswer('');
        refreshList();
        pushToast('That question ID is not in this workspace (reset or switched org) — refreshed queue.', 'info');
        return null;
      }
      pushToast(err.message, 'error');
      return null;
    } finally {
      setBusyAction('');
    }
  }

  async function handleApproveOrEditApprove(overrideBlocked = false) {
    if (!activeAns) return;
    if (isVerifying) {
      pushToast('Wait for background verification to finish before approving.', 'info');
      return;
    }
    if (isDirty) {
      await handleSaveEdit();
      return;
    }

    const prevList = listData;
    setBusyAction(overrideBlocked ? 'override' : 'approve');
    // Optimistic list update
    setListData((prev) =>
      prev
        ? {
            ...prev,
            reviewed_count:
              prev.items.find((x) => x.id === activeAns.id && !['APPROVED', 'REJECTED'].includes(x.answer_status))
                ? (prev.reviewed_count || 0) + 1
                : prev.reviewed_count,
            items: prev.items.map((it) =>
              it.id === activeAns.id ? { ...it, answer_status: 'APPROVED' } : it
            ),
          }
        : prev
    );

    try {
      await apiRequest(`/api/answers/${activeAns.id}/review`, {
        method: 'POST',
        body: {
          decision: 'APPROVED',
          override_blocked: overrideBlocked,
          override_reason: overrideBlocked ? overrideReason.trim() : null,
        },
      });
      pushToast(`Q${activeAns.question_index} approved.`, 'success');
      setDetailData((prev) =>
        prev ? { ...prev, answer: { ...prev.answer, answer_status: 'APPROVED' } } : prev
      );
      advanceToNext(activeAns.id, items);
    } catch (err) {
      setListData(prevList);
      pushToast(err.message, 'error');
    } finally {
      setBusyAction('');
    }
  }

  async function handleRejectSubmit() {
    if (!activeAns) return;
    const prevList = listData;
    setBusyAction('reject');
    setListData((prev) =>
      prev
        ? {
            ...prev,
            reviewed_count:
              prev.items.find((x) => x.id === activeAns.id && !['APPROVED', 'REJECTED'].includes(x.answer_status))
                ? (prev.reviewed_count || 0) + 1
                : prev.reviewed_count,
            items: prev.items.map((it) =>
              it.id === activeAns.id ? { ...it, answer_status: 'REJECTED' } : it
            ),
          }
        : prev
    );
    try {
      await apiRequest(`/api/answers/${activeAns.id}/review`, {
        method: 'POST',
        body: {
          decision: 'REJECTED',
          notes: rejectReason.trim() || 'Rejected during review',
        },
      });
      setRejectModalOpen(false);
      setRejectReason('');
      pushToast(`Q${activeAns.question_index} rejected.`, 'info');
      advanceToNext(activeAns.id, items);
    } catch (err) {
      setListData(prevList);
      pushToast(err.message, 'error');
    } finally {
      setBusyAction('');
    }
  }

  async function handleRequestEvidence() {
    if (!activeAns || !evidenceDesc.trim()) return;
    setBusyAction('evidence');
    try {
      await apiRequest('/api/tasks', {
        method: 'POST',
        body: {
          answer_id: activeAns.id,
          task_type: 'EVIDENCE_GAP',
          title: `Missing Evidence for Q${activeAns.question_index}: ${activeAns.question_text.slice(0, 70)}`,
          missing_evidence: evidenceDesc.trim(),
          suggested_owner_dept: 'Security & Compliance',
          priority: activeAns.risk_level === 'CRITICAL' ? 'CRITICAL' : 'HIGH',
        },
      });
      setEvidenceModalOpen(false);
      setEvidenceDesc('');
      pushToast('Evidence request task created for Admin.', 'success');
    } catch (err) {
      pushToast(err.message, 'error');
    } finally {
      setBusyAction('');
    }
  }

  // Keyboard shortcuts: J/K next/prev, A approve, R reject, E edit, ? help
  useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }
      if (e.key === '?') {
        e.preventDefault();
        setHelpOpen((o) => !o);
      } else if (e.key.toLowerCase() === 'j') {
        e.preventDefault();
        if (!items.length) return;
        const idx = items.findIndex((x) => x.id === selectedId);
        const next = idx < 0 ? items[0] : items[Math.min(items.length - 1, idx + 1)];
        if (next) selectAnswer(next.id);
      } else if (e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (!items.length) return;
        const idx = items.findIndex((x) => x.id === selectedId);
        const prev = idx <= 0 ? items[0] : items[idx - 1];
        if (prev) selectAnswer(prev.id);
      } else if (e.key.toLowerCase() === 'a' && activeAns && !isVerifying && !isBlocked && !hasCriticalCommitment) {
        e.preventDefault();
        handleApproveOrEditApprove(false);
      } else if (e.key.toLowerCase() === 'r' && activeAns) {
        e.preventDefault();
        setRejectModalOpen(true);
      } else if (e.key.toLowerCase() === 'e' && activeAns) {
        e.preventDefault();
        requestAnimationFrame(() => editBoxRef.current?.focus());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items, selectedId, activeAns, isBlocked, hasCriticalCommitment, selectAnswer]);

  const blockingReasons = useMemo(() => {
    if (!activeAns) return [];
    const out = [];
    if (activeAns.answer_status === 'INSUFFICIENT_EVIDENCE') {
      out.push('No supporting evidence exists in the knowledge base. Request evidence or upload a document before approving.');
    }
    if (hasCriticalCommitment) {
      out.push('Contains a CRITICAL contractual commitment that contradicts or exceeds your documented baseline. Edit the wording first (non-overridable).');
    }
    for (const c of claims) {
      if (['UNSUPPORTED', 'CONTRADICTED', 'EXPIRED', 'SCOPE_MISMATCH'].includes(c.status)) {
        out.push(`Claim "${c.claim_text.slice(0, 70)}..." is ${c.status}: ${c.rationale}`);
      }
    }
    if (activeAns.auditor_verdict === 'FAILED' && activeAns.auditor_findings?.suggested_correction) {
      out.push(`Auditor guidance: ${activeAns.auditor_findings.suggested_correction}`);
    }
    return out;
  }, [activeAns, claims, hasCriticalCommitment]);

  const showMobileDetail = Boolean(selectedId);

  return (
    <div className="space-y-4">
      {/* Top Bar: Questionnaire, Progress, Search, Filter Chips */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 flex-1 min-w-0">
            <select
              aria-label="Active questionnaire"
              value={effectiveQId}
              onChange={(e) => {
                setSelectedQId(e.target.value);
                setOffset(0);
                selectAnswer('');
              }}
              className="min-h-[44px] sm:min-h-[36px] bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-sm max-w-full"
            >
              {(qList || []).length === 0 ? (
                <option value="">Loading questionnaires...</option>
              ) : (
                (qList || []).map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.title} ({q.total_questions} Qs)
                  </option>
                ))
              )}
            </select>
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search questions..."
              aria-label="Search questions"
              className="min-h-[44px] sm:min-h-[36px] bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-sm flex-1 min-w-[180px]"
            />
          </div>
          <div className="flex items-center gap-2">
            {lastRefreshedAt && (
              <span className="text-[11px] text-slate-400 hidden sm:inline">
                Updated {lastRefreshedAt}
              </span>
            )}
            <Button size="sm" variant="ghost" onClick={() => setHelpOpen(true)}>
              Shortcuts (?)
            </Button>
            <Button
              size="sm"
              variant="secondary"
              loading={manualRefreshing || listValidating || detailValidating}
              onClick={async () => {
                setManualRefreshing(true);
                try {
                  await Promise.all([
                    refreshList(),
                    selectedId ? refreshDetail() : Promise.resolve(null),
                  ]);
                  setLastRefreshedAt(new Date().toLocaleTimeString());
                  pushToast('Queue refreshed.', 'success');
                } finally {
                  setManualRefreshing(false);
                }
              }}
            >
              {manualRefreshing || listValidating || detailValidating ? 'Refreshing...' : 'Refresh'}
            </Button>
          </div>
        </div>

        <ProgressBar
          value={listData?.reviewed_count || 0}
          total={Math.max(1, listData?.all_total || 1)}
          label="Review progress"
          rightLabel={`${listData?.reviewed_count || 0} of ${listData?.all_total || 0} reviewed`}
        />

        <div className="flex flex-wrap items-center justify-between gap-2 relative">
          <div className="flex flex-wrap gap-1.5">
            {FILTERS.map((f) => (
              <button
                key={f.id || 'all'}
                onClick={() => {
                  setFilter(f.id);
                  setOffset(0);
                }}
                className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer min-h-[44px] sm:min-h-[34px] ${
                  filter === f.id
                    ? 'bg-blue-600 border-blue-500 text-white'
                    : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-700'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="relative ml-auto">
            <Button
              size="sm"
              variant={activeExtraFilterCount > 0 ? 'primary' : 'secondary'}
              onClick={() => setFiltersOpen((o) => !o)}
              aria-expanded={filtersOpen}
            >
              More Filters{activeExtraFilterCount > 0 ? ` (${activeExtraFilterCount})` : ''} ▾
            </Button>

            {filtersOpen && (
              <div className="absolute right-0 mt-2 w-72 sm:w-80 z-30 bg-slate-900 border border-slate-700 rounded-xl p-4 shadow-2xl space-y-3 text-xs">
                <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                  <span className="font-semibold text-white">Filter Questions</span>
                  <button
                    type="button"
                    onClick={() => {
                      setRiskFilter('');
                      setAuditorFilter('');
                      setSheetFilter('');
                      setOnlyCommitments(false);
                      setOnlyAttested(false);
                      setOnlyEdited(false);
                      setOffset(0);
                    }}
                    className="text-blue-400 hover:underline cursor-pointer"
                  >
                    Clear All
                  </button>
                </div>

                <div>
                  <label htmlFor="flt-sheet" className="block text-slate-400 mb-1">Sheet / Category</label>
                  <select
                    id="flt-sheet"
                    value={sheetFilter}
                    onChange={(e) => { setSheetFilter(e.target.value); setOffset(0); }}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-white"
                  >
                    <option value="">All Sheets</option>
                    {(listData?.sheets || []).map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="flt-risk" className="block text-slate-400 mb-1">Risk Level</label>
                    <select
                      id="flt-risk"
                      value={riskFilter}
                      onChange={(e) => { setRiskFilter(e.target.value); setOffset(0); }}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-white"
                    >
                      <option value="">Any Risk</option>
                      {['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((r) => (
                        <option key={r} value={r}>{formatLabel(r)}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="flt-aud" className="block text-slate-400 mb-1">Auditor</label>
                    <select
                      id="flt-aud"
                      value={auditorFilter}
                      onChange={(e) => { setAuditorFilter(e.target.value); setOffset(0); }}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-white"
                    >
                      <option value="">Any Verdict</option>
                      {['FAILED', 'PASSED_WITH_CAVEATS', 'PASSED', 'INSUFFICIENT_EVIDENCE'].map((v) => (
                        <option key={v} value={v}>{formatLabel(v)}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="space-y-1.5 pt-1">
                  <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={onlyCommitments}
                      onChange={(e) => { setOnlyCommitments(e.target.checked); setOffset(0); }}
                      className="h-4 w-4 accent-blue-500"
                    />
                    <span>Has Commitment Flags</span>
                  </label>
                  <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={onlyAttested}
                      onChange={(e) => { setOnlyAttested(e.target.checked); setOffset(0); }}
                      className="h-4 w-4 accent-blue-500"
                    />
                    <span>Human Attested Only</span>
                  </label>
                  <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={onlyEdited}
                      onChange={(e) => { setOnlyEdited(e.target.checked); setOffset(0); }}
                      className="h-4 w-4 accent-blue-500"
                    />
                    <span>Has Reviewer Edit</span>
                  </label>
                </div>

                <Button size="sm" variant="primary" className="w-full" onClick={() => setFiltersOpen(false)}>
                  Apply Filters
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>

      {listError && <ErrorPanel message={listError} onRetry={refreshList} />}

      {/* Two-pane layout on desktop; two-screen navigation on mobile */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left Queue */}
        <div className={`lg:col-span-5 space-y-2.5 ${showMobileDetail ? 'hidden lg:block' : 'block'}`}>
          {((!effectiveQId && (qLoading || !qList)) || (listLoading && !listData)) ? (
            <Skeleton rows={6} />
          ) : items.length === 0 ? (
            <EmptyState
              title="No questions match this filter"
              description="Try clearing the search query or switching filter chips."
            />
          ) : (
            <div className="space-y-2 max-h-[70vh] overflow-y-auto pr-1">
              {items.map((item) => (
                <button
                  key={item.id}
                  onMouseEnter={() => {
                    if (user?.org_id && !isCacheFresh(`details-bundle:${user.org_id}:${effectiveQId}`, 30000)) {
                      prefetchResource(`answer-detail:${user.org_id}:${item.id}`, () =>
                        apiRequest(`/api/answers/${item.id}`)
                      );
                    }
                  }}
                  onClick={() => selectAnswer(item.id)}
                  className={`w-full text-left p-3.5 rounded-xl border transition-colors cursor-pointer space-y-1.5 ${
                    selectedId === item.id
                      ? 'bg-slate-800 border-blue-500'
                      : 'bg-slate-900 border-slate-800 hover:border-slate-700'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-xs font-semibold text-blue-400">Q{item.question_index}</span>
                    <div className="flex flex-wrap gap-1">
                      <StatusChip status={item.answer_status} />
                      <StatusChip status={item.risk_level} />
                      {item.validity_status !== 'CURRENT' && <StatusChip status={item.validity_status} />}
                    </div>
                  </div>
                  <div className="text-sm text-slate-100 line-clamp-2">{item.question_text}</div>
                </button>
              ))}
            </div>
          )}

          {/* Pagination */}
          {(listData?.total || 0) > limit && (
            <div className="flex items-center justify-between pt-2 text-xs text-slate-400">
              <Button
                size="sm"
                variant="secondary"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - limit))}
              >
                Previous
              </Button>
              <span>
                Showing {offset + 1}–{Math.min(offset + limit, listData.total)} of {listData.total}
              </span>
              <Button
                size="sm"
                variant="secondary"
                disabled={offset + limit >= listData.total}
                onClick={() => setOffset(offset + limit)}
              >
                Next
              </Button>
            </div>
          )}
        </div>

        {/* Right Detail Pane */}
        <div className={`lg:col-span-7 ${showMobileDetail ? 'block' : 'hidden lg:block'}`}>
          {(() => {
            const previewItem = selectedId ? items.find((x) => x.id === selectedId) : null;
            if (!selectedId) {
              return (
                <EmptyState
                  title="Select a question from the queue"
                  description="Inspect claim-level evidence, risk explanations, commitment flags, and approve or edit answers. Press ? for keyboard shortcuts."
                />
              );
            }
            if (!activeAns && detailError) {
              return <ErrorPanel message={detailError} onRetry={refreshDetail} />;
            }
            if (!activeAns && previewItem) {
              return (
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 sm:p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-slate-400">
                      Q{previewItem.question_index} · {previewItem.sheet_name} Row {previewItem.row_index}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusChip status={previewItem.answer_status} />
                      <StatusChip status={previewItem.risk_level} />
                      {previewItem.validity_status && <StatusChip status={previewItem.validity_status} />}
                    </div>
                  </div>
                  <h3 className="text-base font-semibold text-white">{previewItem.question_text}</h3>
                  <Skeleton rows={4} />
                </div>
              );
            }
            if (!activeAns && (detailLoading || !detailError)) {
              return <Skeleton rows={5} />;
            }
            return null;
          })()}
          {activeAns ? (
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 sm:p-5 space-y-5">
              <div className="flex items-center justify-between gap-2 lg:hidden">
                <Button size="sm" variant="secondary" onClick={() => selectAnswer('')}>
                  ← Back to queue
                </Button>
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-slate-400">
                    Q{activeAns.question_index} · {activeAns.sheet_name} Row {activeAns.row_index}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <StatusChip status={activeAns.answer_status} />
                    <StatusChip status={activeAns.risk_level} />
                    <StatusChip status={activeAns.validity_status} />
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setHistoryOpen(true)}
                    >
                      History ({Math.max(1, (detailData?.audit_history?.length || 0) + (detailData?.approvals?.length || 0) + (detailData?.task_history?.length || 0) + (detailData?.evidence_history?.length || 0))})
                    </Button>
                  </div>
                </div>
                <h3 className="text-base font-semibold text-white">{activeAns.question_text}</h3>
              </div>

              {/* Historical Approval vs Stale Validity */}
              {(detailData?.approvals || []).length > 0 && activeAns.validity_status !== 'CURRENT' && (
                <div className="bg-red-950/60 border border-red-800 rounded-xl p-3 text-xs space-y-1">
                  <div className="font-semibold text-red-200">
                    Historical Approval Preserved, Current Answer Stale ({activeAns.validity_status})
                  </div>
                  <div className="text-red-300">
                    Originally approved by {detailData.approvals[0].approver_name} at{' '}
                    {detailData.approvals[0].risk_at_approval} risk. Revalidate before exporting.
                  </div>
                </div>
              )}

              {/* Background Verifying Status / Failure Retry */}
              {isVerifying && (
                <div
                  role="status"
                  className="bg-blue-950/60 border border-blue-700/70 rounded-xl p-3.5 text-xs text-blue-100 flex items-center gap-3"
                >
                  <span
                    aria-hidden="true"
                    className="h-4 w-4 rounded-full border-2 border-blue-300 border-t-transparent animate-spin shrink-0"
                  />
                  <span>
                    Verifying your edit in the background (claims, commitment firewall, and auditor). You can switch to other questions while this completes; approval unlocks once verification finishes.
                  </span>
                </div>
              )}

              {!isVerifying && activeVerifyErr && (
                <div
                  role="alert"
                  className="bg-red-950/60 border border-red-800 rounded-xl p-3.5 text-xs text-red-200 flex flex-wrap items-center justify-between gap-3"
                >
                  <span>Background verification failed: {activeVerifyErr}</span>
                  <Button
                    size="sm"
                    variant="warning"
                    loading={busyAction === 'edit'}
                    onClick={() => handleSaveEdit(activeVerify?.text || editText)}
                  >
                    Retry Verification
                  </Button>
                </div>
              )}

              {/* Human Attestation Banner */}
              {savedAtt.attested && (
                <div className="bg-amber-950/50 border border-amber-700/80 rounded-xl p-3.5 text-xs space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-amber-200">
                      {savedAtt.label || `attested by ${savedAtt.attested_by}, no document evidence`}
                    </span>
                    {savedAtt.requires_admin_approval && (
                      <StatusChip status="HIGH" label="Compliance: Admin Approval Required" />
                    )}
                  </div>
                  {savedAtt.reason && <div className="text-amber-100/90">Reason: {savedAtt.reason}</div>}
                </div>
              )}

              {/* Blocked Guidance */}
              {isBlocked && blockingReasons.length > 0 && (
                <div className="bg-amber-950/50 border border-amber-700/70 rounded-xl p-3.5 text-xs space-y-1.5">
                  <div className="font-semibold text-amber-200">Why Approval Is Blocked &amp; How to Fix</div>
                  <ul className="list-disc pl-4 space-y-1 text-amber-100/90">
                    {blockingReasons.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Editable Answer Box */}
              <div className="space-y-2">
                <label htmlFor="answer-editor" className="block text-xs text-slate-400">
                  Draft / Edited Response (saving re-runs claim verification, commitment firewall, and auditor)
                </label>
                <textarea
                  id="answer-editor"
                  ref={editBoxRef}
                  rows={4}
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                  placeholder="INSUFFICIENT EVIDENCE — no fabricated answer generated."
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg p-3 text-sm text-slate-100"
                />
                {/* Attest without document evidence */}
                <div className="bg-slate-950/80 border border-slate-800 rounded-lg p-3 space-y-2">
                  <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer min-h-[32px]">
                    <input
                      id="attest-checkbox"
                      type="checkbox"
                      checked={attestChecked}
                      onChange={(e) => setAttestChecked(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-amber-500"
                    />
                    <span className="font-medium">Attest without document evidence</span>
                  </label>
                  {attestChecked && (
                    <div className="space-y-1">
                      <label htmlFor="attest-reason" className="block text-[11px] text-amber-300">
                        Written attestation reason (required, logged to audit trail; compliance topics require Admin approval)
                      </label>
                      <input
                        id="attest-reason"
                        type="text"
                        value={attestReason}
                        onChange={(e) => setAttestReason(e.target.value)}
                        placeholder="e.g., Confirmed with Infra Lead during Q4 engineering review (at least 5 chars)"
                        className="w-full min-h-[44px] sm:min-h-[36px] bg-slate-900 border border-amber-700/70 rounded-lg px-3 py-1.5 text-xs text-white"
                      />
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={busyAction === 'edit'}
                    disabled={!editText.trim() || isVerifying || attestInvalid}
                    onClick={() => handleSaveEdit()}
                  >
                    {isVerifying ? 'Verifying...' : 'Save & Re-Verify'}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setEvidenceDesc(`Provide authoritative evidence for Q${activeAns.question_index}: ${activeAns.question_text}`);
                      setEvidenceModalOpen(true);
                    }}
                  >
                    Request Evidence
                  </Button>
                </div>
              </div>

              {/* Claim Chips (click to expand exact passage) */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-300">
                  Atomic Claims ({claims.length}) — click a claim to inspect its passage
                </div>
                {claims.length === 0 ? (
                  <p className="text-xs text-slate-400">No claims decomposed (insufficient evidence).</p>
                ) : (
                  <div className="space-y-2">
                    {claims.map((c) => {
                      const expanded = expandedClaimId === c.id;
                      return (
                        <div key={c.id} className="bg-slate-950 border border-slate-800 rounded-xl overflow-hidden">
                          <button
                            type="button"
                            onClick={() => setExpandedClaimId(expanded ? '' : c.id)}
                            className="w-full text-left p-3 flex items-start justify-between gap-2 hover:bg-slate-900/70 cursor-pointer"
                          >
                            <span className="text-xs text-slate-100 font-medium">{c.claim_text}</span>
                            <StatusChip status={c.status} />
                          </button>
                          {expanded && (
                            <div className="px-3 pb-3 pt-1 border-t border-slate-800/80 text-xs space-y-1.5">
                              <div className="text-slate-300">{c.rationale}</div>
                              {c.status === 'HUMAN_ATTESTED' && (
                                <div className="text-amber-300 bg-amber-950/40 border border-amber-800/60 rounded-lg p-2">
                                  {savedAtt.label || `attested by ${savedAtt.attested_by || 'Reviewer'}, no document evidence`}
                                  {savedAtt.reason ? ` — ${savedAtt.reason}` : ''}
                                </div>
                              )}
                              {c.doc_title ? (
                                <div className="bg-slate-900 border border-slate-800 rounded-lg p-2.5 space-y-1">
                                  <div className="text-blue-300 font-semibold">
                                    {c.doc_title} · {c.page_or_section}
                                  </div>
                                  <div className="text-slate-400">
                                    Evidence Date: {c.evidence_date || '—'} · Expiry: {c.expiry_date || '—'} · Scope:{' '}
                                    {c.applicable_scope || 'Unspecified'}
                                  </div>
                                  <p className="text-slate-200 whitespace-pre-wrap pt-1">{c.passage_text}</p>
                                </div>
                              ) : c.status !== 'HUMAN_ATTESTED' ? (
                                <div className="text-red-300">No backing passage linked to this claim.</div>
                              ) : null}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Commitment Flags */}
              {commFlags.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-red-300">
                    Commitment Firewall — Potential Commitments for Human Review (Not Legal Advice)
                  </div>
                  {commFlags.map((f, i) => (
                    <div key={i} className="bg-red-950/40 border border-red-800/70 rounded-xl p-3 text-xs space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-red-200">
                          {formatLabel(f.commitment_type)} · Reviewer: {formatLabel(f.recommended_reviewer)}
                        </span>
                        <StatusChip status={f.risk_class} label={`${formatLabel(f.risk_class)}${!f.override_allowed ? ' (No Override)' : ''}`} />
                      </div>
                      <div className="text-slate-200">{f.explanation}</div>
                    </div>
                  ))}
                </div>
              )}

              {/* Second-Pass Auditor */}
              {activeAns.auditor_findings?.verdict && (
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-200">
                      Second-Pass Auditor ({activeAns.auditor_findings.auditor_model})
                    </span>
                    <StatusChip status={activeAns.auditor_findings.verdict} />
                  </div>
                  <div className="text-slate-300">{activeAns.auditor_findings.challenge}</div>
                  {activeAns.auditor_findings.suggested_correction && (
                    <div className="text-amber-300">
                      Suggested fix: {activeAns.auditor_findings.suggested_correction}
                    </div>
                  )}
                  {(activeAns.model_info?.fallback || activeAns.auditor_findings?.fallback) && (
                    <div className="text-[11px] text-slate-400 pt-1">
                      Note: Live LLM quota was temporarily rate-limited (429); deterministic grounded lexical fallback completed this check safely.
                    </div>
                  )}
                </div>
              )}

              {/* Consistency Flags */}
              {(activeAns.consistency_flags || []).length > 0 && (
                <div className="bg-amber-950/40 border border-amber-700/60 rounded-xl p-3 text-xs text-amber-200 space-y-1">
                  <div className="font-semibold">Cross-Answer Consistency Warning</div>
                  {activeAns.consistency_flags.map((cf, i) => (
                    <div key={i}>
                      {cf.topic} (conflicts with Q{cf.conflicts_with_question_index}): {cf.message}
                    </div>
                  ))}
                </div>
              )}

              {/* Approve / Override / Reject Footer */}
              <div className="pt-3 border-t border-slate-800 space-y-3">
                {isBlocked && !hasCriticalCommitment && isAdmin && (
                  <input
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder="Admin override rationale (logged permanently to audit trail)"
                    className="w-full min-h-[44px] sm:min-h-[36px] bg-slate-950 border border-amber-700/70 rounded-lg px-3 py-1.5 text-xs"
                  />
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="success"
                    loading={busyAction === 'approve'}
                    disabled={
                      isVerifying ||
                      hasCriticalCommitment ||
                      attestInvalid ||
                      (attBlockedForRole && !isDirty) ||
                      (isBlocked && !canDirectAdminComplianceApprove && !isDirty)
                    }
                    onClick={() => handleApproveOrEditApprove(false)}
                  >
                    {isVerifying
                      ? 'Verifying...'
                      : isDirty
                      ? 'Save & Verify'
                      : canDirectAdminComplianceApprove
                      ? 'Admin Approve Attestation'
                      : 'Approve'}
                  </Button>
                  {isBlocked && !canDirectAdminComplianceApprove && !hasCriticalCommitment && isAdmin && !isVerifying && (
                    <Button
                      variant="warning"
                      loading={busyAction === 'override'}
                      disabled={!overrideReason.trim()}
                      onClick={() => handleApproveOrEditApprove(true)}
                    >
                      Admin Override &amp; Approve
                    </Button>
                  )}
                  <Button variant="danger" onClick={() => setRejectModalOpen(true)}>
                    Reject
                  </Button>
                </div>
              </div>

              {(detailData?.approvals || []).length > 0 && (
                <div className="pt-3 border-t border-slate-800 text-xs space-y-1">
                  <div className="font-semibold text-slate-300">Immutable Historical Approval Record</div>
                  {detailData.approvals.map((ap) => (
                    <div key={ap.id} className="text-slate-400">
                      {ap.decision} by <span className="text-slate-200">{ap.approver_name}</span> ({ap.approver_role})
                      {ap.was_override ? ` [OVERRIDE: ${ap.override_reason}]` : ''} · Risk: {ap.risk_at_approval}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>

      {/* Question Modification & Evidence History Drawer */}
      <Drawer
        open={historyOpen && Boolean(activeAns)}
        onClose={() => setHistoryOpen(false)}
        title={`Q${activeAns?.question_index || ''} History & Evidence Lineage`}
        side="right"
      >
        {activeAns && (
          <div className="space-y-4 text-xs">
            <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-1">
              <div className="font-semibold text-slate-200">{activeAns.question_text}</div>
              <div className="text-slate-400">
                Current Status: <span className="text-slate-200">{formatLabel(activeAns.answer_status)}</span> ·{' '}
                Risk: <span className="text-slate-200">{formatLabel(activeAns.risk_level)}</span> ·{' '}
                Validity: <span className="text-slate-200">{formatLabel(activeAns.validity_status)}</span>
              </div>
              {activeAns.updated_at && (
                <div className="text-slate-500">
                  Last Updated: {new Date(activeAns.updated_at).toLocaleString()}
                </div>
              )}
            </div>

            {(detailData?.approvals || []).length > 0 && (
              <div className="space-y-2">
                <div className="font-semibold uppercase text-slate-400">Approval Decisions</div>
                {detailData.approvals.map((ap) => (
                  <div key={ap.id} className="bg-slate-950 border border-emerald-900/50 rounded-lg p-2.5 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <StatusChip status={ap.decision} />
                      <span className="text-slate-400">
                        {ap.created_at ? new Date(ap.created_at).toLocaleString() : '—'}
                      </span>
                    </div>
                    <div className="text-slate-200">
                      {ap.approver_name} ({formatLabel(ap.approver_role)}) · Risk: {formatLabel(ap.risk_at_approval)}
                    </div>
                    {ap.was_override && (
                      <div className="text-amber-300">Override Reason: {ap.override_reason}</div>
                    )}
                    {ap.notes && <div className="text-slate-400">Notes: {ap.notes}</div>}
                    {ap.approved_text && (
                      <div className="text-slate-400 italic break-words">
                        Snapshot: "{String(ap.approved_text).slice(0, 180)}"
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {(detailData?.task_history || []).length > 0 && (
              <div className="space-y-2">
                <div className="font-semibold uppercase text-slate-400">Evidence Tasks &amp; Requests</div>
                {detailData.task_history.map((t) => (
                  <div key={t.id} className="bg-slate-950 border border-slate-800 rounded-lg p-2.5 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-blue-300">{t.title}</span>
                      <StatusChip status={t.status} />
                    </div>
                    <div className="text-slate-400">
                      {formatLabel(t.task_type)} · Priority: {formatLabel(t.priority)}
                      {t.assigned_owner ? ` · Owner: ${t.assigned_owner}` : ''}
                    </div>
                    {t.resolved_by_version_id && (
                      <div className="text-emerald-300">Resolved with uploaded evidence document</div>
                    )}
                    {t.created_at && (
                      <div className="text-slate-500">{new Date(t.created_at).toLocaleString()}</div>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2">
              <div className="font-semibold uppercase text-slate-400">Modification Timeline</div>
              {(detailData?.audit_history || []).length === 0 ? (
                <div className="bg-slate-950 border border-slate-800 rounded-lg p-2.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-100">Initial Seed / Draft Baseline</span>
                    <span className="text-slate-400">
                      {activeAns.created_at ? new Date(activeAns.created_at).toLocaleString() : 'Seeded'}
                    </span>
                  </div>
                  <div className="text-slate-400">
                    Generator: {activeAns.model_info?.generator_model || 'Deterministic Mock / Gemini'} ·{' '}
                    Claims decomposed: {claims.length}
                  </div>
                  {activeAns.draft_text && (
                    <div className="text-slate-300 break-words">
                      Draft: "{String(activeAns.draft_text).slice(0, 200)}"
                    </div>
                  )}
                </div>
              ) : (
                detailData.audit_history.map((h, i) => (
                  <div key={i} className="bg-slate-950 border border-slate-800 rounded-lg p-2.5 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="font-semibold text-slate-100">{formatLabel(h.action)}</span>
                      <span className="text-slate-400">
                        {h.created_at ? new Date(h.created_at).toLocaleString() : '—'}
                      </span>
                    </div>
                    <div className="text-slate-400">
                      By {h.actor} ({formatLabel(h.actor_role)})
                    </div>
                    {h.payload && Object.keys(h.payload).length > 0 && (
                      <div className="text-slate-300 space-y-0.5 break-words pt-1 border-t border-slate-800/70">
                        {h.payload.answer_status && (
                          <div>
                            Status: {formatLabel(h.payload.answer_status)}
                            {h.payload.risk_level ? ` · Risk: ${formatLabel(h.payload.risk_level)}` : ''}
                            {h.payload.auditor_verdict ? ` · Auditor: ${formatLabel(h.payload.auditor_verdict)}` : ''}
                          </div>
                        )}
                        {h.payload.reason && <div>Reason: {h.payload.reason}</div>}
                        {h.payload.override_reason && <div>Override Reason: {h.payload.override_reason}</div>}
                        {h.payload.attestation_reason && <div>Attestation: {h.payload.attestation_reason}</div>}
                        {h.payload.attestation_info?.label && (
                          <div className="text-amber-300">{h.payload.attestation_info.label}</div>
                        )}
                        {h.payload.filename && <div>Evidence file: {h.payload.filename}</div>}
                        {h.payload.text && (
                          <div className="text-slate-400">Text: "{String(h.payload.text).slice(0, 220)}"</div>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            {claims.some((c) => c.doc_title) && (
              <div className="space-y-2">
                <div className="font-semibold uppercase text-slate-400">Linked Evidence Citations</div>
                {claims
                  .filter((c) => c.doc_title)
                  .map((c, idx) => (
                    <div key={c.id || idx} className="bg-slate-950 border border-slate-800 rounded-lg p-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-blue-300">{c.doc_title}</span>
                        <StatusChip status={c.status} />
                      </div>
                      <div className="text-slate-400">
                        {c.page_or_section}
                        {c.evidence_date ? ` · Date: ${c.evidence_date}` : ''}
                        {c.expiry_date ? ` · Expiry: ${c.expiry_date}` : ''}
                      </div>
                    </div>
                  ))}
              </div>
            )}

            {(detailData?.evidence_history || []).length > 0 && (
              <div className="space-y-2">
                <div className="font-semibold uppercase text-slate-400">Source Document Events</div>
                {detailData.evidence_history.map((eh, idx) => (
                  <div key={idx} className="bg-slate-950 border border-slate-800 rounded-lg p-2.5 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-200">{formatLabel(eh.action)}</span>
                      <span className="text-slate-400">
                        {eh.created_at ? new Date(eh.created_at).toLocaleString() : '—'}
                      </span>
                    </div>
                    <div className="text-slate-400">
                      {eh.actor} ({formatLabel(eh.actor_role)})
                      {eh.payload?.filename ? ` · ${eh.payload.filename}` : ''}
                      {eh.payload?.version_number ? ` · v${eh.payload.version_number}` : ''}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Drawer>

      {/* Reject Reason Dialog */}
      <ConfirmDialog
        open={rejectModalOpen}
        title={`Reject Q${activeAns?.question_index || ''}`}
        confirmLabel="Confirm Reject"
        variant="danger"
        loading={busyAction === 'reject'}
        onCancel={() => setRejectModalOpen(false)}
        onConfirm={handleRejectSubmit}
        body={
          <div className="space-y-2">
            <p className="text-xs text-slate-400">Provide a brief rejection reason for the audit trail.</p>
            <textarea
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="e.g., Evidence is expired or contradicts SLA."
              className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2.5 text-sm text-white"
            />
          </div>
        }
      />

      {/* Request Evidence Dialog */}
      <ConfirmDialog
        open={evidenceModalOpen}
        title="Create Evidence Request Task"
        confirmLabel="Create Request"
        variant="primary"
        loading={busyAction === 'evidence'}
        onCancel={() => setEvidenceModalOpen(false)}
        onConfirm={handleRequestEvidence}
        body={
          <div className="space-y-2">
            <p className="text-xs text-slate-400">
              Describe the missing policy, certificate, or report needed from the Admin team.
            </p>
            <textarea
              rows={3}
              value={evidenceDesc}
              onChange={(e) => setEvidenceDesc(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2.5 text-sm text-white"
            />
          </div>
        }
      />

      {/* Keyboard Shortcuts Help */}
      <ConfirmDialog
        open={helpOpen}
        title="Reviewer Keyboard Shortcuts"
        confirmLabel="Got it"
        onCancel={() => setHelpOpen(false)}
        onConfirm={() => setHelpOpen(false)}
        body={
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div><kbd className="px-1.5 py-0.5 bg-slate-800 rounded">J</kbd> Next question</div>
            <div><kbd className="px-1.5 py-0.5 bg-slate-800 rounded">K</kbd> Previous question</div>
            <div><kbd className="px-1.5 py-0.5 bg-slate-800 rounded">A</kbd> Approve (when unblocked)</div>
            <div><kbd className="px-1.5 py-0.5 bg-slate-800 rounded">R</kbd> Reject with reason</div>
            <div><kbd className="px-1.5 py-0.5 bg-slate-800 rounded">E</kbd> Focus edit box</div>
            <div><kbd className="px-1.5 py-0.5 bg-slate-800 rounded">?</kbd> Toggle shortcuts</div>
          </div>
        }
      />
    </div>
  );
}
