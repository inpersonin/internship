import { useCallback, useEffect, useState } from 'react';
import {
  apiRequest,
  clearSession,
  getStoredSession,
  saveSession,
  setOnUnauthorized,
} from '../api/client.js';
import { clearResourceCache } from './useResource.js';

export function useAuth() {
  const initial = getStoredSession();
  const [token, setToken] = useState(initial.token);
  const [user, setUser] = useState(initial.user);
  const [checking, setChecking] = useState(Boolean(initial.token));

  const handleLogoutLocal = useCallback(() => {
    clearSession();
    clearResourceCache();
    setToken('');
    setUser(null);
    if (typeof window !== 'undefined') {
      window.location.hash = '#/login';
    }
  }, []);

  useEffect(() => {
    setOnUnauthorized(() => {
      clearResourceCache();
      setToken('');
      setUser(null);
      if (typeof window !== 'undefined') {
        window.location.hash = '#/login';
      }
    });
  }, []);

  useEffect(() => {
    const onStorage = (e) => {
      if (e.key !== 'proofguard_token' && e.key !== 'proofguard_user') return;
      const latest = getStoredSession();
      setToken(latest.token || '');
      setUser(latest.user || null);
      if (!latest.token && typeof window !== 'undefined') {
        clearResourceCache();
        window.location.hash = '#/login';
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    if (!token) {
      setChecking(false);
      return;
    }
    const ctrl = new AbortController();
    apiRequest('/api/auth/me', { signal: ctrl.signal })
      .then((me) => {
        setUser(me);
        saveSession(token, me);
      })
      .catch(() => {
        // 401 already handled by client.js
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setChecking(false);
      });
    return () => ctrl.abort();
  }, [token]);

  const login = useCallback(async ({ email, password, role }) => {
    const res = await apiRequest('/api/auth/login', {
      method: 'POST',
      body: { email, password, role },
      auth: false,
    });
    clearResourceCache();
    saveSession(res.access_token, res.user);
    setToken(res.access_token);
    setUser(res.user);
    return res.user;
  }, []);

  const logout = useCallback(async () => {
    try {
      if (token) {
        await apiRequest('/api/auth/logout', { method: 'POST' });
      }
    } catch {
      // ignore errors during logout
    }
    handleLogoutLocal();
  }, [token, handleLogoutLocal]);

  return { token, user, checking, login, logout };
}
