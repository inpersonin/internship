import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { apiRequest } from './api/client.js';
import { useAuth } from './hooks/useAuth.js';
import { useHashRoute } from './hooks/useHashRoute.js';
import {
  invalidateResourceKey,
  isCacheFresh,
  seedPersistentCache,
  useResource,
} from './hooks/useResource.js';
import { ConfirmDialog, Skeleton, ToastContainer, WakingBanner, useToast } from './components/ui.jsx';
import Layout from './components/Layout.jsx';
import LoginPage from './pages/LoginPage.jsx';

// Lazy-load page modules so initial Login/boot payload remains compact
const DashboardPage = lazy(() => import('./pages/DashboardPage.jsx'));
const ReviewerPage = lazy(() => import('./pages/ReviewerPage.jsx'));
const KnowledgePage = lazy(() => import('./pages/KnowledgePage.jsx'));
const QuestionnairesPage = lazy(() => import('./pages/QuestionnairesPage.jsx'));
const RiskCenterPage = lazy(() => import('./pages/RiskCenterPage.jsx'));
const ImpactPage = lazy(() => import('./pages/ImpactPage.jsx'));
const TasksPage = lazy(() => import('./pages/TasksPage.jsx'));
const UsersPage = lazy(() => import('./pages/UsersPage.jsx'));

const ADMIN_ONLY_PAGES = new Set(['knowledge', 'questionnaires', 'impact', 'tasks', 'users']);

