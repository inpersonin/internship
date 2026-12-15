import { useCallback, useEffect, useRef, useState } from 'react';

const RESOURCE_CACHE = new Map(); // key -> { ts, v }
const LS_PREFIX = 'pg_swr:';
const DEFAULT_STALE_MS = 10000;

function normalizeEntry(raw) {
  if (raw && typeof raw === 'object' && typeof raw.ts === 'number' && 'v' in raw) {
    return raw;
  }
  return { ts: 0, v: raw };
}

function readPersistentEntry(key) {
  if (!key) return undefined;
  if (RESOURCE_CACHE.has(key)) return RESOURCE_CACHE.get(key);
  try {
    const raw = localStorage.getItem(LS_PREFIX + key);
    if (!raw) return undefined;
    const entry = normalizeEntry(JSON.parse(raw));
    RESOURCE_CACHE.set(key, entry);
    return entry;
  } catch {
    return undefined;
  }
}

function readPersistentCache(key) {
  return readPersistentEntry(key)?.v;
}

function writePersistentCache(key, value) {
  if (!key || value === undefined) return;
  const entry = { ts: Date.now(), v: value };
  RESOURCE_CACHE.set(key, entry);
  try {
    const serialized = JSON.stringify(entry);
    if (serialized.length > 180000) return;
    try {
      localStorage.setItem(LS_PREFIX + key, serialized);
    } catch {
      const toRemove = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith(LS_PREFIX)) toRemove.push(k);
      }
      for (let i = 0; i < Math.min(20, toRemove.length); i += 1) {
        localStorage.removeItem(toRemove[i]);
      }
      localStorage.setItem(LS_PREFIX + key, serialized);
    }
  } catch {
    // ignore storage errors
  }
}

const RESOURCE_LISTENERS = new Map(); // key -> Set<(value) => void>

export function seedPersistentCache(entries) {
  if (!entries || typeof entries !== 'object') return;
  Object.entries(entries).forEach(([k, v]) => {
    if (k && v !== undefined && v !== null) {
      writePersistentCache(k, v);
      const subs = RESOURCE_LISTENERS.get(k);
      if (subs) {
        subs.forEach((cb) => cb(v));
      }
    }
  });
}

export function isCacheFresh(key, maxAgeMs = DEFAULT_STALE_MS) {
  const entry = readPersistentEntry(key);
  return Boolean(entry && Date.now() - entry.ts < maxAgeMs);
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
export function prefetchResource(key, fetcher, maxAgeMs = 15000) {
  if (!key || INFLIGHT_PREFETCH.has(key)) return Promise.resolve();
  if (isCacheFresh(key, maxAgeMs)) return Promise.resolve();
  const p = Promise.resolve()
    .then(() => fetcher())
    .then((res) => {
      if (res !== undefined) writePersistentCache(key, res);
      return res;
    })
    .catch(() => null)
    .finally(() => {
      INFLIGHT_PREFETCH.delete(key);
    });
  INFLIGHT_PREFETCH.set(key, p);
  return p;
}

/**
 * Stale-while-revalidate resource hook with AbortController, cross-tab persistence,
 * deduping freshness window, and visibility-aware polling.
 */
export function useResource(
  key,
  fetcher,
  { enabled = true, pollMs = 0, staleTimeMs = DEFAULT_STALE_MS } = {}
) {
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
    const entry = readPersistentEntry(key);
    const cachedVal = entry?.v;
    setDataState(cachedVal);
    setLoading(cachedVal === undefined);
    setValidating(false);

    let set = RESOURCE_LISTENERS.get(key);
    if (!set) {
      set = new Set();
      RESOURCE_LISTENERS.set(key, set);
    }
    const onSeeded = (val) => {
      if (activeKeyRef.current !== key) return;
      setDataState(val);
      setLoading(false);
      setValidating(false);
      setError('');
    };
    set.add(onSeeded);

    if (entry && staleTimeMs > 0 && Date.now() - entry.ts < staleTimeMs) {
      return () => {
        set.delete(onSeeded);
        if (set.size === 0) RESOURCE_LISTENERS.delete(key);
      };
    }

    const ctrl = new AbortController();
    load({ signal: ctrl.signal });
    return () => {
      set.delete(onSeeded);
      if (set.size === 0) RESOURCE_LISTENERS.delete(key);
      ctrl.abort();
      if (manualAbortRef.current) {
        manualAbortRef.current.abort();
        manualAbortRef.current = null;
      }
    };
  }, [enabled, key, load, staleTimeMs]);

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
