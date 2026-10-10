// Per-tab cache for display data the API cannot serve back. Never tokens or credentials.
const PREFIX = 'ticketing:';

// Mirror so the cache still works for this page when storage is blocked.
const memory = new Map<string, unknown>();

export function readCache<T>(key: string, isValid: (value: unknown) => value is T): T | null {
  if (memory.has(key)) {
    const value = memory.get(key);

    return isValid(value) ? value : null;
  }

  try {
    const raw = window.sessionStorage.getItem(PREFIX + key);
    const parsed: unknown = raw === null ? null : JSON.parse(raw);

    if (isValid(parsed)) {
      memory.set(key, parsed);

      return parsed;
    }
  } catch {
    // Unreadable or blocked: treat as empty.
  }

  return null;
}

export function writeCache(key: string, value: unknown): void {
  memory.set(key, value);

  try {
    window.sessionStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the in-memory copy still serves this page.
  }
}

/** Called on sign-out, so the next account in this tab starts clean. */
export function clearCache(): void {
  memory.clear();

  try {
    for (const key of Object.keys(window.sessionStorage)) {
      if (key.startsWith(PREFIX)) {
        window.sessionStorage.removeItem(key);
      }
    }
  } catch {
    // Nothing to clear.
  }
}
