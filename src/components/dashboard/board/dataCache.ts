// One shared, keyed data cache for every dashboard widget.
//
// Why this exists (lag + memory):
// - Several widgets often read the same endpoint (the Desk board's five
//   occupancy widgets all read /bookings/occupancy). Keyed de-duplication
//   means they share ONE in-flight request and ONE stored response.
// - Entries are capped (LRU, MAX_ENTRIES) so a long-lived dashboard tab on a
//   shared mess terminal can't grow without bound; entries still subscribed
//   to by a mounted widget are never evicted.
// - A request whose last subscriber unmounts is aborted (deferred one tick so
//   React StrictMode's mount/unmount/mount doesn't cancel a live request).
// - While refreshing, the previous data stays in place - no skeleton flash.
// - clearWidgetCache() runs on logout so one account's figures never leak
//   into the next account's session on a shared terminal.
import { useCallback, useSyncExternalStore } from 'react';

export interface DataState<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
}

type Fetcher<T> = (signal: AbortSignal) => Promise<T>;

interface Entry {
  state: DataState<unknown>;
  fetchedAt: number;
  ttl: number;
  fetcher: Fetcher<unknown>;
  promise?: Promise<void>;
  ctrl?: AbortController;
  subs: Set<() => void>;
}

const MAX_ENTRIES = 40;
const DEFAULT_TTL = 30_000;
const REFRESH_SLACK = 5_000;
const cache = new Map<string, Entry>();
const EMPTY: DataState<unknown> = { data: undefined, error: undefined, loading: false };

function setState(e: Entry, patch: Partial<DataState<unknown>>) {
  e.state = { ...e.state, ...patch };
  e.subs.forEach(fn => fn());
}

function touch(key: string, e: Entry) {
  cache.delete(key);
  cache.set(key, e);
  if (cache.size <= MAX_ENTRIES) return;
  for (const [k, v] of cache) {
    if (cache.size <= MAX_ENTRIES) break;
    if (v.subs.size === 0 && !v.promise) cache.delete(k);
  }
}

// slack: how close to its ttl an entry may be and still count as due. The
// minute timer passes a few seconds so data fetched just after the timer
// started isn't skipped as "59.7s old" and left for a whole extra minute.
function load(key: string, e: Entry, force = false, slack = 0) {
  if (e.promise) return;
  if (!force && e.state.data !== undefined && Date.now() - e.fetchedAt < e.ttl - slack) return;
  const ctrl = new AbortController();
  e.ctrl = ctrl;
  setState(e, { loading: true });
  e.promise = e.fetcher(ctrl.signal)
    .then(data => { e.fetchedAt = Date.now(); setState(e, { data, error: undefined }); })
    .catch(err => { if (!ctrl.signal.aborted) setState(e, { error: err }); })
    .finally(() => {
      e.promise = undefined;
      e.ctrl = undefined;
      setState(e, { loading: false });
    });
  touch(key, e);
}

function getEntry(key: string, fetcher: Fetcher<unknown>, ttl: number): Entry {
  let e = cache.get(key);
  if (!e) {
    e = { state: EMPTY, fetchedAt: 0, ttl, fetcher, subs: new Set() };
    cache.set(key, e);
    touch(key, e);
  } else {
    e.fetcher = fetcher;
    e.ttl = ttl;
  }
  return e;
}

/** Subscribe a widget to a keyed data source. Pass key=null to stay idle
 * (e.g. the viewer lacks the permission, or the widget is still off-screen). */
export function useWidgetData<T>(key: string | null, fetcher: Fetcher<T>, opts: { ttl?: number } = {}): DataState<T> & { refresh: () => void } {
  const ttl = opts.ttl ?? DEFAULT_TTL;

  const subscribe = useCallback((cb: () => void) => {
    if (!key) return () => {};
    const e = getEntry(key, fetcher as Fetcher<unknown>, ttl);
    e.subs.add(cb);
    load(key, e);
    return () => {
      e.subs.delete(cb);
      setTimeout(() => {
        if (e.subs.size === 0 && e.ctrl) e.ctrl.abort();
      }, 0);
    };
    // fetcher identity is intentionally ignored: the key fully names the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ttl]);

  const getSnapshot = useCallback(() => (key ? (cache.get(key)?.state ?? EMPTY) : EMPTY), [key]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot) as DataState<T>;

  const refresh = useCallback(() => {
    if (!key) return;
    const e = cache.get(key);
    if (e) load(key, e, true);
  }, [key]);

  return { ...state, loading: state.loading || (key !== null && state.data === undefined && state.error === undefined), refresh };
}

/** Refetch every source a mounted widget is showing, once it's past its
 * own freshness window (slow-moving trends keep a longer ttl). */
export function refreshVisibleWidgets() {
  for (const [key, e] of cache) {
    if (e.subs.size > 0) load(key, e, false, REFRESH_SLACK);
  }
}

/** Abort everything and forget all data - called on logout. */
export function clearWidgetCache() {
  for (const e of cache.values()) e.ctrl?.abort();
  cache.clear();
}

let boundUser: number | null = null;
/** Forget everything if a different account is now looking at the board
 * (belt-and-braces alongside the logout hook - covers an expired session
 * that bounced to the login page without going through logout()). */
export function bindCacheToUser(userId: number) {
  if (boundUser !== null && boundUser !== userId) clearWidgetCache();
  boundUser = userId;
}

/** Dev/diagnostic: how many entries the cache holds right now. */
export function widgetCacheSize() {
  return cache.size;
}
