import { useCallback, useEffect, useRef, useState } from 'react';

export function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  if (typeof e === 'string' && e) return e;
  return 'Something went wrong';
}

export interface AsyncState<T> {
  data: T | undefined;
  error: string | undefined;
  loading: boolean;
  reload: () => Promise<void>;
}

/** Runs `fn` on mount and whenever `deps` change. Stale data is kept while reloading; late responses are dropped. */
export function useAsync<T>(fn: () => Promise<T>, deps: readonly unknown[]): AsyncState<T> {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const id = ++seq.current;
    setState((s) => ({ ...s, loading: true }));
    try {
      const data = await fnRef.current();
      if (seq.current === id) setState({ data, loading: false });
    } catch (e) {
      if (seq.current === id) setState((s) => ({ data: s.data, error: errorMessage(e), loading: false }));
    }
  }, []);

  useEffect(() => {
    void reload();
    return () => {
      seq.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data: state.data, error: state.error, loading: state.loading, reload };
}

/**
 * Returns a stable function that calls the latest `fn` once, `ms` after the last invocation — but never later
 * than `maxWaitMs` after the first invocation still waiting. Without that limit a steady stream of calls closer
 * together than `ms` (server events while several pipelines run) would postpone `fn` for as long as it lasts.
 */
export function useDebouncedCallback(fn: () => void, ms: number, maxWaitMs: number = ms * 3): () => void {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** When the oldest call that has not been served yet was made. */
  const waitingSince = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return useCallback(() => {
    const now = Date.now();
    waitingSince.current ??= now;
    const delay = Math.max(0, Math.min(ms, waitingSince.current + Math.max(ms, maxWaitMs) - now));
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      waitingSince.current = undefined;
      fnRef.current();
    }, delay);
  }, [ms, maxWaitMs]);
}

export function useDebouncedValue<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
