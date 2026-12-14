import React, { useCallback, useState } from 'react';
import { apiRequest } from './api/client.js';
import { useAuth } from './hooks/useAuth.js';
import { useHashRoute } from './hooks/useHashRoute.js';
import { useResource } from './hooks/useResource.js';
import { Skeleton, ToastContainer, WakingBanner, useToast } from './components/ui.jsx';
import Layout from './components/Layout.jsx';
import LoginPage from './pages/LoginPage.jsx';
import DashboardPage from './pages/DashboardPage.jsx';
import ReviewerPage from './pages/ReviewerPage.jsx';
import { KnowledgePage } from './pages/KnowledgePage.jsx';
import { QuestionnairesPage } from './pages/QuestionnairesPage.jsx';
import { RiskCenterPage } from './pages/RiskCenterPage.jsx';
import { ImpactPage } from './pages/ImpactPage.jsx';
import { TasksPage } from './pages/TasksPage.jsx';
import { UsersPage } from './pages/UsersPage.jsx';

const ADMIN_ONLY_PAGES = new Set(['knowledge', 'questionnaires', 'impact', 'tasks', 'users']);

export default function App() {
  const { token, user, checking, login, logout } = useAuth();
  const { route, navigate } = useHashRoute();
  const { toasts, pushToast, dismissToast } = useToast();
  const [health, setHealth] = useState(null);

  const handleHealthReady = useCallback((res) => {
    setHealth(res);
  }, []);

  const summaryRes = useResource(
    user ? `summary:${user.org_id}` : null,
    (signal) => apiRequest('/api/summary', { signal }),
    { enabled: Boolean(token && user), pollMs: 12000 }
  );

  if (checking && !user) {
    return (
      <div className="min-h-screen bg-bg-canvas text-slate-100 p-6 max-w-2xl mx-auto">
        <WakingBanner onHealthReady={handleHealthReady} />
        <Skeleton rows={4} />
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
    !isAdmin && ADMIN_ONLY_PAGES.has(route.page) ? 'review' : route.page || 'dashboard';

  function renderPage() {
    switch (activePage) {
      case 'review':
        return (
          <ReviewerPage user={user} route={route} navigate={navigate} pushToast={pushToast} />
        );
      case 'knowledge':
        return <KnowledgePage pushToast={pushToast} />;
      case 'questionnaires':
        return <QuestionnairesPage navigate={navigate} pushToast={pushToast} />;
      case 'risk':
        return <RiskCenterPage user={user} navigate={navigate} pushToast={pushToast} />;
      case 'impact':
        return <ImpactPage navigate={navigate} pushToast={pushToast} />;
      case 'tasks':
        return <TasksPage navigate={navigate} pushToast={pushToast} />;
      case 'users':
        return <UsersPage user={user} pushToast={pushToast} />;
      case 'dashboard':
      default:
        return <DashboardPage user={user} navigate={navigate} pushToast={pushToast} />;
    }
  }

  return (
    <>
      <WakingBanner onHealthReady={handleHealthReady} />
      <Layout
        user={user}
        route={route}
        navigate={navigate}
        summary={summaryRes.data}
        health={health}
        onLogout={logout}
      >
        {renderPage()}
      </Layout>
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}
