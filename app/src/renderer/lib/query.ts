/**
 * A deliberately small query cache: one entry per key, shared across
 * components, stale data kept visible while refreshing, in-flight requests
 * de-duplicated, and window-focus refetches throttled.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

interface Entry {
  data?: unknown;
  error?: unknown;
  promise?: Promise<unknown>;
  fetcher?: () => Promise<unknown>;
  updatedAt: number;
  stale: boolean;
  listeners: Set<() => void>;
  enabledCount: number;
  version: number;
  pushVersion: number;
}

const cache = new Map<string, Entry>();
/** Refetch on focus only if the data is older than this. */
export const FOCUS_REFETCH_THROTTLE_MS = 30_000;

function entryFor(key: string): Entry {
  let entry = cache.get(key);
  if (!entry) {
    entry = { updatedAt: 0, stale: true, listeners: new Set(), enabledCount: 0, version: 0, pushVersion: 0 };
    cache.set(key, entry);
  }
  return entry;
}

function notify(entry: Entry): void {
  entry.version += 1;
  for (const listener of entry.listeners) listener();
}

function canRefresh(entry: Entry): boolean {
  return entry.enabledCount > 0 && !document.hidden;
}

function needsRefresh(entry: Entry): boolean {
  return entry.stale || Date.now() - entry.updatedAt > FOCUS_REFETCH_THROTTLE_MS;
}

function run(key: string): Promise<unknown> {
  const entry = entryFor(key);
  if (entry.promise) return entry.promise;
  if (!entry.fetcher) return Promise.resolve(entry.data);
  entry.stale = false;
  const { pushVersion } = entry;
  const promise = entry.fetcher()
    .then((data) => {
      // A newer push event takes precedence over this read.
      if (entry.pushVersion !== pushVersion) return entry.data;
      entry.data = data;
      entry.error = undefined;
      entry.updatedAt = Date.now();
      return data;
    })
    .catch((error: unknown) => {
      if (entry.pushVersion !== pushVersion) return entry.data;
      entry.error = error;
      entry.updatedAt = Date.now();
      return entry.data;
    })
    .finally(() => {
      entry.promise = undefined;
      // Changes during a read need one follow-up, even if several arrived.
      if (entry.stale && canRefresh(entry)) return run(key);
      notify(entry);
    });
  entry.promise = promise;
  notify(entry);
  return promise;
}

/** Keep cached results on screen. Inactive views catch up on their next visit. */
export function invalidate(...keys: string[]): Promise<unknown[]> {
  return Promise.all(keys.map((key) => {
    const entry = cache.get(key);
    if (!entry) return;
    if (canRefresh(entry)) return run(key);
    entry.stale = true;
  }));
}

/** A change may be newer than an in-flight request. Schedule one follow-up read. */
export function invalidateAfterChange(...keys: string[]): Promise<unknown[]> {
  for (const key of keys) {
    const entry = cache.get(key);
    if (entry?.promise) entry.stale = true;
  }
  return invalidate(...keys);
}

/** A confirmed event supersedes older reads. Optimistic edits still need reconciliation. */
export function publishQueryData<T>(key: string, data: T): void {
  entryFor(key).pushVersion += 1;
  setQueryData(key, () => data);
}

/** Optimistically replace cached data (e.g. flip a switch before the IPC call returns). */
export function setQueryData<T>(key: string, updater: (current: T | undefined) => T | undefined): void {
  const entry = entryFor(key);
  entry.data = updater(entry.data as T | undefined);
  if (entry.data !== undefined) {
    entry.error = undefined;
    entry.updatedAt = Date.now();
  }
  notify(entry);
}

export function getQueryData<T>(key: string): T | undefined {
  return cache.get(key)?.data as T | undefined;
}

function useQueryEntry(key: string): Entry {
  const subscribe = useCallback((listener: () => void) => {
    const entry = entryFor(key);
    entry.listeners.add(listener);
    return () => entry.listeners.delete(listener);
  }, [key]);
  useSyncExternalStore(subscribe, () => entryFor(key).version);
  return entryFor(key);
}

/** Subscribe to cache data that is set locally and has no fetcher. */
export function useCachedQueryData<T>(key: string): T | undefined {
  return useQueryEntry(key).data as T | undefined;
}

/** Test helper. */
export function resetQueryCache(): void {
  cache.clear();
}

let focusListenerInstalled = false;
function installFocusListener(): void {
  if (focusListenerInstalled || typeof window === "undefined") return;
  focusListenerInstalled = true;
  const refresh = () => {
    for (const [key, entry] of cache) {
      if (canRefresh(entry) && needsRefresh(entry)) void run(key);
    }
  };
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refresh);
}

export interface QueryState<T> {
  data: T | undefined;
  error: unknown;
  /** True only while there is no data yet. */
  loading: boolean;
  /** True whenever a request is in flight (including background refreshes). */
  fetching: boolean;
  refetch: () => Promise<unknown>;
}

export function useQuery<T>(key: string, fetcher: () => Promise<T>, options: { enabled?: boolean } = {}): QueryState<T> {
  const enabled = options.enabled ?? true;
  const entry = useQueryEntry(key);
  entry.fetcher = fetcher as () => Promise<unknown>;

  useEffect(() => {
    installFocusListener();
    if (!enabled) return;
    const current = entryFor(key);
    current.enabledCount += 1;
    if (canRefresh(current) && needsRefresh(current)) void run(key);
    return () => {
      current.enabledCount = Math.max(0, current.enabledCount - 1);
    };
  }, [key, enabled]);

  const refetch = useCallback(() => run(key), [key]);
  const fetching = Boolean(entry.promise);
  return {
    data: entry.data as T | undefined,
    error: entry.error,
    loading: enabled && entry.data === undefined && (fetching || entry.updatedAt === 0) && !entry.error,
    fetching,
    refetch
  };
}

export type MutationResult<R> = { ok: true; value: R } | { ok: false; error: string };

export interface MutationState<A extends unknown[], R> {
  run: (...args: A) => Promise<MutationResult<R>>;
  pending: boolean;
  error: string | null;
  reset: () => void;
}

/**
 * Wraps an async action with pending/error state. The returned `run` never
 * throws: failures land in `error` (for inline display) and resolve to { ok: false }.
 */
export function useMutation<A extends unknown[], R>(action: (...args: A) => Promise<R>): MutationState<A, R> {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const actionRef = useRef(action);
  actionRef.current = action;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const runAction = useCallback(async (...args: A): Promise<MutationResult<R>> => {
    setPending(true);
    setError(null);
    try {
      return { ok: true, value: await actionRef.current(...args) };
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      if (mounted.current) setError(message);
      return { ok: false, error: message };
    } finally {
      if (mounted.current) setPending(false);
    }
  }, []);

  const reset = useCallback(() => setError(null), []);

  return { run: runAction, pending, error, reset };
}
