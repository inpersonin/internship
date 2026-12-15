import { useCallback, useEffect, useRef, useState } from 'react';

const RESOURCE_CACHE = new Map();
const LS_PREFIX = 'pg_swr:';

function readPersistentCache(key) {
  if (!key) return undefined;
  if (RESOURCE_CACHE.has(key)) return RESOURCE_CACHE.get(key);
  try {
    const raw = localStorage.getItem(LS_PREFIX + key);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw);
    RESOURCE_CACHE.set(key, parsed);
    return parsed;
  } catch {
    return undefined;
  }
}

function writePersistentCache(key, value) {
  if (!key || value === undefined) return;
  RESOURCE_CACHE.set(key, value);
  try {
    const serialized = JSON.stringify(value);
    if (serialized.length > 180000) return; // keep localStorage compact
    try {
      localStorage.setItem(LS_PREFIX + key, serialized);
    } catch {
      // Evict older pg_swr entries if storage quota is tight
      const toRemove = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith(LS_PREFIX)) toRemove.push(k);
      }
      for (let i = 0; i < Math.min(10, toRemove.length); i += 1) {
        localStorage.removeItem(toRemove[i]);
      }
      localStorage.setItem(LS_PREFIX + key, serialized);
    }
  } catch {
    // ignore storage errors
  }
}

export function clearResourceCache() {
  RESOURCE_CACHE.clear();
  try {
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(LS_PREFIX)) toRemove.push(k);
    }
    toRemove.forEach((k) => localStorage.removeItem(k));
  } catch {
    // ignore storage errors
  }
}

export function invalidateResourceKey(key) {
  if (!key) return;
  RESOURCE_CACHE.delete(key);
  try {
    localStorage.removeItem(LS_PREFIX + key);
  } catch {
    // ignore
  }
}

const INFLIGHT_PREFETCH = new Map();
export function prefetchResource(key, fetcher) {
  if (!key || INFLIGHT_PREFETCH.has(key)) return;
  if (readPersistentCache(key) !== undefined) return;
  const p = Promise.resolve()
    .then(() => fetcher())
    .then((res) => {
      if (res !== undefined) writePersistentCache(key, res);
    })
    .catch(() => {})
    .finally(() => {
      INFLIGHT_PREFETCH.delete(key);
    });
  INFLIGHT_PREFETCH.set(key, p);
}

/**
 * Stale-while-revalidate resource hook with AbortController, cross-tab persistence,
 * and visibility-aware polling.
 */
export function useResource(key, fetcher, { enabled = true, pollMs = 0 } = {}) {
  const cached = key ? readPersistentCache(key) : undefined;
  const [data, setDataState] = useState(cached);
  const [loading, setLoading] = useState(Boolean(enabled && key && cached === undefined));
  const [validating, setValidating] = useState(false);
  const [error, setError] = useState('');
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const activeKeyRef = useRef(key);
  activeKeyRef.current = key;
  const manualAbortRef = useRef(null);

  const setData = useCallback(
    (updater) => {
      setDataState((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        if (key && next !== undefined) {
          writePersistentCache(key, next);
        }
        return next;
      });
    },
    [key]
  );

  const load = useCallback(
    async ({ silent = false, signal } = {}) => {
      if (!enabled || !key) return null;
      const requestKey = key;
      const hasCached = readPersistentCache(requestKey) !== undefined;
      if (!silent && !hasCached) setLoading(true);
      setValidating(true);
      setError('');
      try {
        const result = await fetcherRef.current(signal);
        if (signal?.aborted || activeKeyRef.current !== requestKey) return null;
        writePersistentCache(requestKey, result);
        setDataState(result);
        return result;
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted || activeKeyRef.current !== requestKey) {
          return null;
        }
        setError(err?.message || 'Request failed');
        return null;
      } finally {
        if (!signal?.aborted && activeKeyRef.current === requestKey) {
          setLoading(false);
          setValidating(false);
        }
      }
    },
    [enabled, key]
  );

  useEffect(() => {
    setError('');
    if (!enabled || !key) {
      setDataState(undefined);
      setLoading(false);
      setValidating(false);
      return;
    }
    const cachedVal = readPersistentCache(key);
    setDataState(cachedVal);
    setLoading(cachedVal === undefined);

    const ctrl = new AbortController();
    load({ signal: ctrl.signal });
    return () => {
      ctrl.abort();
      if (manualAbortRef.current) {
        manualAbortRef.current.abort();
        manualAbortRef.current = null;
      }
    };
  }, [enabled, key, load]);

  useEffect(() => {
    if (!enabled || !key || !pollMs) return;
    let timer = null;
    const tick = () => {
      if (document.hidden) return;
      load({ silent: true });
    };
    timer = setInterval(tick, pollMs);
    const onVis = () => {
      if (!document.hidden) tick();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [enabled, key, pollMs, load]);

  const refresh = useCallback(() => {
    if (manualAbortRef.current) {
      manualAbortRef.current.abort();
    }
    const ctrl = new AbortController();
    manualAbortRef.current = ctrl;
    return load({ silent: false, signal: ctrl.signal });
  }, [load]);

  return { data, loading, validating, error, refresh, setData };
}
