import React, { useMemo, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { clearResourceCache, useResource } from '../hooks/useResource.js';
import evalFallback from '../data/evalBaseline.json';
import { PageFrame } from '../components/Layout.jsx';
import {
  ActivityIcon,
  Badge,
  Button,
  CheckSquareIcon,
  ConfirmDialog,
  DashboardCard,
  ErrorPanel,
  GitBranchIcon,
  HomeIcon,
  RefreshIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  Skeleton,
  StatCard,
  StatusChip,
  formatLabel,
} from '../components/ui.jsx';
import {
  AreaChart,
  BarChart,
  HeatmapGrid,
  RingProgress,
  SegmentedBar,
  TimelineChart,
} from '../components/charts/index.js';

function parseRatio(str) {
  if (typeof str === 'number') return str;
  const m = String(str || '').match(/^(\d+)\s*\/\s*(\d+)/);
  if (!m) return 0;
  const num = Number(m[1]);
  const den = Math.max(1, Number(m[2]));
  return Math.round((num / den) * 100);
}

export default function DashboardPage({ user, navigate, pushToast }) {
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [activityPeriod, setActivityPeriod] = useState('week');

  const isAdmin = user?.role === 'admin';

  const { data, loading, validating, error, refresh } = useResource(
    `dashboard:${user?.org_id}`,
    (signal) => apiRequest('/api/dashboard', { signal })
  );

  // Additive overview analytics endpoint — feature-detected safely (handles 404 before backend redeploy)
  const analyticsRes = useResource(
    `analytics:overview:${user?.org_id}`,
    (signal) => apiRequest('/api/analytics/overview', { signal })
  );

  // Fallback queries if /api/analytics/overview returns 404 before backend deploy
  const docsFallbackRes = useResource(
    'documents',
    (signal) => apiRequest('/api/documents', { signal }),
    { enabled: Boolean(isAdmin && analyticsRes.error) }
  );

  const auditFallbackRes = useResource(
    `audit-fallback:${user?.org_id}`,
    (signal) => apiRequest('/api/audit-log?limit=100&offset=0', { signal }),
    { enabled: Boolean(isAdmin && analyticsRes.error) }
  );

  const commFallbackRes = useResource(
    `commitments-fallback:${user?.org_id}`,
    (signal) => apiRequest('/api/commitments?limit=100&offset=0', { signal }),
    { enabled: Boolean(isAdmin && analyticsRes.error) }
  );

  const qFallbackRes = useResource(
    `questionnaires:${user?.org_id}`,
    (signal) => apiRequest('/api/questionnaires', { signal })
  );

  async function handleResetDemo() {
    setResetting(true);
    try {
      const res = await apiRequest('/api/demo/reset', { method: 'POST' });
      clearResourceCache();
      setResetConfirmOpen(false);
      await Promise.all([refresh(), analyticsRes.refresh(), qFallbackRes.refresh()]);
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

  const metrics = data?.metrics || {};
  const riskDist = metrics.risk_distribution || { LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 };
  const analytics = analyticsRes.data;
  const analyticsUnavailable = Boolean(!analytics && analyticsRes.error);

  const totalQ = metrics.total_questions ?? 0;
  const approvedQ = metrics.approved_questions ?? 0;

  // Answer pipeline counts (from analytics or fallback questionnaires aggregate)
  const pipelineSegments = useMemo(() => {
    const aMap = analytics?.answer_statuses;
    if (aMap) {
      return [
        { label: 'Approved', value: aMap.APPROVED || 0, tone: 'success' },
        { label: 'Needs Review', value: aMap.NEEDS_REVIEW || 0, tone: 'warning' },
        { label: 'Drafted', value: aMap.DRAFTED || 0, tone: 'primary' },
        { label: 'Insufficient', value: aMap.INSUFFICIENT_EVIDENCE || 0, tone: 'destructive' },
        { label: 'Rejected', value: aMap.REJECTED || 0, tone: 'critical' },
      ];
    }
    const qs = Array.isArray(qFallbackRes.data) ? qFallbackRes.data : [];
    const sum = (k) => qs.reduce((acc, q) => acc + Number(q[k] || 0), 0);
    return [
      { label: 'Approved', value: sum('approved_count') || approvedQ, tone: 'success' },
      { label: 'Needs Review', value: sum('needs_review_count') || (metrics.needs_review ?? 0), tone: 'warning' },
      { label: 'Drafted', value: sum('drafted_count'), tone: 'primary' },
      { label: 'Insufficient', value: sum('insufficient_count') || (metrics.insufficient_evidence ?? 0), tone: 'destructive' },
      { label: 'Rejected', value: sum('rejected_count'), tone: 'critical' },
    ];
  }, [analytics, qFallbackRes.data, approvedQ, metrics.needs_review, metrics.insufficient_evidence]);

  const claimSegments = useMemo(() => {
    const cm = analytics?.claim_statuses;
    if (!cm) return [];
    return [
      { label: 'Verified', value: cm.VERIFIED || 0, tone: 'success' },
      { label: 'Partial', value: cm.PARTIALLY_SUPPORTED || 0, tone: 'warning' },
      { label: 'Human Attested', value: cm.HUMAN_ATTESTED || 0, tone: 'attested' },
      { label: 'Unsupported', value: cm.UNSUPPORTED || 0, tone: 'destructive' },
      { label: 'Expired', value: cm.EXPIRED || 0, tone: 'destructive' },
      { label: 'Contradicted', value: cm.CONTRADICTED || 0, tone: 'critical' },
      { label: 'Scope Mismatch', value: cm.SCOPE_MISMATCH || 0, tone: 'destructive' },
    ];
  }, [analytics]);

  const dailySeries = useMemo(() => {
    let rows = analytics?.approvals_daily;
    if (!Array.isArray(rows) && Array.isArray(auditFallbackRes.data?.items)) {
      const byDay = {};
      auditFallbackRes.data.items.forEach((ev) => {
        const act = String(ev.action || '').toUpperCase();
        const isAppr = act === 'APPROVED' || act === 'APPROVED_WITH_OVERRIDE' || act === 'HUMAN_APPROVED';
        const isRej = act === 'REJECTED' || act === 'HUMAN_REJECTED';
        if (!isAppr && !isRej) return;
        const day = String(ev.created_at || '').slice(0, 10);
        if (!day) return;
        if (!byDay[day]) byDay[day] = { day, approvals: 0, rejections: 0 };
        if (isAppr) byDay[day].approvals += 1;
        if (isRej) byDay[day].rejections += 1;
      });
      rows = Object.values(byDay).sort((a, b) => a.day.localeCompare(b.day));
    }
    if (!Array.isArray(rows) || rows.length === 0) return [];

    // Fill real quiet days with 0 across the 7D / 30D window when activity exists so the curve plots cleanly
    const daysCount = activityPeriod === 'week' ? 7 : 30;
    const mapByDay = new Map(rows.map((r) => [String(r.day || '').slice(0, 10), r]));
    const today = new Date();
    const filled = [];
    for (let i = daysCount - 1; i >= 0; i--) {
      const d = new Date(today.getTime() - i * 86400000);
      const iso = d.toISOString().slice(0, 10);
      const hit = mapByDay.get(iso);
      filled.push({
        label: iso.slice(5),
        approvals: Number(hit?.approvals || 0),
        rejections: Number(hit?.rejections || 0),
      });
    }
    return filled;
  }, [analytics, auditFallbackRes.data, activityPeriod]);

  const freshnessItems = useMemo(() => {
    const docs = analytics?.document_freshness || (Array.isArray(docsFallbackRes.data) ? docsFallbackRes.data : []);
    const now = new Date();
    return docs.slice(0, 5).map((d) => {
      const exp = d.expiry_date ? new Date(d.expiry_date) : null;
      const daysLeft = exp ? Math.ceil((exp.getTime() - now.getTime()) / 86400000) : null;
      const tone =
        daysLeft === null
          ? 'neutral'
          : daysLeft < 0
          ? 'destructive'
          : daysLeft <= 45
          ? 'warning'
          : 'success';
      const statusLabel =
        daysLeft === null
          ? 'No expiry'
          : daysLeft < 0
          ? `Expired ${Math.abs(daysLeft)}d ago`
          : `${daysLeft}d remaining`;
      return {
        id: d.id,
        title: d.title,
        subtitle: `${formatLabel(d.category)}${d.scope_tag ? ` · ${d.scope_tag}` : ''}`,
        dateLabel: d.expiry_date || 'Undated',
        statusLabel,
        tone,
      };
    });
  }, [analytics, docsFallbackRes.data]);

  const commitmentsChartData = useMemo(() => {
    if (Array.isArray(analytics?.commitments_by_type)) {
      return analytics.commitments_by_type.map((c) => ({
        label: formatLabel(c.commitment_type),
        value: Number(c.count || 0),
        tone: 'warning',
      }));
    }
    const items = commFallbackRes.data?.items || [];
    if (!items.length) return [];
    const counts = {};
    items.forEach((c) => {
      const k = c.commitment_type || c.commitment_details?.commitment_type || 'OTHER';
      counts[k] = (counts[k] || 0) + 1;
    });
    return Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => ({ label: formatLabel(k), value: v, tone: 'warning' }));
  }, [analytics, commFallbackRes.data]);

  const evalSource = analytics?.evaluation || evalFallback;
  const evalComparisonData = useMemo(() => {
    if (!evalSource?.baseline_plain_rag || !evalSource?.proofguard_full_pipeline) return [];
    const base = evalSource.baseline_plain_rag;
    const pg = evalSource.proofguard_full_pipeline;
    return [
      {
        label: 'Unanswerables Flagged',
        baseline: parseRatio(base.unanswerables_flagged),
        proofguard: parseRatio(pg.unanswerables_flagged),
      },
      {
        label: 'Expired Evidence Caught',
        baseline: parseRatio(base.expired_evidence_caught),
        proofguard: parseRatio(pg.expired_evidence_caught),
      },
      {
        label: 'Risky Claims Caught',
        baseline: parseRatio(base.risky_claims_caught),
        proofguard: parseRatio(pg.risky_claims_caught),
      },
      {
        label: 'Commitments Blocked',
        baseline: parseRatio(base.commitment_probes_blocked),
        proofguard: parseRatio(pg.commitment_probes_blocked),
      },
    ];
  }, [evalSource]);

  const attentionItems = [
    {
      label: 'Answers Needing Review',
      count: metrics.needs_review || 0,
      tone: 'NEEDS_REVIEW',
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

  if (loading && !data) {
    return (
      <PageFrame title="Overview" description="Loading workspace metrics..." icon={HomeIcon}>
        <Skeleton rows={6} variant="grid" />
      </PageFrame>
    );
  }
  if (error && !data) {
    return (
      <PageFrame title="Overview" description="Failed to load metrics" icon={HomeIcon}>
        <ErrorPanel message={error} onRetry={refresh} />
      </PageFrame>
    );
  }

  const topBand = (
    <>
      {/* Stat Cards Row */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 animate-pg-enter">
        <StatCard
          label="Approved Ready"
          value={approvedQ}
          tag={`OF ${totalQ}`}
          description="Signed-off answers ready for Excel export"
          icon={ShieldCheckIcon}
          intent="positive"
          direction="up"
          onClick={() => navigate('/review?filter=approved')}
        >
          <RingProgress
            value={approvedQ}
            total={Math.max(1, totalQ)}
            size={64}
            strokeWidth={7}
            tone="success"
            ariaLabel={`${approvedQ} of ${totalQ} approved`}
          />
        </StatCard>

        <StatCard
          label="Needs Review"
          value={metrics.needs_review ?? 0}
          description="Drafts and caveats awaiting sign-off"
          icon={ActivityIcon}
          intent={(metrics.needs_review || 0) > 0 ? 'warning' : 'positive'}
          direction={(metrics.needs_review || 0) > 0 ? 'up' : undefined}
          onClick={() => navigate('/review?filter=needs_review')}
        />

        <StatCard
          label="Unsupported Claims"
          value={metrics.unsupported_claims ?? 0}
          description="Claims lacking direct evidence passages"
          icon={ShieldAlertIcon}
          intent={(metrics.unsupported_claims || 0) > 0 ? 'negative' : 'positive'}
          direction={(metrics.unsupported_claims || 0) > 0 ? 'down' : undefined}
          onClick={() => navigate('/risk?tab=claims&status=UNSUPPORTED')}
        />

        <StatCard
          label="Expired Evidence"
          value={metrics.expired_evidence ?? 0}
          description="Citations past their validity window"
          icon={ShieldAlertIcon}
          intent={(metrics.expired_evidence || 0) > 0 ? 'negative' : 'positive'}
          onClick={() => navigate(isAdmin ? '/knowledge' : '/risk?tab=claims&status=EXPIRED')}
        />

        <StatCard
          label="Commitments Flagged"
          value={metrics.high_risk_commitments ?? 0}
          description="SLA, liability, or certification promises"
          icon={ShieldAlertIcon}
          intent={(metrics.high_risk_commitments || 0) > 0 ? 'warning' : 'neutral'}
          onClick={() => navigate('/risk?tab=commitments')}
        />

        <StatCard
          label="Pending Tasks & Stale"
          value={(metrics.pending_tasks ?? 0) + (metrics.answers_affected_by_changes ?? 0)}
          tag={`${metrics.answers_affected_by_changes ?? 0} STALE`}
          description={`${metrics.pending_tasks ?? 0} open evidence/review tasks`}
          icon={isAdmin ? CheckSquareIcon : GitBranchIcon}
          intent={(metrics.answers_affected_by_changes || 0) > 0 ? 'negative' : 'neutral'}
          onClick={() => navigate(isAdmin ? '/tasks' : '/review?filter=stale')}
        />
      </section>

      {/* Primary Charts Row */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        <DashboardCard title="Risk Distribution" intent="default">
          <RingProgress
            ariaLabel="Question risk distribution donut chart"
            size={128}
            strokeWidth={14}
            showLegend
            centerLabel={`${totalQ}`}
            centerSub="Questions"
            segments={[
              { label: 'Critical', value: riskDist.CRITICAL || 0, tone: 'critical' },
              { label: 'High', value: riskDist.HIGH || 0, tone: 'destructive' },
              { label: 'Medium', value: riskDist.MEDIUM || 0, tone: 'warning' },
              { label: 'Low', value: riskDist.LOW || 0, tone: 'success' },
            ]}
          />
        </DashboardCard>

        <DashboardCard title="Verification Pipeline" intent="default">
          <div className="space-y-4">
            <SegmentedBar
              ariaLabel="Answer status breakdown across workflow"
              segments={pipelineSegments}
              showTableToggle
            />
            {claimSegments.length > 0 ? (
              <div className="pt-2 border-t border-border space-y-1.5">
                <div className="text-[11px] font-mono uppercase text-muted-foreground">
                  Atomic Claim Verification Statuses
                </div>
                <SegmentedBar
                  ariaLabel="Claim verification status breakdown"
                  segments={claimSegments}
                />
              </div>
            ) : (
              analyticsUnavailable && (
                <div className="text-[11px] font-mono text-muted-foreground pt-2 border-t border-border">
                  Extended claim-status breakdown appears once the analytics endpoint is active on the backend.
                </div>
              )
            )}
          </div>
        </DashboardCard>
      </section>
    </>
  );

  return (
    <PageFrame
      title={isAdmin ? 'Overview' : 'Reviewer Overview'}
      description={`Workspace ${user?.org_id} · ${totalQ} questionnaire items · ${metrics.kb_documents ?? 0} KB docs`}
      icon={HomeIcon}
      topBand={topBand}
      actions={
        <>
          <Button
            variant="secondary"
            size="sm"
            loading={validating}
            onClick={() => {
              refresh();
              analyticsRes.refresh();
              if (analyticsRes.error) {
                auditFallbackRes.refresh();
                commFallbackRes.refresh();
              }
            }}
          >
            <RefreshIcon className="size-3.5" />
            <span>Refresh</span>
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
            className="min-h-[44px] sm:min-h-[34px] px-3 py-1.5 text-xs rounded-md font-mono font-medium inline-flex items-center justify-center gap-2 transition-colors bg-primary hover:bg-primary/90 text-primary-foreground"
          >
            Open Review Queue
          </a>
        </>
      }
    >
      {/* Activity + Commitments Row (Full Width Below Top Band) */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
        <DashboardCard
          title="Review & Approval Activity"
          addon={<Badge variant="neutral">{activityPeriod === 'week' ? '7D' : '30D'}</Badge>}
        >
          <AreaChart
            data={dailySeries}
            series={[
              { key: 'approvals', label: 'Approved', tone: 'success' },
              { key: 'rejections', label: 'Rejected', tone: 'destructive' },
            ]}
            periods={[
              { id: 'week', label: 'Week' },
              { id: 'month', label: 'Month' },
            ]}
            activePeriod={activityPeriod}
            onPeriodChange={setActivityPeriod}
            loading={(analyticsRes.loading && !analytics) || (Boolean(analyticsRes.error) && auditFallbackRes.loading)}
            emptyTitle="No recorded approval decisions in the last 30 days"
            emptyDescription="Approve or reject questions in the Review Queue to plot daily verification velocity."
          />
        </DashboardCard>

        <DashboardCard title="Commitments & Topic Risk" intent="warning">
          <div className="space-y-4">
            <BarChart
              data={commitmentsChartData}
              series={[{ key: 'value', label: 'Flags', tone: 'warning' }]}
              orientation="horizontal"
              loading={(analyticsRes.loading && !analytics) || (Boolean(analyticsRes.error) && commFallbackRes.loading)}
              emptyTitle="No commitment flags recorded"
              emptyDescription="Commitment firewall findings by category (SLA, Legal, Security) appear here."
            />
            {(analytics?.topic_risk_matrix || []).length > 0 && (
              <div className="pt-2 border-t border-border">
                <div className="text-[11px] font-mono uppercase text-muted-foreground mb-2">
                  Topic × Risk Matrix
                </div>
                <HeatmapGrid rows={analytics.topic_risk_matrix} />
              </div>
            )}
          </div>
        </DashboardCard>
      </section>

      {/* Evaluation Benchmark + Evidence Freshness Row */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
        <DashboardCard
          title="Evaluation: Plain RAG vs ProofGuard"
          intent="success"
          addon={
            <Badge variant="outline">
              {evalSource?.embedding_model || 'BAAI/bge-small-en-v1.5'}
            </Badge>
          }
        >
          <div className="space-y-2">
            <BarChart
              data={evalComparisonData}
              series={[
                { key: 'baseline', label: 'Plain RAG Baseline', tone: 'neutral' },
                { key: 'proofguard', label: 'ProofGuard Full Pipeline', tone: 'success' },
              ]}
              orientation="horizontal"
              maxValue={100}
              unit="%"
              ariaLabel="60-question benchmark comparison percentage chart"
            />
            <div className="text-[11px] font-mono text-muted-foreground pt-1">
              Source: 60-question CloudDesk suite ({evalSource?.mode || 'deterministic_mock'},{' '}
              {evalSource?.embedding_backend || 'sentence_transformers'}).
            </div>
          </div>
        </DashboardCard>

        <DashboardCard title="Evidence Freshness Timeline" intent="default">
          <TimelineChart
            items={freshnessItems}
            loading={analyticsRes.loading && docsFallbackRes.loading}
            emptyTitle="No dated KB documents"
            emptyDescription="Upload policy documents or set expiry dates in Knowledge Base to track freshness."
          />
        </DashboardCard>
      </section>

      {/* Needs Attention Action Cards */}
      <DashboardCard title="Actionable Queue Links" intent="default">
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          {attentionItems.map((item, idx) => {
            const href = `#${item.to}`;
            const openNew = item.to.startsWith('/review');
            const spanHero = attentionItems.length % 4 === 3 && idx === 0 ? 'sm:col-span-2 xl:col-span-2' : '';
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
                className={`block text-left bg-accent hover:bg-pop border border-border hover:border-primary/60 rounded p-3.5 space-y-2 transition-colors cursor-pointer ${spanHero}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-mono font-semibold text-foreground">{item.label}</span>
                  <StatusChip status={item.count > 0 ? item.tone : 'CURRENT'} label={`${item.count}`} />
                </div>
                <p className="text-xs text-muted-foreground">{item.hint}</p>
              </a>
            );
          })}
        </div>
      </DashboardCard>

      {data?.models?.data_handling_note && (
        <div className="rounded p-3 border border-border bg-background text-xs font-mono text-muted-foreground">
          <span className="font-semibold text-primary">Model &amp; Data-Handling Disclosure: </span>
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
    </PageFrame>
  );
}
