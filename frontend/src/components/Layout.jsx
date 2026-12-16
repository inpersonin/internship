import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { prefetchResource, useResource } from '../hooks/useResource.js';
import { toHashHref } from '../hooks/useHashRoute.js';
import {
  ActivityIcon,
  BellIcon,
  BookIcon,
  Bullet,
  Badge,
  Button,
  CheckSquareIcon,
  ClipboardListIcon,
  CpuIcon,
  DashboardCard,
  Drawer,
  GitBranchIcon,
  HomeIcon,
  Kbd,
  MenuIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  ProofGuardMark,
  QueueIcon,
  ShieldAlertIcon,
  StatusChip,
  UsersIcon,
} from './ui.jsx';
import { RingProgress, SegmentedBar } from './charts/index.js';

const DENSE_ROUTES = new Set(['review', 'risk', 'knowledge', 'users']);
const LayoutContext = createContext(null);

function prefetchRoute(id, orgId) {
  switch (id) {
    case 'dashboard':
      prefetchResource(`dashboard:${orgId}`, () => apiRequest('/api/dashboard'));
      break;
    case 'review':
      prefetchResource(`questionnaires:${orgId}`, () => apiRequest('/api/questionnaires'));
      break;
    case 'knowledge':
      prefetchResource('documents', () => apiRequest('/api/documents'));
      break;
    case 'questionnaires':
      prefetchResource('questionnaires', () => apiRequest('/api/questionnaires'));
      break;
    case 'risk':
      prefetchResource('/api/claims?limit=25&offset=0', () =>
        apiRequest('/api/claims?limit=25&offset=0')
      );
      break;
    case 'impact':
      prefetchResource('impact:simulations', () => apiRequest('/api/impact/simulations'));
      break;
    case 'tasks':
      prefetchResource('/api/tasks?limit=50&offset=0&status=OPEN', () =>
        apiRequest('/api/tasks?limit=50&offset=0&status=OPEN')
      );
      break;
    case 'users':
      prefetchResource('users', () => apiRequest('/api/users'));
      break;
    default:
      break;
  }
}

