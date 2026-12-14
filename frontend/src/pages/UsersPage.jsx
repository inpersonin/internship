import React, { useMemo, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { useResource } from '../hooks/useResource.js';
import {
  Button,
  EmptyState,
  ErrorPanel,
  Skeleton,
  StatusChip,
} from '../components/ui.jsx';

export function UsersPage({ user: currentUser, pushToast }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState('reviewer');
  const [creating, setCreating] = useState(false);
  const [togglingId, setTogglingId] = useState('');

  const usersRes = useResource('users', (signal) => apiRequest('/api/users', { signal }));
  const users = useMemo(() => (Array.isArray(usersRes.data) ? usersRes.data : []), [usersRes.data]);

  async function handleCreate(e) {
    e.preventDefault();
    if (!email.trim() || !name.trim() || password.length < 8) {
      pushToast('Provide email, name, and a password of at least 8 characters.', 'error');
      return;
    }
    setCreating(true);
    try {
      await apiRequest('/api/users', {
        method: 'POST',
        body: { email: email.trim(), name: name.trim(), password, role },
      });
      setEmail('');
      setName('');
      setPassword('');
      setRole('reviewer');
      pushToast('Account created.', 'success');
      usersRes.refresh();
    } catch (err) {
      pushToast(err.message || 'Could not create user.', 'error');
    } finally {
      setCreating(false);
    }
  }

  async function toggleActive(u) {
    setTogglingId(u.id);
    try {
      await apiRequest(`/api/users/${u.id}`, {
        method: 'PATCH',
        body: { is_active: !u.is_active },
      });
      pushToast(`${u.name} ${u.is_active ? 'deactivated' : 'activated'}.`, 'success');
      usersRes.refresh();
    } catch (err) {
      pushToast(err.message || 'Could not update account.', 'error');
    } finally {
      setTogglingId('');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-white">Team & Access Management</h1>
        <p className="text-xs text-slate-400">
          Create reviewer or admin accounts and activate or revoke access for organization{' '}
          <span className="text-slate-200 font-medium">{currentUser.org_id}</span>.
        </p>
      </div>

      {/* Create account form */}
      <form
        onSubmit={handleCreate}
        className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-4"
      >
        <div className="text-sm font-medium text-white">Create User Account</div>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs text-slate-300 mb-1" htmlFor="u-name">
              Full Name
            </label>
            <input
              id="u-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Asha Verma"
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white min-h-[44px]"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1" htmlFor="u-email">
              Email
            </label>
            <input
              id="u-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="asha@clouddesk.io"
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white min-h-[44px]"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1" htmlFor="u-pass">
              Password (min 8 chars)
            </label>
            <input
              id="u-pass"
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white min-h-[44px]"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1" htmlFor="u-role">
              Role
            </label>
            <select
              id="u-role"
              value={role}
              onChange={(e) => setRole(e.target.value)}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white min-h-[44px]"
            >
              <option value="reviewer">Reviewer</option>
              <option value="admin">Admin</option>
            </select>
          </div>
        </div>
        <div className="flex justify-end">
          <Button type="submit" loading={creating}>
            Create User
          </Button>
        </div>
      </form>

      {usersRes.error && <ErrorPanel message={usersRes.error} onRetry={usersRes.refresh} />}
      {usersRes.loading && !users.length && <Skeleton rows={3} />}
      {!usersRes.loading && !users.length && <EmptyState title="No users found" />}

      {/* Mobile cards */}
      <div className="space-y-3 md:hidden">
        {users.map((u) => (
          <div key={u.id} className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-white">{u.name}</div>
                <div className="text-xs text-slate-400">{u.email}</div>
              </div>
              <StatusChip status={u.is_active ? 'ACTIVE' : 'INACTIVE'} />
            </div>
            <div className="flex items-center justify-between pt-1">
              <StatusChip status={u.role} />
              <Button
                size="sm"
                variant={u.is_active ? 'secondary' : 'success'}
                loading={togglingId === u.id}
                disabled={u.id === currentUser.id}
                onClick={() => toggleActive(u)}
              >
                {u.id === currentUser.id ? 'Current Session' : u.is_active ? 'Deactivate' : 'Activate'}
              </Button>
            </div>
          </div>
        ))}
      </div>

      {/* Desktop table */}
      {users.length > 0 && (
        <div className="hidden md:block bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-950/70 text-xs uppercase text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-4 py-3">User</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {users.map((u) => (
                <tr key={u.id} className="hover:bg-slate-800/40">
                  <td className="px-4 py-3">
                    <div className="font-medium text-white">{u.name}</div>
                    <div className="text-xs text-slate-400">{u.email}</div>
                  </td>
                  <td className="px-4 py-3">
                    <StatusChip status={u.role} />
                  </td>
                  <td className="px-4 py-3">
                    <StatusChip status={u.is_active ? 'ACTIVE' : 'INACTIVE'} />
                  </td>
                  <td className="px-4 py-3 text-right">
                    <Button
                      size="sm"
                      variant={u.is_active ? 'secondary' : 'success'}
                      loading={togglingId === u.id}
                      disabled={u.id === currentUser.id}
                      onClick={() => toggleActive(u)}
                    >
                      {u.id === currentUser.id ? 'Current Session' : u.is_active ? 'Deactivate' : 'Activate'}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
