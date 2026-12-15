import React, { useMemo, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { prefetchResource, useResource } from '../hooks/useResource.js';
import {
  Button,
  Drawer,
  EmptyState,
  ErrorPanel,
  Skeleton,
  StatusChip,
  formatLabel,
} from '../components/ui.jsx';

export function TasksPage({ user, navigate, pushToast }) {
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
  const users = useMemo(
    () => (Array.isArray(usersRes.data) ? usersRes.data.filter((u) => u.is_active) : []),
    [usersRes.data]
  );

  function openTask(task) {
    setEditingTask(task);
    setResolveResult(null);
    setEvidenceFile(null);
    setEditForm({
      assigned_owner: task.assigned_owner || '',
      priority: task.priority || 'MEDIUM',
      due_date: task.due_date || '',
      status: task.status || 'OPEN',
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
      tasksRes.refresh();
    } catch (err) {
      pushToast(err.message || 'Could not update task.', 'error');
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleResolveEvidence(e) {
    e.preventDefault();
    if (!editingTask || !evidenceFile) {
      pushToast('Choose an evidence file to upload.', 'error');
      return;
    }
    setResolving(true);
    try {
      const fd = new FormData();
      fd.append('file', evidenceFile);
      fd.append('category', evidenceCategory);
      const res = await apiRequest(`/api/tasks/${editingTask.id}/resolve-with-evidence`, {
        method: 'POST',
        body: fd,
        isForm: true,
      });
      setResolveResult(res);
      setEditingTask((prev) => (prev ? { ...prev, status: 'RESOLVED' } : prev));
      pushToast('Evidence uploaded and linked question reprocessed.', 'success');
      tasksRes.refresh();
    } catch (err) {
      pushToast(err.message || 'Failed to resolve task with evidence.', 'error');
    } finally {
      setResolving(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">Remediation Tasks</h1>
          <p className="text-xs text-slate-400">
            Assign owners, set due dates, or resolve gaps by uploading new evidence (which re-runs verification).
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={tasksRes.refresh} loading={tasksRes.validating}>
          Refresh
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        {['OPEN', 'IN_PROGRESS', 'RESOLVED', 'ALL'].map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setStatusFilter(s)}
            className={`px-3 py-1.5 rounded-lg text-xs cursor-pointer min-h-[44px] sm:min-h-[34px] ${
              statusFilter === s
                ? 'bg-blue-600 text-white'
                : 'bg-slate-900 border border-slate-800 text-slate-300'
            }`}
          >
            {s === 'ALL' ? 'All Tasks' : formatLabel(s)}
          </button>
        ))}
      </div>

      {tasksRes.error && <ErrorPanel message={tasksRes.error} onRetry={tasksRes.refresh} />}
      {tasksRes.loading && !tasks.length && <Skeleton rows={4} />}
      {!tasksRes.loading && !tasks.length && (
        <EmptyState
          title="No tasks in this view"
          description="Evidence requests created by reviewers or during verification appear here."
        />
      )}

      {/* Mobile & Tablet cards (below lg so 768px never clips multi-column actions) */}
      <div className="space-y-3 lg:hidden">
        {tasks.map((t) => (
          <div key={t.id} className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-blue-400">
                {t.question_index ? `Q${t.question_index}` : t.task_type}
              </span>
              <div className="flex gap-1.5">
                <StatusChip status={t.priority} />
                <StatusChip status={t.status} />
              </div>
            </div>
            <div className="text-sm font-medium text-white">{t.title}</div>
            <div className="text-xs text-slate-400">
              Owner: {t.assigned_owner || t.suggested_owner_dept || 'Unassigned'} · Due:{' '}
              {t.due_date || '—'}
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
                  className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 text-xs rounded-lg font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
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
        <div className="hidden lg:block bg-slate-900 border border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-950/70 text-xs uppercase text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-4 py-3">Task</th>
                <th className="px-4 py-3">Priority</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Owner / Due</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {tasks.map((t) => (
                <tr key={t.id} className="hover:bg-slate-800/40">
                  <td className="px-4 py-3">
                    <div className="font-medium text-white">{t.title}</div>
                    <div className="text-xs text-slate-400 line-clamp-1">
                      {t.question_index ? `Q${t.question_index}: ${t.question_text}` : t.missing_evidence}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <StatusChip status={t.priority} />
                  </td>
                  <td className="px-4 py-3">
                    <StatusChip status={t.status} />
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-300">
                    <div>{t.assigned_owner || t.suggested_owner_dept || 'Unassigned'}</div>
                    <div className="text-slate-500">{t.due_date || 'No due date'}</div>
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
                        className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 text-xs rounded-lg font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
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
      <Drawer
        open={Boolean(editingTask)}
        onClose={() => setEditingTask(null)}
        title="Manage Task"
        side="right"
      >
        {editingTask && (
          <div className="space-y-6 text-xs">
            <div className="space-y-1">
              <div className="text-sm font-semibold text-white">{editingTask.title}</div>
              {editingTask.missing_evidence && (
                <div className="text-slate-300">{editingTask.missing_evidence}</div>
              )}
            </div>

            <form onSubmit={saveTaskUpdate} className="space-y-3 border-t border-slate-800 pt-4">
              <div className="font-semibold uppercase text-slate-400">Assignment & Priority</div>
              <div>
                <label className="block text-slate-300 mb-1" htmlFor="task-owner">
                  Assigned Owner
                </label>
                <input
                  id="task-owner"
                  list="org-user-emails"
                  value={editForm.assigned_owner}
                  onChange={(e) => setEditForm((f) => ({ ...f, assigned_owner: e.target.value }))}
                  placeholder={editingTask.suggested_owner_dept || 'Owner name or email'}
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-white"
                />
                <datalist id="org-user-emails">
                  {users.map((u) => (
                    <option key={u.id} value={u.name} />
                  ))}
                </datalist>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-300 mb-1" htmlFor="task-prio">
                    Priority
                  </label>
                  <select
                    id="task-prio"
                    value={editForm.priority}
                    onChange={(e) => setEditForm((f) => ({ ...f, priority: e.target.value }))}
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-2 text-white"
                  >
                    {['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((p) => (
                      <option key={p} value={p}>
                        {formatLabel(p)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-300 mb-1" htmlFor="task-status">
                    Status
                  </label>
                  <select
                    id="task-status"
                    value={editForm.status}
                    onChange={(e) => setEditForm((f) => ({ ...f, status: e.target.value }))}
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-2 text-white"
                  >
                    {['OPEN', 'IN_PROGRESS', 'RESOLVED'].map((s) => (
                      <option key={s} value={s}>
                        {formatLabel(s)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-slate-300 mb-1" htmlFor="task-due">
                  Due Date
                </label>
                <input
                  id="task-due"
                  type="date"
                  value={editForm.due_date}
                  onChange={(e) => setEditForm((f) => ({ ...f, due_date: e.target.value }))}
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-white"
                />
              </div>
              <Button type="submit" size="sm" loading={savingEdit} className="w-full">
                Save Task Details
              </Button>
            </form>

            {editingTask.status !== 'RESOLVED' && (
              <form onSubmit={handleResolveEvidence} className="space-y-3 border-t border-slate-800 pt-4">
                <div className="font-semibold uppercase text-slate-400">
                  Resolve by Uploading Evidence
                </div>
                <p className="text-slate-400">
                  Indexes the new evidence document and immediately re-verifies the linked question.
                </p>
                <input
                  type="file"
                  accept=".txt,.pdf,.docx,.csv"
                  onChange={(e) => setEvidenceFile(e.target.files?.[0] || null)}
                  className="block w-full text-slate-300 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-slate-800 file:text-slate-100"
                />
                <select
                  value={evidenceCategory}
                  onChange={(e) => setEvidenceCategory(e.target.value)}
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-white"
                >
                  {['security', 'privacy', 'infrastructure', 'compliance', 'sla', 'general'].map((c) => (
                    <option key={c} value={c}>
                      {formatLabel(c)}
                    </option>
                  ))}
                </select>
                <Button type="submit" size="sm" variant="success" loading={resolving} disabled={!evidenceFile} className="w-full">
                  Upload Evidence & Re-Verify
                </Button>
              </form>
            )}

            {resolveResult && (
              <div className="bg-emerald-950/50 border border-emerald-800 rounded-lg p-3 space-y-2">
                <div className="font-semibold text-emerald-200">Resolved & Re-verified</div>
                {resolveResult.reprocessed_answer_id && (
                  <a
                    href={`#/review/${resolveResult.reprocessed_answer_id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 text-xs rounded-lg font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 transition-colors"
                  >
                    Inspect Updated Answer
                  </a>
                )}
              </div>
            )}
          </div>
        )}
      </Drawer>
    </div>
  );
}
