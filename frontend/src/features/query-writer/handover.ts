/**
 * Hands a query to Query Writer in a new tab, so the page it came from keeps
 * its unsaved edits. A new tab starts with a copy of this tab's session
 * storage, which keeps the SQL out of the address and the server's logs.
 */
const KEY = "query-writer-handover";

export interface HandedOverQuery {
  sql: string;
  params: Record<string, string>;
}

export function openInQueryWriter(query: HandedOverQuery): void {
  window.sessionStorage.setItem(KEY, JSON.stringify(query));
  window.open("/query-writer", "_blank");
  window.sessionStorage.removeItem(KEY);
}

export function readHandedOverQuery(): HandedOverQuery | null {
  try {
    const stored = window.sessionStorage.getItem(KEY);
    return stored ? (JSON.parse(stored) as HandedOverQuery) : null;
  } catch {
    return null;
  }
}

export function clearHandedOverQuery(): void {
  window.sessionStorage.removeItem(KEY);
}
