import { useCallback, useEffect, useState } from 'react';

function parseHash(rawHash) {
  const cleaned = (rawHash || '#/dashboard').replace(/^#/, '') || '/dashboard';
  const [pathPart, queryPart] = cleaned.split('?');
  const normalized = pathPart.startsWith('/') ? pathPart : `/${pathPart}`;
  const segments = normalized.split('/').filter(Boolean);
  const query = new URLSearchParams(queryPart || '');
  return {
    full: `#${normalized}${queryPart ? `?${queryPart}` : ''}`,
    path: normalized,
    page: segments[0] || 'dashboard',
    param: segments[1] || '',
    query,
  };
}

export function toHashHref(target) {
  if (!target) return '#/dashboard';
  const cleaned = target.startsWith('#') ? target.slice(1) : target;
  return `#${cleaned.startsWith('/') ? cleaned : `/${cleaned}`}`;
}

export function openInNewTab(target) {
  const hash = toHashHref(target);
  const url = `${window.location.origin}${window.location.pathname}${window.location.search}${hash}`;
  window.open(url, '_blank', 'noopener,noreferrer');
}

export function useHashRoute() {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));

  useEffect(() => {
    const onChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);

  const navigate = useCallback((target) => {
    const nextHash = target.startsWith('#') ? target : `#${target.startsWith('/') ? target : `/${target}`}`;
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    } else {
      setRoute(parseHash(nextHash));
    }
  }, []);

  return { route, navigate };
}
