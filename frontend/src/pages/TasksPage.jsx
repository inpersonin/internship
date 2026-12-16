import React, { useMemo, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { prefetchResource, useResource } from '../hooks/useResource.js';
import { PageFrame } from '../components/Layout.jsx';
import {
  Button,
  CheckSquareIcon,
  DashboardCard,
  Drawer,
  EmptyState,
  ErrorPanel,
  Skeleton,
  StatusChip,
  formatLabel,
} from '../components/ui.jsx';
import { RingProgress, TimelineChart } from '../components/charts/index.js';

export function TasksPage({ user, pushToast }) {
  const [statusFilter, setStatusFilter] = useState('OPEN');
  const [editingTask, setEditingTask] = useState(null);
  const [editForm, setEditForm] = useState({
    assigned_owner: '',
    priority: 'MEDIUM',
    due_date: '',
    status: 'OPEN',
  });
  const [savingEdit, setSavingEdit] = useState(false);

  const [evidenceFile, setEvidenceFile] = useState(null);
  const [evidenceCategory, setEvidenceCategory] = useState('security');
  const [resolving, setResolving] = useState(false);
  const [resolveResult, setResolveResult] = useState(null);

  const tasksUrl = `/api/tasks?limit=50&offset=0${
    statusFilter && statusFilter !== 'ALL' ? `&status=${encodeURIComponent(statusFilter)}` : ''
  }`;
  const tasksRes = useResource(tasksUrl, (signal) => apiRequest(tasksUrl, { signal }));
  const usersRes = useResource('users', (signal) => apiRequest('/api/users', { signal }));

  const tasks = useMemo(() => tasksRes.data?.items || [], [tasksRes.data]);
  const users = useMemo(() => (Array.isArray(usersRes.data) ? usersRes.data : []), [usersRes.data]);

  const prioritySegments = useMemo(() => {
    const counts = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
    tasks.forEach((t) => {
      if (counts[t.priority] !== undefined) counts[t.priority] += 1;
    });
    return [
      { label: 'Critical', value: counts.CRITICAL, tone: 'critical' },
      { label: 'High', value: counts.HIGH, tone: 'destructive' },
      { label: 'Medium', value: counts.MEDIUM, tone: 'warning' },
      { label: 'Low', value: counts.LOW, tone: 'success' },
    ];
  }, [tasks]);

  const dueTimeline = useMemo(() => {
    const now = Date.now();
    return [...tasks]
      .filter((t) => t.status !== 'RESOLVED')
      .sort((a, b) => String(a.due_date || '9999').localeCompare(String(b.due_date || '9999')))
      .slice(0, 6)
      .map((t) => {
        const overdue = t.due_date ? new Date(t.due_date).getTime() < now : false;
        return {
          id: t.id,
          title: t.title,
          subtitle: `Owner: ${t.assigned_owner || t.suggested_owner_dept || 'Unassigned'} · ${formatLabel(t.priority)}`,
          dateLabel: t.due_date || 'No due date',
          statusLabel: overdue ? 'Overdue' : formatLabel(t.status),
          tone: overdue ? 'critical' : t.priority === 'HIGH' || t.priority === 'CRITICAL' ? 'destructive' : 'warning',
        };
      });
  }, [tasks]);

  function openTask(t) {
    setEditingTask(t);
    setResolveResult(null);
    setEvidenceFile(null);
    setEditForm({
      assigned_owner: t.assigned_owner || '',
      priority: t.priority || 'MEDIUM',
      due_date: t.due_date || '',
      status: t.status || 'OPEN',
    });
  }

  async function saveTaskUpdate(e) {
    e.preventDefault();
    if (!editingTask) return;
    setSavingEdit(true);
    try {
      await apiRequest(`/api/tasks/${editingTask.id}`, {
        method: 'PATCH',
        body: {
          assigned_owner: editForm.assigned_owner || null,
          priority: editForm.priority,
          due_date: editForm.due_date || null,
          status: editForm.status,
        },
      });
      pushToast('Task updated.', 'success');
      setEditingTask(null);
      tasksRes.refresh();
    } catch (err) {
      pushToast(err.message || 'Could not update task.', 'error');
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleResolveEvidence(e) {
    e.preventDefault();
    if (!editingTask || !evidenceFile) return;
    setResolving(true);
    try {
      const fd = new FormData();
      fd.append('file', evidenceFile);
      fd.append('category', evidenceCategory);
      const res = await apiRequest(`/api/tasks/${editingTask.id}/resolve-evidence`, {
        method: 'POST',
        body: fd,
        isForm: true,
      });
      setResolveResult(res);
      pushToast('Uploaded evidence and re-verified the affected question.', 'success');
      tasksRes.refresh();
    } catch (err) {
      pushToast(err.message || 'Could not resolve task.', 'error');
    } finally {
      setResolving(false);
    }
  }

  const filterPills = (
    <div className="flex flex-wrap gap-2">
      {['ALL', 'OPEN', 'IN_PROGRESS', 'RESOLVED'].map((st) => (
        <button
          key={st}
          type="button"
          onClick={() => setStatusFilter(st)}
          className={`px-3 py-1.5 rounded text-xs font-mono border cursor-pointer min-h-[44px] sm:min-h-[32px] ${
            statusFilter === st
              ? 'bg-primary border-primary text-primary-foreground'
              : 'bg-background border-border text-muted-foreground hover:text-foreground'
          }`}
        >
          {st === 'ALL' ? 'All Tasks' : formatLabel(st)}
        </button>
      ))}
    </div>
  );

  const topBand = tasks.length > 0 ? (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
      <DashboardCard title="Priority Distribution">
        <RingProgress
          size={112}
          strokeWidth={12}
          showLegend
          centerLabel={`${tasks.length}`}
          centerSub="Tasks"
          segments={prioritySegments}
          ariaLabel="Task priority breakdown donut chart"
        />
      </DashboardCard>
      <DashboardCard title="Due-Date Horizon">
        <TimelineChart
          items={dueTimeline}
          emptyTitle="No open tasks with deadlines"
          emptyDescription="Assign due dates inside Manage Task to track upcoming or overdue evidence requests."
        />
      </DashboardCard>
    </div>
  ) : (
    <>
      {filterPills}
      {tasksRes.error && <ErrorPanel message={tasksRes.error} onRetry={tasksRes.refresh} />}
      {tasksRes.loading && !tasks.length && <Skeleton rows={5} />}
      {!tasksRes.loading && !tasks.length && (
        <EmptyState
          title="No tasks in this view"
          description="Evidence requests created by reviewers or during verification appear here."
        />
      )}
    </>
  );

  return (
    <PageFrame
      title="Tasks & Evidence Requests"
      description={`${tasks.length} items shown · Assign owners, set deadlines, and upload evidence`}
      icon={CheckSquareIcon}
      topBand={topBand}
    >
      {/* Full-Width Filter Pills & Task List Below Top Band */}
      {tasks.length > 0 && filterPills}

      {/* Mobile & Tablet cards */}
      <div className="space-y-3 lg:hidden">
        {tasks.map((t) => (
          <div key={t.id} className="bg-background border border-border rounded p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-mono font-semibold text-primary">
                {t.question_index ? `Q${t.question_index}` : t.task_type}
              </span>
              <div className="flex gap-1.5">
                <StatusChip status={t.priority} />
                <StatusChip status={t.status} />
              </div>
            </div>
            <div className="text-sm font-medium text-foreground">{t.title}</div>
            <div className="text-xs font-mono text-muted-foreground">
              Owner: {t.assigned_owner || t.suggested_owner_dept || 'Unassigned'} · Due: {t.due_date || '—'}
            </div>
            <div className="flex gap-2 pt-1">
              <Button size="sm" variant="secondary" onClick={() => openTask(t)}>
                Manage / Resolve
              </Button>
              {t.answer_id && (
                <a
                  href={`#/review/${t.answer_id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  onMouseEnter={() => {
                    if (user?.org_id) {
                      prefetchResource(`answer-detail:${user.org_id}:${t.answer_id}`, () =>
                        apiRequest(`/api/answers/${t.answer_id}`)
                      );
                    }
                  }}
                  className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 text-xs font-mono rounded font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                >
                  Question
                </a>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Desktop table */}
      {tasks.length > 0 && (
        <div className="hidden lg:block bg-background border border-border rounded-lg overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-accent text-xs font-mono uppercase text-muted-foreground border-b border-border">
              <tr>
                <th className="px-4 py-3">Task</th>
                <th className="px-4 py-3">Priority</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Owner / Due</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {tasks.map((t) => (
                <tr key={t.id} className="hover:bg-accent/50">
                  <td className="px-4 py-3">
                    <div className="font-medium text-foreground">{t.title}</div>
                    <div className="text-xs text-muted-foreground line-clamp-1">
                      {t.question_index ? `Q${t.question_index}: ${t.question_text}` : t.missing_evidence}
                    </div>
                  </td>
                  <td className="px-4 py-3"><StatusChip status={t.priority} /></td>
                  <td className="px-4 py-3"><StatusChip status={t.status} /></td>
                  <td className="px-4 py-3 text-xs font-mono text-foreground/85">
                    <div>{t.assigned_owner || t.suggested_owner_dept || 'Unassigned'}</div>
                    <div className="text-muted-foreground">{t.due_date || 'No due date'}</div>
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                    <Button size="sm" variant="secondary" onClick={() => openTask(t)}>
                      Assign / Resolve
                    </Button>
                    {t.answer_id && (
                      <a
                        href={`#/review/${t.answer_id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onMouseEnter={() => {
                          if (user?.org_id) {
                            prefetchResource(`answer-detail:${user.org_id}:${t.answer_id}`, () =>
                              apiRequest(`/api/answers/${t.answer_id}`)
                            );
                          }
                        }}
                        className="inline-flex items-center justify-center min-h-[34px] px-3 py-1.5 text-xs font-mono rounded font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                      >
                        Review
                      </a>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Task Assignment & Evidence Resolution Drawer */}
      <Drawer open={Boolean(editingTask)} onClose={() => setEditingTask(null)} title="Manage Task" side="right">
        {editingTask && (
          <div className="space-y-6 text-xs">
            <div className="space-y-1">
              <div className="text-sm font-semibold text-foreground">{editingTask.title}</div>
              {editingTask.missing_evidence && (
                <div className="text-muted-foreground">{editingTask.missing_evidence}</div>
              )}
            </div>

            <form onSubmit={saveTaskUpdate} className="space-y-3 border-t border-border pt-4">
              <div className="font-mono font-semibold uppercase text-muted-foreground">Assignment &amp; Priority</div>
              <div>
                <label className="block font-mono text-muted-foreground mb-1" htmlFor="task-owner">
                  Assigned Owner
                </label>
                <input
                  id="task-owner"
                  list="org-user-emails"
                  value={editForm.assigned_owner}
                  onChange={(e) => setEditForm((f) => ({ ...f, assigned_owner: e.target.value }))}
                  placeholder={editingTask.suggested_owner_dept || 'Owner name or email'}
                  className="w-full rounded bg-muted border border-border px-3 py-2 text-foreground"
                />
                <datalist id="org-user-emails">
                  {users.map((u) => <option key={u.id} value={u.name} />)}
                </datalist>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-mono text-muted-foreground mb-1" htmlFor="task-prio">Priority</label>
                  <select
                    id="task-prio"
                    value={editForm.priority}
                    onChange={(e) => setEditForm((f) => ({ ...f, priority: e.target.value }))}
                    className="w-full rounded bg-muted border border-border px-2.5 py-2 text-foreground"
                  >
                    {['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((p) => (
                      <option key={p} value={p}>{formatLabel(p)}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-mono text-muted-foreground mb-1" htmlFor="task-status">Status</label>
                  <select
                    id="task-status"
                    value={editForm.status}
                    onChange={(e) => setEditForm((f) => ({ ...f, status: e.target.value }))}
                    className="w-full rounded bg-muted border border-border px-2.5 py-2 text-foreground"
                  >
                    {['OPEN', 'IN_PROGRESS', 'RESOLVED'].map((s) => (
                      <option key={s} value={s}>{formatLabel(s)}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-mono text-muted-foreground mb-1" htmlFor="task-due">Due Date</label>
                <input
                  id="task-due"
                  type="date"
                  value={editForm.due_date}
                  onChange={(e) => setEditForm((f) => ({ ...f, due_date: e.target.value }))}
                  className="w-full rounded bg-muted border border-border px-3 py-2 text-foreground"
                />
              </div>
              <Button type="submit" size="sm" loading={savingEdit} className="w-full">
                Save Task Details
              </Button>
            </form>

            {editingTask.status !== 'RESOLVED' && (
              <form onSubmit={handleResolveEvidence} className="space-y-3 border-t border-border pt-4">
                <div className="font-mono font-semibold uppercase text-muted-foreground">
                  Resolve by Uploading Evidence
                </div>
                <p className="text-muted-foreground">
                  Indexes the new evidence document and immediately re-verifies the linked question.
                </p>
                <input
                  type="file"
                  accept=".txt,.pdf,.docx,.csv"
                  onChange={(e) => setEvidenceFile(e.target.files?.[0] || null)}
                  className="block w-full text-foreground file:mr-3 file:py-1.5 file:px-3 file:rounded file:border file:border-border file:bg-secondary file:text-foreground"
                />
                <select
                  value={evidenceCategory}
                  onChange={(e) => setEvidenceCategory(e.target.value)}
                  className="w-full rounded bg-muted border border-border px-3 py-2 text-foreground"
                >
                  {['security', 'privacy', 'infrastructure', 'compliance', 'sla', 'general'].map((c) => (
                    <option key={c} value={c}>{formatLabel(c)}</option>
                  ))}
                </select>
                <Button type="submit" size="sm" variant="success" loading={resolving} disabled={!evidenceFile} className="w-full">
                  Upload Evidence &amp; Re-Verify
                </Button>
              </form>
            )}

            {resolveResult && (
              <div className="bg-success/15 border border-success/50 rounded p-3 space-y-2">
                <div className="font-mono font-semibold text-success">Resolved &amp; Re-verified</div>
                {resolveResult.reprocessed_answer_id && (
                  <a
                    href={`#/review/${resolveResult.reprocessed_answer_id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 text-xs font-mono rounded font-medium bg-secondary hover:bg-secondary/80 text-foreground border border-border transition-colors"
                  >
                    Inspect Updated Answer
                  </a>
                )}
              </div>
            )}
          </div>
        )}
      </Drawer>
    </PageFrame>
  );
}

export default TasksPage;
