import { useCallback, useRef, useState } from 'react';

/**
 * Runs one mutation at a time. The ref, not the state, is the guard: two clicks
 * in the same frame both see `busy === false` before React re-renders.
 */
export function useAction() {
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);

  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    if (inFlight.current) {
      return undefined;
    }

    inFlight.current = true;
    setBusy(true);

    try {
      return await action();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);

  return { busy, run };
}
