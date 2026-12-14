import { useCallback, useEffect, useRef, useState } from 'react';

const RESOURCE_CACHE = new Map();

export function clearResourceCache() {
  RESOURCE_CACHE.clear();
}

/**
 * Stale-while-revalidate resource hook with AbortController and visibility-aware polling.
 */
export function useResource(key, fetcher, { enabled = true, pollMs = 0 } = {}) {
  const cached = key ? RESOURCE_CACHE.get(key) : undefined;
  const [data, setDataState] = useState(cached);
  const [loading, setLoading] = useState(Boolean(enabled && key && cached === undefined));
  const [validating, setValidating] = useState(false);
  const [error, setError] = useState('');
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const setData = useCallback(
    (updater) => {
      setDataState((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        if (key && next !== undefined) {
          RESOURCE_CACHE.set(key, next);
        }
        return next;
      });
    },
    [key]
  );

  const load = useCallback(
    async ({ silent = false, signal } = {}) => {
      if (!enabled || !key) return;
      const hasCached = RESOURCE_CACHE.has(key);
      if (!silent && !hasCached) setLoading(true);
      setValidating(true);
      setError('');
      try {
        const result = await fetcherRef.current(signal);
        if (signal?.aborted) return;
        RESOURCE_CACHE.set(key, result);
        setDataState(result);
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) return;
        setError(err?.message || 'Request failed');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
          setValidating(false);
        }
      }
    },
    [enabled, key]
  );

  useEffect(() => {
    if (!enabled || !key) {
      setLoading(false);
      return;
    }
    const cachedVal = RESOURCE_CACHE.get(key);
    setDataState(cachedVal);
    setLoading(cachedVal === undefined);

    const ctrl = new AbortController();
    load({ signal: ctrl.signal });
    return () => ctrl.abort();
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

  const refresh = useCallback(() => load({ silent: false }), [load]);

  return { data, loading, validating, error, refresh, setData };
}
