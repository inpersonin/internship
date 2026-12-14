/**
 * Authenticated API client: stores Bearer token in memory + sessionStorage,
 * invokes onUnauthorized on 401, and never uses demo role headers.
 */
export const API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000';

const TOKEN_KEY = 'proofguard_token';
const USER_KEY = 'proofguard_user';

let memoryToken = '';
let memoryUser = null;
let onUnauthorizedCb = null;

try {
  memoryToken = sessionStorage.getItem(TOKEN_KEY) || '';
  const rawUser = sessionStorage.getItem(USER_KEY);
  memoryUser = rawUser ? JSON.parse(rawUser) : null;
} catch {
  memoryToken = '';
  memoryUser = null;
}

export function setOnUnauthorized(cb) {
  onUnauthorizedCb = cb;
}

export function getStoredSession() {
  return { token: memoryToken, user: memoryUser };
}

export function saveSession(token, user) {
  memoryToken = token || '';
  memoryUser = user || null;
  try {
    if (token && user) {
      sessionStorage.setItem(TOKEN_KEY, token);
      sessionStorage.setItem(USER_KEY, JSON.stringify(user));
    } else {
      sessionStorage.removeItem(TOKEN_KEY);
      sessionStorage.removeItem(USER_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function clearSession() {
  saveSession('', null);
}

export async function apiRequest(
  path,
  { method = 'GET', body, isForm = false, signal, auth = true } = {}
) {
  const headers = {};
  if (auth && memoryToken) {
    headers.Authorization = `Bearer ${memoryToken}`;
  }
  if (!isForm && body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: isForm ? body : body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });

  if (res.status === 401 && auth) {
    clearSession();
    if (onUnauthorizedCb) {
      onUnauthorizedCb();
    }
  }

  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      detail = data.detail || detail;
    } catch {
      // ignore non-JSON errors
    }
    const err = new Error(detail);
    err.status = res.status;
    throw err;
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return res.json();
  }
  return res.blob();
}
