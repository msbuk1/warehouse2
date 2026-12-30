/**
 * Tiny localStorage helpers for small persisted UI preferences (the
 * sidebar rail, the document rail). Values are plain strings; each
 * caller owns its key and its meaning. Storage can be unavailable or
 * full (private mode, quota, policy): reads fall back to null and
 * writes are dropped, leaving the in-memory state for the screen.
 */
export function readPersistedPreference(key: string): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writePersistedPreference(key: string, value: string): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Keep the in-memory state for the current screen.
  }
}
