import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../api/client.js';
import {
  invalidateResourceKey,
  isCacheFresh,
  prefetchResource,
  seedPersistentCache,
  useResource,
} from '../hooks/useResource.js';
import { PageFrame } from '../components/Layout.jsx';
import {
  Badge,
  Bullet,
  Button,
  ConfirmDialog,
  DashboardCard,
  Drawer,
  EmptyState,
  ErrorPanel,
  FilterIcon,
  HelpIcon,
  HistoryIcon,
  Kbd,
  QueueIcon,
  RefreshIcon,
  SearchIcon,
  Skeleton,
  StatusChip,
  formatLabel,
} from '../components/ui.jsx';
import { MeterGroup, RingProgress, SegmentedBar } from '../components/charts/index.js';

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

const CLAIM_GROUP_ORDER = [
  'CONTRADICTED',
  'EXPIRED',
  'SCOPE_MISMATCH',
  'UNSUPPORTED',
  'PARTIALLY_SUPPORTED',
  'HUMAN_ATTESTED',
  'VERIFIED',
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
  const [verifyingMap, setVerifyingMap] = useState({});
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

  const groupedClaims = useMemo(() => {
    const groups = new Map();
    claims.forEach((c) => {
      const st = c.status || 'UNSUPPORTED';
      if (!groups.has(st)) groups.set(st, []);
      groups.get(st).push(c);
    });
    return CLAIM_GROUP_ORDER.filter((st) => groups.has(st))
      .map((st) => [st, groups.get(st)])
      .concat(Array.from(groups.entries()).filter(([st]) => !CLAIM_GROUP_ORDER.includes(st)));
  }, [claims]);

  // Poll any in-flight edit verification jobs in background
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
                  if (next[ansId]?.jobId === info.jobId) delete next[ansId];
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
              if (ansId === selectedId) refreshDetail();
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
              if (ansId === selectedId) refreshDetail();
            }
          } catch {
            // retry on next poll tick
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
                  ? { ...it, answer_status: 'VERIFYING', risk_level: 'MEDIUM', has_edit: true }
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
  }, [items, selectedId, activeAns, isBlocked, hasCriticalCommitment, selectAnswer]); // eslint-disable-line react-hooks/exhaustive-deps

  const blockingReasons = useMemo(() => {
    if (!activeAns) return [];
    const out = [];
    if (isVerifying) {
      out.push('Background verification is running on your latest edit. Approval unlocks once finished.');
      return out;
    }
    if (attBlockedForRole) {
      out.push('This answer attests to a compliance topic without document evidence and requires Admin approval.');
    }
    if (hasCriticalCommitment) {
      out.push('CRITICAL commitment flag is non-overridable. Rewrite the answer to remove the promise.');
    }
    const failed = claims.filter((c) => ['UNSUPPORTED', 'CONTRADICTED', 'EXPIRED', 'SCOPE_MISMATCH'].includes(c.status));
    if (failed.length) {
      out.push(`${failed.length} claim(s) failed evidence checks (${failed.map((c) => c.status).join(', ')}).`);
    }
    if (activeAns.answer_status === 'INSUFFICIENT_EVIDENCE') {
      out.push('Insufficient authoritative evidence found in knowledge base.');
    }
    if (activeAns.auditor_verdict === 'FAILED' && activeAns.auditor_findings?.suggested_correction) {
      out.push(`Auditor guidance: ${activeAns.auditor_findings.suggested_correction}`);
    }
    return out;
  }, [activeAns, claims, hasCriticalCommitment, isVerifying, attBlockedForRole]);

  const queueRiskMix = useMemo(() => {
    const counts = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
    items.forEach((it) => {
      if (counts[it.risk_level] !== undefined) counts[it.risk_level] += 1;
    });
    return counts;
  }, [items]);

  const showMobileDetail = Boolean(selectedId);
  const reviewedCount = listData?.reviewed_count || 0;
  const allTotal = listData?.all_total || 0;

  return (
    <PageFrame
      title="Review Queue"
      description={`${reviewedCount} of ${allTotal} reviewed · Sorted by risk`}
      icon={QueueIcon}
      actions={
        <>
          {lastRefreshedAt && (
            <span className="text-[11px] font-mono text-muted-foreground hidden sm:inline">
              Updated {lastRefreshedAt}
            </span>
          )}
          <Button size="sm" variant="ghost" onClick={() => setHelpOpen(true)}>
            <HelpIcon className="size-3.5" />
            <span>Shortcuts (?)</span>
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
            <RefreshIcon className="size-3.5" />
            <span>{manualRefreshing || listValidating || detailValidating ? 'Refreshing...' : 'Refresh'}</span>
          </Button>
        </>
      }
    >
      {/* Queue Control Panel */}
      <DashboardCard
        title="Queue Controls"
        intent="default"
        addon={
          <div className="flex items-center gap-3">
            <RingProgress
              value={reviewedCount}
              total={Math.max(1, allTotal)}
              size={44}
              strokeWidth={5}
              tone="success"
              centerLabel={`${reviewedCount}/${allTotal}`}
              ariaLabel={`${reviewedCount} of ${allTotal} reviewed`}
            />
          </div>
        }
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <select
              aria-label="Active questionnaire"
              value={effectiveQId}
              onChange={(e) => {
                setSelectedQId(e.target.value);
                setOffset(0);
                selectAnswer('');
              }}
              className="min-h-[44px] sm:min-h-[36px] bg-muted border border-border rounded px-3 py-1.5 text-sm font-mono text-foreground max-w-full"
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

            <div className="relative flex-1 min-w-[180px]">
              <SearchIcon className="size-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search questions..."
                aria-label="Search questions"
                className="w-full min-h-[44px] sm:min-h-[36px] bg-muted border border-border rounded pl-9 pr-3 py-1.5 text-sm text-foreground"
              />
            </div>

            <div className="relative">
              <Button
                size="sm"
                variant={activeExtraFilterCount > 0 ? 'primary' : 'secondary'}
                onClick={() => setFiltersOpen((o) => !o)}
                aria-expanded={filtersOpen}
              >
                <FilterIcon className="size-3.5" />
                <span>More Filters{activeExtraFilterCount > 0 ? ` (${activeExtraFilterCount})` : ''}</span>
              </Button>

              {filtersOpen && (
                <div className="absolute right-0 mt-2 w-72 sm:w-80 z-30 bg-background border border-border rounded-lg p-4 shadow-2xl space-y-3 text-xs font-mono">
                  <div className="flex items-center justify-between border-b border-border pb-2">
                    <span className="font-semibold text-foreground uppercase">Filter Questions</span>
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
                      className="text-primary hover:underline cursor-pointer"
                    >
                      Clear all
                    </button>
                  </div>

                  <div>
                    <label htmlFor="flt-sheet" className="block text-muted-foreground mb-1">Sheet / Topic</label>
                    <select
                      id="flt-sheet"
                      value={sheetFilter}
                      onChange={(e) => { setSheetFilter(e.target.value); setOffset(0); }}
                      className="w-full bg-muted border border-border rounded px-2.5 py-2 text-foreground"
                    >
                      <option value="">All Sheets</option>
                      {(listData?.sheets || []).map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label htmlFor="flt-risk" className="block text-muted-foreground mb-1">Risk Level</label>
                      <select
                        id="flt-risk"
                        value={riskFilter}
                        onChange={(e) => { setRiskFilter(e.target.value); setOffset(0); }}
                        className="w-full bg-muted border border-border rounded px-2 py-2 text-foreground"
                      >
                        <option value="">Any Risk</option>
                        {['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((r) => (
                          <option key={r} value={r}>{formatLabel(r)}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="flt-aud" className="block text-muted-foreground mb-1">Auditor</label>
                      <select
                        id="flt-aud"
                        value={auditorFilter}
                        onChange={(e) => { setAuditorFilter(e.target.value); setOffset(0); }}
                        className="w-full bg-muted border border-border rounded px-2 py-2 text-foreground"
                      >
                        <option value="">Any Verdict</option>
                        {['FAILED', 'PASSED_WITH_CAVEATS', 'PASSED', 'INSUFFICIENT_EVIDENCE'].map((v) => (
                          <option key={v} value={v}>{formatLabel(v)}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="space-y-2 pt-1">
                    <label className="flex items-center gap-2 text-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        checked={onlyCommitments}
                        onChange={(e) => { setOnlyCommitments(e.target.checked); setOffset(0); }}
                        className="h-4 w-4 accent-primary"
                      />
                      <span>Has Commitment Flags</span>
                    </label>
                    <label className="flex items-center gap-2 text-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        checked={onlyAttested}
                        onChange={(e) => { setOnlyAttested(e.target.checked); setOffset(0); }}
                        className="h-4 w-4 accent-primary"
                      />
                      <span>Human Attested Only</span>
                    </label>
                    <label className="flex items-center gap-2 text-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        checked={onlyEdited}
                        onChange={(e) => { setOnlyEdited(e.target.checked); setOffset(0); }}
                        className="h-4 w-4 accent-primary"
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

          <div className="flex flex-wrap gap-1.5">
            {FILTERS.map((f) => (
              <button
                key={f.id || 'all'}
                type="button"
                onClick={() => {
                  setFilter(f.id);
                  setOffset(0);
                }}
                className={`px-3 py-1.5 rounded text-xs font-mono font-medium border transition-colors cursor-pointer min-h-[44px] sm:min-h-[32px] ${
                  filter === f.id
                    ? 'bg-primary border-primary text-primary-foreground'
                    : 'bg-muted border-border text-muted-foreground hover:text-foreground'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {items.length > 0 && (
            <div className="pt-1 border-t border-border">
              <SegmentedBar
                ariaLabel="Risk mix in visible queue"
                segments={[
                  { label: 'Critical', value: queueRiskMix.CRITICAL, tone: 'critical' },
                  { label: 'High', value: queueRiskMix.HIGH, tone: 'destructive' },
                  { label: 'Med', value: queueRiskMix.MEDIUM, tone: 'warning' },
                  { label: 'Low', value: queueRiskMix.LOW, tone: 'success' },
                ]}
              />
            </div>
          )}
        </div>
      </DashboardCard>

      {listError && <ErrorPanel message={listError} onRetry={refreshList} />}

      {/* Two-pane layout on desktop; two-screen navigation on mobile */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Queue */}
        <div className={`lg:col-span-5 space-y-2.5 lg:sticky lg:top-24 lg:self-start ${showMobileDetail ? 'hidden lg:block' : 'block'}`}>
          {((!effectiveQId && (qLoading || !qList)) || (listLoading && !listData)) ? (
            <Skeleton rows={6} />
          ) : items.length === 0 ? (
            <EmptyState
              title="No questions match this filter"
              description="Try clearing the search query or switching filter chips."
            />
          ) : (
            <div className="space-y-2 max-h-[74vh] overflow-y-auto pr-1">
              {items.map((item) => {
                const riskStripe =
                  item.risk_level === 'CRITICAL'
                    ? 'border-l-4 border-l-critical'
                    : item.risk_level === 'HIGH'
                    ? 'border-l-4 border-l-destructive'
                    : item.risk_level === 'MEDIUM'
                    ? 'border-l-4 border-l-warning'
                    : 'border-l-4 border-l-success';
                return (
                  <button
                    key={item.id}
                    type="button"
                    onMouseEnter={() => {
                      if (user?.org_id && !isCacheFresh(`details-bundle:${user.org_id}:${effectiveQId}`, 30000)) {
                        prefetchResource(`answer-detail:${user.org_id}:${item.id}`, () =>
                          apiRequest(`/api/answers/${item.id}`)
                        );
                      }
                    }}
                    onClick={() => selectAnswer(item.id)}
                    className={`w-full text-left p-3.5 rounded border transition-colors cursor-pointer space-y-1.5 ${riskStripe} ${
                      selectedId === item.id
                        ? 'bg-accent border-primary'
                        : 'bg-background border-border hover:border-foreground/30'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-xs font-mono font-semibold text-primary">
                        Q{item.question_index}
                      </span>
                      <div className="flex flex-wrap gap-1">
                        <StatusChip status={item.answer_status} />
                        <StatusChip status={item.risk_level} />
                        {item.validity_status !== 'CURRENT' && <StatusChip status={item.validity_status} />}
                      </div>
                    </div>
                    <div className="text-sm text-foreground line-clamp-2">{item.question_text}</div>
                    {item.commitment_count > 0 && (
                      <div className="text-[11px] font-mono text-warning">
                        {item.commitment_count} commitment flag{item.commitment_count > 1 ? 's' : ''}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {(listData?.total || 0) > limit && (
            <div className="flex items-center justify-between pt-2 text-xs font-mono text-muted-foreground">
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
                  description="Inspect claim-level evidence, 7 confidence sub-scores, commitment flags, and approve or edit answers. Press ? for shortcuts."
                  icon={QueueIcon}
                />
              );
            }
            if (!activeAns && detailError) {
              return <ErrorPanel message={detailError} onRetry={refreshDetail} />;
            }
            if (!activeAns && previewItem) {
              return (
                <DashboardCard
                  title={`Q${previewItem.question_index} · ${previewItem.sheet_name} Row ${previewItem.row_index}`}
                >
                  <div className="space-y-3">
                    <div className="flex flex-wrap gap-1.5">
                      <StatusChip status={previewItem.answer_status} />
                      <StatusChip status={previewItem.risk_level} />
                      {previewItem.validity_status && <StatusChip status={previewItem.validity_status} />}
                    </div>
                    <h3 className="text-base font-semibold text-foreground">{previewItem.question_text}</h3>
                    <Skeleton rows={4} />
                  </div>
                </DashboardCard>
              );
            }
            if (!activeAns && (detailLoading || !detailError)) {
              return <Skeleton rows={5} />;
            }
            return null;
          })()}

          {activeAns ? (
            <DashboardCard
              title={`Q${activeAns.question_index} · ${activeAns.sheet_name} Row ${activeAns.row_index}`}
              intent={
                activeAns.risk_level === 'CRITICAL'
                  ? 'critical'
                  : activeAns.risk_level === 'HIGH'
                  ? 'destructive'
                  : activeAns.risk_level === 'MEDIUM'
                  ? 'warning'
                  : 'success'
              }
              addon={
                <Button size="sm" variant="secondary" onClick={() => setHistoryOpen(true)}>
                  <HistoryIcon className="size-3.5" />
                  <span>
                    History (
                    {Math.max(
                      1,
                      (detailData?.audit_history?.length || 0) +
                        (detailData?.approvals?.length || 0) +
                        (detailData?.task_history?.length || 0) +
                        (detailData?.evidence_history?.length || 0)
                    )}
                    )
                  </span>
                </Button>
              }
            >
              <div className="space-y-5">
                <div className="flex items-center justify-between gap-2 lg:hidden">
                  <Button size="sm" variant="secondary" onClick={() => selectAnswer('')}>
                    Back to queue
                  </Button>
                </div>

                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <StatusChip status={activeAns.answer_status} />
                    <StatusChip status={activeAns.risk_level} />
                    <StatusChip status={activeAns.validity_status} />
                  </div>
                  <h2 className="text-base sm:text-lg font-semibold text-foreground prose-measure">
                    {activeAns.question_text}
                  </h2>
                </div>

                {(detailData?.approvals || []).length > 0 && activeAns.validity_status !== 'CURRENT' && (
                  <div className="bg-destructive/15 border border-destructive/60 rounded p-3 text-xs space-y-1">
                    <div className="font-mono font-semibold text-destructive">
                      Historical Approval Preserved, Current Answer Stale ({activeAns.validity_status})
                    </div>
                    <div className="text-foreground/90">
                      Originally approved by {detailData.approvals[0].approver_name} at{' '}
                      {detailData.approvals[0].risk_at_approval} risk. Revalidate before exporting.
                    </div>
                  </div>
                )}

                {isVerifying && (
                  <div
                    role="status"
                    className="bg-primary/15 border border-primary/60 rounded p-3.5 text-xs font-mono text-foreground flex items-center gap-3"
                  >
                    <span
                      aria-hidden="true"
                      className="h-4 w-4 rounded-full border-2 border-primary border-t-transparent animate-spin shrink-0"
                    />
                    <span>
                      Verifying your edit in the background (claims, commitment firewall, and auditor). You can switch to other questions while this completes.
                    </span>
                  </div>
                )}

                {!isVerifying && activeVerifyErr && (
                  <div
                    role="alert"
                    className="bg-destructive/15 border border-destructive rounded p-3.5 text-xs text-foreground flex flex-wrap items-center justify-between gap-3"
                  >
                    <span>Background verification failed: {activeVerifyErr}</span>
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={busyAction === 'edit'}
                      onClick={() => handleSaveEdit(activeVerify?.text || editText)}
                    >
                      Retry Verification
                    </Button>
                  </div>
                )}

                {blockingReasons.length > 0 && (
                  <div className="bg-warning/10 border border-warning/60 rounded p-3 space-y-1 text-xs">
                    <div className="font-mono font-semibold text-warning uppercase">
                      Why approval is currently blocked
                    </div>
                    {blockingReasons.map((r, i) => (
                      <div key={i} className="text-foreground/90 flex items-start gap-2">
                        <Bullet size="sm" variant="warning" className="mt-1.5" />
                        <span>{r}</span>
                      </div>
                    ))}
                    <div className="text-muted-foreground pt-1">
                      Edit and re-verify the response, request missing evidence, or use Admin Override below if non-critical.
                    </div>
                  </div>
                )}

                {/* Answer Editor (Comfortable sans prose measure) */}
                <div className="space-y-2.5">
                  <label htmlFor="ans-editor" className="block text-xs font-mono text-muted-foreground">
                    Draft / Edited Response (saving re-runs claim verification, commitment firewall, and auditor)
                  </label>
                  <textarea
                    ref={editBoxRef}
                    id="ans-editor"
                    rows={5}
                    value={editText}
                    onChange={(e) => setEditText(e.target.value)}
                    disabled={isVerifying}
                    className="w-full max-w-[72ch] bg-muted border border-border rounded p-3 text-sm font-sans text-foreground leading-relaxed disabled:opacity-60"
                  />

                  <div className="bg-accent border border-border rounded p-3 space-y-2">
                    <label className="flex items-center gap-2.5 text-xs font-mono text-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        checked={attestChecked}
                        disabled={isVerifying}
                        onChange={(e) => setAttestChecked(e.target.checked)}
                        className="h-4 w-4 rounded accent-primary"
                      />
                      <span>Attest without document evidence (human attestation — labeled in exports &amp; audit trail)</span>
                    </label>
                    {attestChecked && (
                      <div className="space-y-1.5 pl-6">
                        <input
                          type="text"
                          value={attestReason}
                          disabled={isVerifying}
                          onChange={(e) => setAttestReason(e.target.value)}
                          placeholder="Required written attestation reason (e.g., Confirmed with Infra Lead)"
                          className="w-full min-h-[44px] sm:min-h-[36px] bg-muted border border-border rounded px-3 py-1.5 text-xs text-foreground"
                        />
                        {attestInvalid && (
                          <div className="text-[11px] font-mono text-warning">
                            Enter at least 5 characters explaining the attestation.
                          </div>
                        )}
                      </div>
                    )}
                    {savedAtt.attested && (
                      <div className="text-xs font-mono text-attested pt-1">
                        Active attestation: {savedAtt.label}
                        {savedAtt.reason ? ` — "${savedAtt.reason}"` : ''}
                        {savedAtt.requires_admin_approval && ' (Compliance topic: Admin approval required)'}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant={isDirty ? 'primary' : 'secondary'}
                      loading={busyAction === 'edit' || isVerifying}
                      disabled={isVerifying || !editText.trim() || attestInvalid}
                      onClick={() => handleSaveEdit()}
                    >
                      {isVerifying ? 'Verifying in Background...' : 'Save & Re-Verify'}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={isVerifying}
                      onClick={() => {
                        setEvidenceDesc(
                          `Provide authoritative evidence to resolve verification gaps on Q${activeAns.question_index}: ${activeAns.question_text}`
                        );
                        setEvidenceModalOpen(true);
                      }}
                    >
                      Request Evidence
                    </Button>
                  </div>
                </div>

                {/* Atomic Claims Grouped by Status */}
                <div className="space-y-2.5">
                  <div className="text-xs font-mono font-semibold uppercase tracking-wide text-muted-foreground">
                    Atomic Claims ({claims.length}) — click to inspect evidence passage
                  </div>
                  {claims.length === 0 ? (
                    <div className="text-xs font-mono text-muted-foreground bg-accent border border-border rounded p-3">
                      {isVerifying
                        ? 'Re-decomposing and checking claims in background...'
                        : 'No claims decomposed (insufficient evidence).'}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {groupedClaims.map(([statusKey, list]) => (
                        <div key={statusKey} className="space-y-1.5">
                          <div className="flex items-center gap-2 text-[11px] font-mono text-muted-foreground uppercase">
                            <span>{formatLabel(statusKey)} ({list.length})</span>
                          </div>
                          {list.map((c) => {
                            const expanded = expandedClaimId === c.id;
                            return (
                              <div key={c.id} className="bg-accent border border-border rounded p-3 space-y-2">
                                <button
                                  type="button"
                                  onClick={() => setExpandedClaimId(expanded ? '' : c.id)}
                                  className="w-full text-left flex items-start justify-between gap-2 cursor-pointer"
                                >
                                  <span className="text-sm text-foreground prose-measure">{c.claim_text}</span>
                                  <StatusChip status={c.status} />
                                </button>
                                {expanded && (
                                  <div className="pt-2 border-t border-border text-xs space-y-2">
                                    {c.rationale && (
                                      <div className="text-warning font-mono">Why: {c.rationale}</div>
                                    )}
                                    {c.status === 'HUMAN_ATTESTED' && (
                                      <div className="text-attested bg-attested/10 border border-attested/40 rounded p-2 font-mono">
                                        {savedAtt.label || `attested by ${savedAtt.attested_by || 'Reviewer'}, no document evidence`}
                                        {savedAtt.reason ? ` — ${savedAtt.reason}` : ''}
                                      </div>
                                    )}
                                    {c.doc_title ? (
                                      <div className="bg-card border border-border rounded p-2.5 space-y-1">
                                        <div className="text-primary font-mono font-semibold">
                                          {c.doc_title} · {c.page_or_section}
                                        </div>
                                        <div className="text-muted-foreground font-mono text-[11px]">
                                          Evidence Date: {c.evidence_date || '—'} · Expiry: {c.expiry_date || '—'} · Scope:{' '}
                                          {c.applicable_scope || 'Unspecified'}
                                        </div>
                                        <p className="text-foreground/90 whitespace-pre-wrap pt-1 prose-measure text-sm">
                                          {c.passage_text}
                                        </p>
                                      </div>
                                    ) : c.status !== 'HUMAN_ATTESTED' ? (
                                      <div className="text-destructive font-mono">No backing passage linked to this claim.</div>
                                    ) : null}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* 7 Confidence Sub-Scores Meter Group */}
                {activeAns.sub_scores && Object.keys(activeAns.sub_scores).length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-mono font-semibold uppercase tracking-wide text-muted-foreground">
                      Confidence Breakdown
                    </div>
                    <MeterGroup subScores={activeAns.sub_scores} />
                  </div>
                )}

                {/* Commitment Flags */}
                {commFlags.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-mono font-semibold text-destructive uppercase">
                      Commitment Firewall — Potential Commitments for Human Review (Not Legal Advice)
                    </div>
                    {commFlags.map((f, i) => (
                      <div key={i} className="bg-destructive/10 border border-destructive/50 rounded p-3 text-xs space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-foreground">
                            {formatLabel(f.commitment_type)} · Reviewer: {formatLabel(f.recommended_reviewer)}
                          </span>
                          <StatusChip
                            status={f.risk_class}
                            label={`${formatLabel(f.risk_class)}${!f.override_allowed ? ' (No Override)' : ''}`}
                          />
                        </div>
                        <div className="text-foreground/90 prose-measure">{f.explanation}</div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Second-Pass Auditor */}
                {activeAns.auditor_findings?.verdict && (
                  <div className="bg-accent border border-border rounded p-3 text-xs space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-foreground">
                        Second-Pass Auditor ({activeAns.auditor_findings.auditor_model})
                      </span>
                      <StatusChip status={activeAns.auditor_findings.verdict} />
                    </div>
                    <div className="text-foreground/85 prose-measure">{activeAns.auditor_findings.challenge}</div>
                    {activeAns.auditor_findings.suggested_correction && (
                      <div className="text-warning font-mono">
                        Suggested fix: {activeAns.auditor_findings.suggested_correction}
                      </div>
                    )}
                    {(activeAns.model_info?.fallback || activeAns.auditor_findings?.fallback) && (
                      <div className="text-[11px] font-mono text-muted-foreground pt-1">
                        Note: Live LLM quota was temporarily rate-limited (429); deterministic grounded lexical fallback completed this check safely.
                      </div>
                    )}
                  </div>
                )}

                {/* Cross-Answer Consistency */}
                {(activeAns.consistency_flags || []).length > 0 && (
                  <div className="bg-warning/10 border border-warning/60 rounded p-3 text-xs text-warning space-y-1">
                    <div className="font-mono font-semibold uppercase">Cross-Answer Consistency Warning</div>
                    {activeAns.consistency_flags.map((cf, i) => (
                      <div key={i}>
                        {cf.topic} (conflicts with Q{cf.conflicts_with_question_index}): {cf.message}
                      </div>
                    ))}
                  </div>
                )}

                {/* Action Footer + Shortcut Hints */}
                <div className="pt-3 border-t border-border space-y-3">
                  {isBlocked && !hasCriticalCommitment && isAdmin && (
                    <input
                      value={overrideReason}
                      onChange={(e) => setOverrideReason(e.target.value)}
                      placeholder="Admin override rationale (logged permanently to audit trail)"
                      className="w-full min-h-[44px] sm:min-h-[36px] bg-muted border border-warning/70 rounded px-3 py-1.5 text-xs text-foreground"
                    />
                  )}
                  <div className="flex flex-wrap items-center gap-2">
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
                    <div className="ml-auto hidden sm:flex items-center gap-2 text-[11px] font-mono text-muted-foreground">
                      <span><Kbd>J</Kbd>/<Kbd>K</Kbd> nav</span>
                      <span><Kbd>A</Kbd> approve</span>
                      <span><Kbd>R</Kbd> reject</span>
                      <span><Kbd>E</Kbd> edit</span>
                    </div>
                  </div>
                </div>

                {(detailData?.approvals || []).length > 0 && (
                  <div className="pt-3 border-t border-border text-xs font-mono space-y-1">
                    <div className="font-semibold text-foreground uppercase">Immutable Historical Approval Record</div>
                    {detailData.approvals.map((ap) => (
                      <div key={ap.id} className="text-muted-foreground">
                        {ap.decision} by <span className="text-foreground">{ap.approver_name}</span> ({ap.approver_role})
                        {ap.was_override ? ` [OVERRIDE: ${ap.override_reason}]` : ''} · Risk: {ap.risk_at_approval}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </DashboardCard>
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
            <div className="bg-accent border border-border rounded p-3 space-y-1">
              <div className="font-semibold text-foreground">{activeAns.question_text}</div>
              <div className="text-muted-foreground font-mono">
                Status: {formatLabel(activeAns.answer_status)} · Risk: {formatLabel(activeAns.risk_level)} · Validity:{' '}
                {formatLabel(activeAns.validity_status)}
              </div>
              {activeAns.updated_at && (
                <div className="text-muted-foreground font-mono text-[11px]">
                  Updated: {new Date(activeAns.updated_at).toLocaleString()}
                </div>
              )}
            </div>

            {(detailData?.approvals || []).length > 0 && (
              <div className="space-y-2">
                <div className="font-mono font-semibold uppercase text-muted-foreground">Approval Decisions</div>
                {detailData.approvals.map((ap) => (
                  <div key={ap.id} className="bg-accent border border-success/40 rounded p-2.5 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <StatusChip status={ap.decision} />
                      <span className="text-muted-foreground font-mono">
                        {ap.created_at ? new Date(ap.created_at).toLocaleString() : '—'}
                      </span>
                    </div>
                    <div className="text-foreground font-mono">
                      {ap.approver_name} ({formatLabel(ap.approver_role)}) · Risk: {formatLabel(ap.risk_at_approval)}
                    </div>
                    {ap.was_override && <div className="text-warning">Override: {ap.override_reason}</div>}
                    {ap.notes && <div className="text-muted-foreground">Notes: {ap.notes}</div>}
                    {ap.approved_text && (
                      <div className="text-muted-foreground italic break-words">
                        Snapshot: "{String(ap.approved_text).slice(0, 180)}"
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {(detailData?.task_history || []).length > 0 && (
              <div className="space-y-2">
                <div className="font-mono font-semibold uppercase text-muted-foreground">Evidence Tasks</div>
                {detailData.task_history.map((t) => (
                  <div key={t.id} className="bg-accent border border-border rounded p-2.5 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-primary">{t.title}</span>
                      <StatusChip status={t.status} />
                    </div>
                    <div className="text-muted-foreground font-mono">
                      {formatLabel(t.task_type)} · Priority: {formatLabel(t.priority)}
                      {t.assigned_owner ? ` · Owner: ${t.assigned_owner}` : ''}
                    </div>
                    {t.resolved_by_version_id && (
                      <div className="text-success font-mono">Resolved with uploaded evidence document</div>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2">
              <div className="font-mono font-semibold uppercase text-muted-foreground">Modification Timeline</div>
              {(detailData?.audit_history || []).length === 0 ? (
                <div className="bg-accent border border-border rounded p-2.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-foreground">Initial Seed / Draft Baseline</span>
                    <span className="text-muted-foreground font-mono">
                      {activeAns.created_at ? new Date(activeAns.created_at).toLocaleString() : 'Seeded'}
                    </span>
                  </div>
                  <div className="text-muted-foreground font-mono">
                    Generator: {activeAns.model_info?.generator_model || 'Deterministic Mock / Gemini'} · Claims: {claims.length}
                  </div>
                  {activeAns.draft_text && (
                    <div className="text-foreground/85 break-words">
                      Draft: "{String(activeAns.draft_text).slice(0, 200)}"
                    </div>
                  )}
                </div>
              ) : (
                detailData.audit_history.map((h, i) => (
                  <div key={i} className="bg-accent border border-border rounded p-2.5 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="font-mono font-semibold text-foreground">{formatLabel(h.action)}</span>
                      <span className="text-muted-foreground font-mono">
                        {h.created_at ? new Date(h.created_at).toLocaleString() : '—'}
                      </span>
                    </div>
                    <div className="text-muted-foreground font-mono">
                      By {h.actor} ({formatLabel(h.actor_role)})
                    </div>
                    {h.payload && Object.keys(h.payload).length > 0 && (
                      <div className="text-foreground/85 space-y-0.5 break-words pt-1 border-t border-border">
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
                          <div className="text-attested">{h.payload.attestation_info.label}</div>
                        )}
                        {h.payload.filename && <div>Evidence file: {h.payload.filename}</div>}
                        {h.payload.text && (
                          <div className="text-muted-foreground">Text: "{String(h.payload.text).slice(0, 220)}"</div>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            {claims.some((c) => c.doc_title) && (
              <div className="space-y-2">
                <div className="font-mono font-semibold uppercase text-muted-foreground">Linked Evidence Citations</div>
                {claims
                  .filter((c) => c.doc_title)
                  .map((c, idx) => (
                    <div key={c.id || idx} className="bg-accent border border-border rounded p-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-primary">{c.doc_title}</span>
                        <StatusChip status={c.status} />
                      </div>
                      <div className="text-muted-foreground font-mono">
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
                <div className="font-mono font-semibold uppercase text-muted-foreground">Source Document Events</div>
                {detailData.evidence_history.map((eh, idx) => (
                  <div key={idx} className="bg-accent border border-border rounded p-2.5 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-medium text-foreground">{formatLabel(eh.action)}</span>
                      <span className="text-muted-foreground font-mono">
                        {eh.created_at ? new Date(eh.created_at).toLocaleString() : '—'}
                      </span>
                    </div>
                    <div className="text-muted-foreground font-mono">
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
            <p className="text-xs text-muted-foreground">Provide a brief rejection reason for the audit trail.</p>
            <textarea
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="e.g., Evidence is expired or contradicts SLA."
              className="w-full bg-muted border border-border rounded p-2.5 text-sm text-foreground"
            />
          </div>
        }
      />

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
            <p className="text-xs text-muted-foreground">
              Describe the missing policy, certificate, or report needed from the Admin team.
            </p>
            <textarea
              rows={3}
              value={evidenceDesc}
              onChange={(e) => setEvidenceDesc(e.target.value)}
              className="w-full bg-muted border border-border rounded p-2.5 text-sm text-foreground"
            />
          </div>
        }
      />

      <ConfirmDialog
        open={helpOpen}
        title="Reviewer Keyboard Shortcuts"
        confirmLabel="Got it"
        onCancel={() => setHelpOpen(false)}
        onConfirm={() => setHelpOpen(false)}
        body={
          <div className="grid grid-cols-2 gap-2.5 text-xs font-mono">
            <div><Kbd>J</Kbd> Next question</div>
            <div><Kbd>K</Kbd> Previous question</div>
            <div><Kbd>A</Kbd> Approve (unblocked)</div>
            <div><Kbd>R</Kbd> Reject with reason</div>
            <div><Kbd>E</Kbd> Focus edit box</div>
            <div><Kbd>?</Kbd> Toggle shortcuts</div>
          </div>
        }
      />
    </PageFrame>
  );
}
