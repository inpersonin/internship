/**
 * Thin API client sending org_id, demo role switch (X-Role), and approver identity (X-User).
 */
const API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000';

export function buildHeaders({ orgId, role, userName, isJson = true }) {
  const headers = {
    'X-Org-Id': orgId || 'clouddesk',
    'X-Role': role || 'admin',
    'X-User': userName || 'Demo Admin',
  };
  if (isJson) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

export async function apiRequest(path, { method = 'GET', body, session, isForm = false } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: buildHeaders({ ...session, isJson: !isForm }),
    body: isForm ? body : body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      detail = data.detail || detail;
    } catch {
      // ignore non-JSON error
    }
    throw new Error(detail);
  }
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return res.json();
  }
  return res.blob();
}
