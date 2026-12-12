import { useCallback, useRef, useState } from 'react';

type Key = string | number;

/** Locks an action while its request is in flight, so a double-click or a
 * repeated Enter can't send it twice. Key by row id to lock only that row.
 * The guard is a ref so it holds even before the next render. */
export function useBusy() {
  const inFlight = useRef(new Set<Key>());
  const [busy, setBusy] = useState<ReadonlySet<Key>>(() => new Set<Key>());

  const run = useCallback(async (key: Key, action: () => Promise<unknown>) => {
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setBusy(new Set(inFlight.current));
    try {
      await action();
    } finally {
      inFlight.current.delete(key);
      setBusy(new Set(inFlight.current));
    }
  }, []);

  const isBusy = useCallback((key: Key) => busy.has(key), [busy]);

  return { isBusy, run };
}