export function PageFrame({ title, description, icon: Icon, actions, topBand, children }) {
  const ctx = useContext(LayoutContext);
  const showInlineRightRail = Boolean(ctx?.showDesktopRail && !ctx?.rightRailCollapsed && topBand);
  const showHeaderRailTrigger =
    Boolean(ctx) && (!ctx.showDesktopRail || ctx.rightRailCollapsed);

  return (
    <div className="flex flex-col relative w-full gap-1.5 min-h-full">
      <header className="flex flex-wrap items-center gap-3 px-4 md:px-6 py-3.5 md:py-5 ring-2 ring-pop bg-background rounded-t-lg sticky top-14 lg:top-0 z-20">
        {ctx?.isLeftCollapsed && (
          <button
            type="button"
            onClick={ctx.handleExpandLeft}
            title={ctx.scrollCollapsed ? 'Open navigation menu' : 'Expand sidebar'}
            aria-label={ctx.scrollCollapsed ? 'Open navigation menu' : 'Expand sidebar'}
            className="hidden lg:inline-flex items-center justify-center gap-1.5 min-h-[38px] px-2.5 rounded border border-border bg-accent hover:bg-secondary text-foreground text-xs font-mono cursor-pointer shrink-0 transition-colors"
          >
            <PanelLeftOpenIcon className="size-4" />
            <span className="hidden xl:inline">{ctx.scrollCollapsed ? 'Menu' : 'Sidebar'}</span>
          </button>
        )}
        {Icon && (
          <div className="rounded bg-primary text-primary-foreground size-8 md:size-10 flex items-center justify-center shrink-0">
            <Icon className="size-4 md:size-5" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="text-xl md:text-3xl font-display font-bold leading-none text-foreground truncate">
            {title}
          </h1>
          {description && (
            <p className="text-xs font-mono text-muted-foreground mt-1 truncate">{description}</p>
          )}
        </div>
        {(actions || showHeaderRailTrigger) && (
          <div className="flex flex-wrap items-center gap-2 ml-auto">
            {actions}
            {showHeaderRailTrigger && (
              <Button
                size="sm"
                variant="secondary"
                className="hidden lg:inline-flex"
                onClick={ctx.openRailDrawer}
              >
                <BellIcon className="size-3.5" />
                <span>Telemetry &amp; Alerts</span>
                {ctx.attentionBadgeCount > 0 && <Badge variant="warning">{ctx.attentionBadgeCount}</Badge>}
              </Button>
            )}
          </div>
        )}
      </header>
      <div className="min-h-full flex-1 flex flex-col gap-6 px-3 sm:px-4 md:px-6 py-5 md:py-7 ring-2 ring-pop bg-background rounded-b-lg">
        {topBand && (
          showInlineRightRail ? (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
              <div className="xl:col-span-8 min-w-0 flex flex-col gap-5">{topBand}</div>
              <aside className="hidden xl:block xl:col-span-4 min-w-0">{ctx.rightRailNode}</aside>
            </div>
          ) : (
            <div className="w-full flex flex-col gap-5">{topBand}</div>
          )
        )}
        {children}
      </div>
    </div>
  );
}

function SidebarNav({ groups, currentPage, counts, orgId, onSelect }) {
  return (
    <nav className="space-y-4" aria-label="Main navigation">
      {groups.map((grp) => (
        <div key={grp.label} className="space-y-1.5">
          <div className="flex items-center gap-2 px-2 text-[11px] font-mono font-semibold uppercase tracking-wider text-muted-foreground">
            <Bullet size="sm" variant="neutral" />
            <span>{grp.label}</span>
          </div>
          <div className="space-y-1">
            {grp.items.map((item) => {
              const active = currentPage === item.id;
              const badge = item.badgeKey ? counts?.[item.badgeKey] : 0;
              const Icon = item.icon;
              return (
                <a
                  key={item.id}
                  href={toHashHref(item.path)}
                  onMouseEnter={() => prefetchRoute(item.id, orgId)}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                    e.preventDefault();
                    onSelect(item.path);
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 sm:py-2 rounded text-xs font-mono font-medium transition-colors cursor-pointer min-h-[44px] sm:min-h-[38px] ${
                    active
                      ? 'bg-primary text-primary-foreground font-semibold shadow-sm'
                      : 'text-foreground/80 hover:bg-accent hover:text-foreground'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    {Icon && <Icon className="size-4 shrink-0" />}
                    <span className="truncate">{item.label}</span>
                  </span>
                  {badge > 0 && (
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                        active ? 'bg-black/25 text-white' : 'bg-warning/20 text-warning'
                      }`}
                    >
                      {badge}
                    </span>
                  )}
                </a>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );
}

function RightRail({ user, summary, health, dashboardMetrics, onNavigate, onCollapseRightRail }) {
  const counts = summary?.counts || {};
  const activeJobs = summary?.active_jobs || [];
  const isAdmin = user?.role === 'admin';
  const embReady = health?.embedding_status === 'ready';

  const attentionItems = useMemo(
    () => [
      {
        id: 'needs_review',
        title: 'Answers Needing Review',
        count: counts.needs_review || 0,
        tone: 'warning',
        to: '/review?filter=needs_review',
      },
      {
        id: 'unsupported',
        title: 'Unsupported Claims',
        count: counts.unsupported_claims || 0,
        tone: 'destructive',
        to: '/risk?tab=claims&status=UNSUPPORTED',
      },
      {
        id: 'expired',
        title: 'Expired Evidence',
        count: counts.expired_evidence || 0,
        tone: 'destructive',
        to: isAdmin ? '/knowledge' : '/review?filter=expired',
      },
      {
        id: 'stale',
        title: 'Stale Approvals',
        count: counts.stale_answers || 0,
        tone: 'destructive',
        to: '/review?filter=stale',
      },
      ...(isAdmin
        ? [
            {
              id: 'unassigned',
              title: 'Unassigned Tasks',
              count: counts.unassigned_tasks || 0,
              tone: 'warning',
              to: '/tasks',
            },
            {
              id: 'failed_jobs',
              title: 'Failed Background Jobs',
              count: counts.failed_jobs || 0,
              tone: 'destructive',
              to: '/questionnaires',
            },
          ]
        : []),
    ],
    [counts, isAdmin]
  );

  const totalQ = dashboardMetrics?.total_questions || 0;
  const approvedQ = dashboardMetrics?.approved_questions || 0;
  const riskDist = dashboardMetrics?.risk_distribution || {};

  return (
    <div className="space-y-3">
      {/* System Telemetry Widget (replaces template clock) */}
      <DashboardCard
        title="System Telemetry"
        intent={embReady ? 'success' : 'warning'}
        addon={
          <div className="flex items-center gap-1.5">
            <Badge variant={embReady ? 'success' : 'warning'}>
              {health?.status === 'ok' ? (embReady ? 'READY' : 'WARMING') : 'PROBE'}
            </Badge>
            {onCollapseRightRail && (
              <button
                type="button"
                onClick={onCollapseRightRail}
                title="Hide Telemetry & Alerts sidebar"
                aria-label="Hide Telemetry sidebar"
                className="text-[10px] font-mono text-muted-foreground hover:text-foreground px-1.5 py-0.5 rounded border border-border bg-accent cursor-pointer"
              >
                Hide
              </button>
            )}
          </div>
        }
      >
        <div className="space-y-2 text-xs font-mono">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground inline-flex items-center gap-1.5">
              <ActivityIcon className="size-3.5 text-primary" />
              API &amp; DB
            </span>
            <span className="text-foreground">
              {health?.database === 'connected' ? 'Neon Connected' : health ? 'Online' : 'Checking...'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground inline-flex items-center gap-1.5">
              <CpuIcon className="size-3.5 text-primary" />
              Embeddings
            </span>
            <span className="text-foreground truncate max-w-[140px]">
              {health?.embedding_status || 'checking'}
            </span>
          </div>
          {health?.models && (
            <div className="pt-1.5 border-t border-border text-[11px] text-muted-foreground space-y-0.5">
              <div className="truncate">Gen: {health.models.generator_model}</div>
              <div className="truncate">Aud: {health.models.auditor_model}</div>
            </div>
          )}

          {activeJobs.length > 0 && (
            <button
              type="button"
              onClick={() => onNavigate('/questionnaires')}
              className="w-full text-left mt-1.5 p-2 rounded bg-primary/10 border border-primary/50 hover:bg-primary/15 transition-colors cursor-pointer flex items-center gap-3"
            >
              <RingProgress
                value={activeJobs[0].done || 0}
                total={Math.max(1, activeJobs[0].total || 1)}
                size={44}
                strokeWidth={5}
                tone="primary"
                centerLabel={`${activeJobs[0].done || 0}/${activeJobs[0].total || 0}`}
                ariaLabel="Active job progress"
              />
              <div className="min-w-0 flex-1">
                <div className="text-foreground font-semibold truncate">Active Job Running</div>
                <div className="text-[11px] text-muted-foreground truncate">
                  {activeJobs[0].current_label || 'Processing...'}
                </div>
              </div>
            </button>
          )}
        </div>
      </DashboardCard>

      {isAdmin ? (
        <DashboardCard
          title="Needs Attention"
          intent="default"
          addon={
            <Badge variant="secondary">
              {attentionItems.reduce((acc, it) => acc + (it.count > 0 ? 1 : 0), 0)} ACTIVE
            </Badge>
          }
        >
          <div className="space-y-1.5">
            {attentionItems.map((item) => {
              const hasIssues = item.count > 0;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.to)}
                  className="w-full text-left px-2.5 py-2 rounded border border-border bg-accent hover:border-primary/60 transition-colors cursor-pointer flex items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Bullet size="sm" variant={hasIssues ? item.tone : 'success'} />
                    <span className="text-xs font-medium text-foreground truncate">{item.title}</span>
                  </div>
                  <Badge variant={hasIssues ? item.tone : 'neutral'}>{item.count}</Badge>
                </button>
              );
            })}
          </div>
        </DashboardCard>
      ) : (
        <>
          <DashboardCard title="Queue Progress" intent="default">
            <div className="space-y-4">
              <div className="flex items-center justify-center py-1">
                <RingProgress
                  value={approvedQ}
                  total={Math.max(1, totalQ)}
                  size={104}
                  strokeWidth={9}
                  tone="success"
                  centerLabel={`${approvedQ}/${totalQ}`}
                  centerSub="Approved"
                  ariaLabel={`${approvedQ} of ${totalQ} reviewed`}
                />
              </div>
              <SegmentedBar
                ariaLabel="Reviewer queue risk mix"
                segments={[
                  { label: 'Critical', value: riskDist.CRITICAL || 0, tone: 'critical' },
                  { label: 'High', value: riskDist.HIGH || 0, tone: 'destructive' },
                  { label: 'Med', value: riskDist.MEDIUM || 0, tone: 'warning' },
                  { label: 'Low', value: riskDist.LOW || 0, tone: 'success' },
                ]}
              />
            </div>
          </DashboardCard>

          <DashboardCard title="Keyboard Shortcuts" intent="default">
            <div className="grid grid-cols-2 gap-2 text-xs font-mono text-muted-foreground">
              <div className="flex items-center gap-1.5"><Kbd>J</Kbd><span>Next item</span></div>
              <div className="flex items-center gap-1.5"><Kbd>K</Kbd><span>Prev item</span></div>
              <div className="flex items-center gap-1.5"><Kbd>A</Kbd><span>Approve</span></div>
              <div className="flex items-center gap-1.5"><Kbd>R</Kbd><span>Reject</span></div>
              <div className="flex items-center gap-1.5"><Kbd>E</Kbd><span>Edit text</span></div>
              <div className="flex items-center gap-1.5"><Kbd>?</Kbd><span>All keys</span></div>
            </div>
          </DashboardCard>
        </>
      )}
    </div>
  );
}

export default function Layout({
  user,
  route,
  navigate,
  summary,
  health,
  onLogout,
  children,
}) {
  const [navDrawerOpen, setNavDrawerOpen] = useState(false);
  const [railDrawerOpen, setRailDrawerOpen] = useState(false);
  const [manualCollapsed, setManualCollapsed] = useState(false);
  const [scrollCollapsed, setScrollCollapsed] = useState(false);
  const [rightRailCollapsed, setRightRailCollapsed] = useState(false);
  const leftAsideRef = useRef(null);
  const asideBottomRef = useRef(680);

  const isAdmin = user?.role === 'admin';
  const counts = summary?.counts || {};
  const showDesktopRail = !DENSE_ROUTES.has(route.page);
  const isLeftCollapsed = manualCollapsed || scrollCollapsed;

  const dashSnapRes = useResource(
    user ? `dashboard:${user.org_id}` : null,
    (signal) => apiRequest('/api/dashboard', { signal }),
    { enabled: Boolean(user && (!isAdmin || railDrawerOpen)), staleTimeMs: 15000 }
  );

  useEffect(() => {
    if (!isLeftCollapsed && leftAsideRef.current) {
      const rect = leftAsideRef.current.getBoundingClientRect();
      asideBottomRef.current = Math.max(420, Math.round(rect.bottom + window.scrollY));
    }
  }, [isLeftCollapsed, route.page, isAdmin]);

  useEffect(() => {
    let ticking = false;
    const evaluateScroll = () => {
      ticking = false;
      if (window.innerWidth < 1024) {
        setScrollCollapsed(false);
        return;
      }
      if (!isLeftCollapsed && leftAsideRef.current) {
        const rect = leftAsideRef.current.getBoundingClientRect();
        asideBottomRef.current = Math.max(420, Math.round(rect.bottom + window.scrollY));
      }
      const y = window.scrollY;
      const hideAt = Math.max(420, asideBottomRef.current + 12);
      const showAt = Math.max(90, Math.round(asideBottomRef.current * 0.45));
      setScrollCollapsed((prev) => {
        if (!prev && y > hideAt) return true;
        if (prev && y <= showAt) return false;
        return prev;
      });
    };

    const onScroll = () => {
      if (!ticking) {
        ticking = true;
        window.requestAnimationFrame(evaluateScroll);
      }
    };

    evaluateScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [isLeftCollapsed]);

  const handleExpandLeft = useCallback(() => {
    if (scrollCollapsed) {
      setNavDrawerOpen(true);
    } else {
      setManualCollapsed(false);
    }
  }, [scrollCollapsed]);

  const attentionBadgeCount =
    (counts.needs_review || 0) +
    (counts.unsupported_claims || 0) +
    (counts.expired_evidence || 0) +
    (counts.stale_answers || 0) +
    (isAdmin ? (counts.failed_jobs || 0) : 0);

  const navGroups = useMemo(
    () =>
      isAdmin
        ? [
            {
              label: 'Verification',
              items: [
                { id: 'dashboard', path: '/dashboard', label: 'Overview', icon: HomeIcon },
                { id: 'review', path: '/review', label: 'Review Queue', badgeKey: 'needs_review', icon: QueueIcon },
                { id: 'questionnaires', path: '/questionnaires', label: 'Questionnaires', icon: ClipboardListIcon },
              ],
            },
            {
              label: 'Governance',
              items: [
                { id: 'knowledge', path: '/knowledge', label: 'Knowledge Base', icon: BookIcon },
                { id: 'risk', path: '/risk', label: 'Risk Center', badgeKey: 'unsupported_claims', icon: ShieldAlertIcon },
                { id: 'impact', path: '/impact', label: 'Change Impact', icon: GitBranchIcon },
              ],
            },
            {
              label: 'Workspace',
              items: [
                { id: 'tasks', path: '/tasks', label: 'Tasks', badgeKey: 'open_tasks', icon: CheckSquareIcon },
                { id: 'users', path: '/users', label: 'Users', icon: UsersIcon },
              ],
            },
          ]
        : [
            {
              label: 'Verification',
              items: [
                { id: 'review', path: '/review', label: 'Review Queue', badgeKey: 'needs_review', icon: QueueIcon },
              ],
            },
          ],
    [isAdmin]
  );

  const renderSidebarBrand = (allowCollapse = false) => (
    <div className="rounded-lg p-1.5 bg-pop ring-1 ring-border">
      <div className="rounded bg-card p-2.5 flex items-center gap-2.5">
        <div className="size-8 xl:size-9 shrink-0 rounded bg-primary text-primary-foreground flex items-center justify-center">
          <ProofGuardMark className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="font-display font-bold text-sm xl:text-base leading-none text-foreground tracking-wide truncate">
            PROOFGUARD
          </div>
          <div className="text-[10px] font-mono uppercase tracking-widest text-muted-foreground mt-1 truncate">
            Evidence OS
          </div>
        </div>
        {allowCollapse && (
          <button
            type="button"
            onClick={() => setManualCollapsed(true)}
            title="Collapse sidebar"
            aria-label="Collapse sidebar"
            className="hidden lg:inline-flex items-center justify-center size-8 rounded border border-border bg-accent hover:bg-secondary text-muted-foreground hover:text-foreground cursor-pointer shrink-0 transition-colors"
          >
            <PanelLeftCloseIcon className="size-4" />
          </button>
        )}
      </div>
    </div>
  );

  const sidebarFooter = (
    <div className="space-y-2.5 pt-3 border-t border-border">
      <div className="rounded-lg p-1.5 bg-pop ring-1 ring-border">
        <div className="rounded bg-card p-3 space-y-1.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono font-semibold text-foreground truncate">{user?.name}</span>
            <StatusChip status={user?.role} />
          </div>
          <div className="font-mono text-[11px] text-muted-foreground truncate">{user?.email}</div>
          <div className="font-mono text-[11px] text-muted-foreground">Workspace: {user?.org_id}</div>
        </div>
      </div>
      <Button variant="secondary" size="sm" className="w-full" onClick={onLogout}>
        Sign Out
      </Button>
    </div>
  );

  const rightRailNode = useMemo(
    () => (
      <RightRail
        user={user}
        summary={summary}
        health={health}
        dashboardMetrics={dashSnapRes.data?.metrics}
        onNavigate={navigate}
        onCollapseRightRail={() => setRightRailCollapsed(true)}
      />
    ),
    [user, summary, health, dashSnapRes.data?.metrics, navigate]
  );

  const layoutCtxValue = useMemo(
    () => ({
      rightRailNode,
      showDesktopRail,
      rightRailCollapsed,
      isLeftCollapsed,
      scrollCollapsed,
      handleExpandLeft,
      openRailDrawer: () => {
        setRightRailCollapsed(false);
        setRailDrawerOpen(true);
      },
      attentionBadgeCount,
    }),
    [
      rightRailNode,
      showDesktopRail,
      rightRailCollapsed,
      isLeftCollapsed,
      scrollCollapsed,
      handleExpandLeft,
      attentionBadgeCount,
    ]
  );

  return (
    <LayoutContext.Provider value={layoutCtxValue}>
      <div className="min-h-screen bg-muted text-foreground">
        {/* Mobile Header (< lg) */}
        <header className="lg:hidden sticky top-0 z-30 h-14 bg-background/95 border-b border-border px-3 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setNavDrawerOpen(true)}
            aria-label="Open navigation menu"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded border border-border bg-accent text-foreground cursor-pointer"
          >
            <MenuIcon className="size-5" />
          </button>

          <div className="flex items-center gap-2 min-w-0">
            <div className="size-7 rounded bg-primary text-primary-foreground flex items-center justify-center shrink-0">
              <ProofGuardMark className="size-4" />
            </div>
            <span className="font-display font-bold text-base tracking-wide truncate">PROOFGUARD</span>
          </div>

          <button
            type="button"
            onClick={() => setRailDrawerOpen(true)}
            aria-label="Open status and alerts feed"
            className="relative min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded border border-border bg-accent text-foreground cursor-pointer"
          >
            <BellIcon className="size-5" />
            {attentionBadgeCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-warning text-black text-[10px] font-mono font-bold inline-flex items-center justify-center">
                {attentionBadgeCount > 99 ? '99+' : attentionBadgeCount}
              </span>
            )}
          </button>
        </header>

        {/* Navigation Drawer (mobile + desktop when scrolled past sidebar) */}
        <Drawer open={navDrawerOpen} onClose={() => setNavDrawerOpen(false)} title="Navigation" side="left">
          <div className="flex-1 flex flex-col justify-between gap-4">
            <div className="space-y-4">
              {renderSidebarBrand(false)}
              <SidebarNav
                groups={navGroups}
                currentPage={route.page}
                counts={counts}
                orgId={user?.org_id}
                onSelect={(p) => {
                  navigate(p);
                  setNavDrawerOpen(false);
                }}
              />
            </div>
            <div className="space-y-2.5">
              {scrollCollapsed && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full"
                  onClick={() => {
                    setNavDrawerOpen(false);
                    setManualCollapsed(false);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                >
                  Back to top &amp; dock sidebar
                </Button>
              )}
              {sidebarFooter}
            </div>
          </div>
        </Drawer>

        {/* Telemetry & Alerts Sheet */}
        <Drawer open={railDrawerOpen} onClose={() => setRailDrawerOpen(false)} title="Telemetry & Alerts" side="right">
          <RightRail
            user={user}
            summary={summary}
            health={health}
            dashboardMetrics={dashSnapRes.data?.metrics}
            onNavigate={(p) => {
              navigate(p);
              setRailDrawerOpen(false);
            }}
          />
        </Drawer>

        {/* Full-Width Responsive Workspace Shell */}
        <div className="w-full flex items-start gap-4 px-2 sm:px-3 lg:px-4 py-2 lg:py-4">
          {!isLeftCollapsed && (
            <aside
              ref={leftAsideRef}
              className="hidden lg:flex w-60 xl:w-64 shrink-0 flex-col justify-between gap-5"
            >
              <div className="space-y-4">
                {renderSidebarBrand(true)}
                <SidebarNav
                  groups={navGroups}
                  currentPage={route.page}
                  counts={counts}
                  orgId={user?.org_id}
                  onSelect={navigate}
                />
              </div>
              {sidebarFooter}
            </aside>
          )}

          <main className="min-w-0 flex-1">{children}</main>
        </div>
      </div>
    </LayoutContext.Provider>
  );
}
