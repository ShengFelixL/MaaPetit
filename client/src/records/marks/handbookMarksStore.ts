/** The marks that this browser keeps under a key, of the things that there are */
export function readKnownProgress<T extends string | number>(key: string, ids: ReadonlySet<T>): Set<T> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(stored)) return new Set(stored.filter((id): id is T => ids.has(id)));
  } catch {
    // The in-memory catalog remains usable with unavailable or malformed storage.
  }
  return new Set();
}
