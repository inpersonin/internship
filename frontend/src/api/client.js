/**
 * Authenticated API client: stores Bearer token in memory + localStorage (with
 * sessionStorage fallback) so opening pages/questions in new tabs stays signed in.
 */
export const API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000';

const TOKEN_KEY = 'proofguard_token';
const USER_KEY = 'proofguard_user';

let memoryToken = '';
let memoryUser = null;
let onUnauthorizedCb = null;

try {
  memoryToken = localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY) || '';
  const rawUser = localStorage.getItem(USER_KEY) || sessionStorage.getItem(USER_KEY);
  memoryUser = rawUser ? JSON.parse(rawUser) : null;
  if (memoryToken && memoryUser && !localStorage.getItem(TOKEN_KEY)) {
    localStorage.setItem(TOKEN_KEY, memoryToken);
    localStorage.setItem(USER_KEY, JSON.stringify(memoryUser));
  }
} catch {
  memoryToken = '';
  memoryUser = null;
}

export function setOnUnauthorized(cb) {
  onUnauthorizedCb = cb;
}

export function getStoredSession() {
  try {
    const tok = localStorage.getItem(TOKEN_KEY) || memoryToken;
    const raw = localStorage.getItem(USER_KEY);
    const usr = raw ? JSON.parse(raw) : memoryUser;
    if (tok !== memoryToken) memoryToken = tok;
    if (usr) memoryUser = usr;
  } catch {
    // ignore storage errors
  }
  return { token: memoryToken, user: memoryUser };
}

export function saveSession(token, user) {
  memoryToken = token || '';
  memoryUser = user || null;
  try {
    if (token && user) {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.setItem(USER_KEY, JSON.stringify(user));
      sessionStorage.setItem(TOKEN_KEY, token);
      sessionStorage.setItem(USER_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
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

function formatErrorDetail(detail, fallback) {
  if (!detail) return fallback;
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    const msgs = detail
      .map((d) => {
        if (typeof d === 'string') return d;
        if (d && typeof d === 'object') {
          const loc = Array.isArray(d.loc) ? d.loc.slice(1).join('.') : '';
          return loc && d.msg ? `${loc}: ${d.msg}` : d.msg || JSON.stringify(d);
        }
        return String(d);
      })
      .filter(Boolean);
    return msgs.length ? msgs.join('; ') : fallback;
  }
  if (typeof detail === 'object') {
    return detail.message || detail.msg || detail.error || JSON.stringify(detail);
  }
  return String(detail);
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
      detail = formatErrorDetail(data?.detail ?? data?.message, detail);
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