export default function App() {
  const { token, user, checking, login, logout } = useAuth();
  const { route, navigate } = useHashRoute();
  const { toasts, pushToast, dismissToast } = useToast();
  const [health, setHealth] = useState(null);
  const [unsavedSim, setUnsavedSim] = useState(null);
  const [pendingNavPath, setPendingNavPath] = useState('');
  const [savingPromptSim, setSavingPromptSim] = useState(false);

  const handleHealthReady = useCallback((res) => {
    setHealth(res);
  }, []);

  useEffect(() => {
    if (!unsavedSim) return;
    const onBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [unsavedSim]);

  const guardedNavigate = useCallback(
    (target) => {
      const normalized = (target || '').replace(/^#/, '');
      const nextPage = normalized.split('?')[0].split('/').filter(Boolean)[0] || 'dashboard';
      if (route.page === 'impact' && unsavedSim && nextPage !== 'impact') {
        setPendingNavPath(target);
        return;
      }
      navigate(target);
    },
    [route.page, unsavedSim, navigate]
  );

  async function handleSaveAndLeaveSim() {
    if (!unsavedSim) {
      const dest = pendingNavPath;
      setPendingNavPath('');
      if (dest) navigate(dest);
      return;
    }
    setSavingPromptSim(true);
    try {
      await apiRequest('/api/impact/simulations', {
        method: 'POST',
        body: unsavedSim,
      });
      invalidateResourceKey('impact:simulations');
      setUnsavedSim(null);
      const dest = pendingNavPath;
      setPendingNavPath('');
      pushToast('Simulation saved.', 'success');
      if (dest) navigate(dest);
    } catch (err) {
      pushToast(err.message || 'Could not save simulation.', 'error');
    } finally {
      setSavingPromptSim(false);
    }
  }

  function handleDiscardAndLeaveSim() {
    const dest = pendingNavPath;
    setUnsavedSim(null);
    setPendingNavPath('');
    if (dest) navigate(dest);
  }

  const summaryRes = useResource(
    user ? `summary:${user.org_id}` : null,
    (signal) => apiRequest('/api/summary', { signal }),
    { enabled: Boolean(token && user), pollMs: 12000, staleTimeMs: 10000 }
  );

  useEffect(() => {
    if (!token || !user?.org_id) return;
    const orgId = user.org_id;
    if (isCacheFresh(`dashboard:${orgId}`, 25000) && isCacheFresh(`questionnaires:${orgId}`, 25000)) {
      return;
    }
    const ctrl = new AbortController();
    apiRequest('/api/bootstrap', { signal: ctrl.signal })
      .then((res) => {
        if (ctrl.signal.aborted || !res) return;
        const seeds = {
          [`summary:${orgId}`]: res.summary,
          [`dashboard:${orgId}`]: res.dashboard,
          [`questionnaires:${orgId}`]: res.questionnaires,
          questionnaires: res.questionnaires,
        };
        if (Array.isArray(res.documents)) {
          seeds.documents = res.documents;
        }
        if (res.first_answers?.questionnaire_id) {
          const fa = res.first_answers;
          seeds[`answers:${orgId}:${fa.questionnaire_id}::::false:false:false::0`] = {
            items: fa.items,
            total: fa.total,
            all_total: fa.all_total,
            reviewed_count: fa.reviewed_count,
            sheets: fa.sheets,
            limit: fa.limit,
            offset: fa.offset,
          };
        }
        seedPersistentCache(seeds);
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [token, user?.org_id]);

  if (checking && !user) {
    return (
      <div className="min-h-screen bg-muted text-foreground p-6 max-w-2xl mx-auto">
        <WakingBanner onHealthReady={handleHealthReady} />
        <Skeleton rows={4} variant="grid" />
      </div>
    );
  }

  if (!token || !user) {
    return (
      <>
        <WakingBanner onHealthReady={handleHealthReady} />
        <LoginPage onLogin={login} navigate={navigate} />
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  const isAdmin = user.role === 'admin';
  const activePage =
    !isAdmin && ADMIN_ONLY_PAGES.has(route.page)
      ? 'review'
      : route.page || (isAdmin ? 'dashboard' : 'review');

  function renderPage() {
    switch (activePage) {
      case 'review':
        return (
          <ReviewerPage user={user} route={route} navigate={guardedNavigate} pushToast={pushToast} />
        );
      case 'knowledge':
        return <KnowledgePage pushToast={pushToast} />;
      case 'questionnaires':
        return <QuestionnairesPage navigate={guardedNavigate} pushToast={pushToast} />;
      case 'risk':
        return <RiskCenterPage user={user} navigate={guardedNavigate} pushToast={pushToast} />;
      case 'impact':
        return (
          <ImpactPage
            user={user}
            navigate={guardedNavigate}
            pushToast={pushToast}
            onUnsavedSimChange={setUnsavedSim}
          />
        );
      case 'tasks':
        return <TasksPage user={user} navigate={guardedNavigate} pushToast={pushToast} />;
      case 'users':
        return <UsersPage user={user} pushToast={pushToast} />;
      case 'dashboard':
      default:
        return <DashboardPage user={user} navigate={guardedNavigate} pushToast={pushToast} />;
    }
  }

  return (
    <>
      <WakingBanner onHealthReady={handleHealthReady} />
      <Layout
        user={user}
        route={route}
        navigate={guardedNavigate}
        summary={summaryRes.data}
        health={health}
        onLogout={logout}
      >
        <Suspense fallback={<Skeleton rows={6} variant="grid" />}>
          {renderPage()}
        </Suspense>
      </Layout>
      <ConfirmDialog
        open={Boolean(pendingNavPath)}
        title="Save simulation before leaving?"
        cancelLabel="Stay"
        secondaryLabel="Discard & Leave"
        secondaryVariant="danger"
        onSecondary={handleDiscardAndLeaveSim}
        confirmLabel="Yes, Save Simulation"
        variant="primary"
        loading={savingPromptSim}
        onCancel={() => setPendingNavPath('')}
        onConfirm={handleSaveAndLeaveSim}
        body={
          unsavedSim
            ? `You ran "${unsavedSim.hypothetical_change}". Save this What-If Simulation so you can revisit it when returning to Change Impact?`
            : 'Save this What-If Simulation before leaving?'
        }
      />
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}
