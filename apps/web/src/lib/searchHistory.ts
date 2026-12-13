const MAX_SEARCH_HISTORY = 12;

function storageKey(userId?: string | null): string {
  return `zf_search_history_${userId || 'anon'}`;
}

export function loadSearchHistory(userId?: string | null): string[] {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .slice(0, MAX_SEARCH_HISTORY);
  } catch {
    return [];
  }
}

export function addSearchHistoryTerm(
  term: string,
  current: string[],
  userId?: string | null,
): string[] {
  const clean = term.trim();
  if (!clean) return current;
  const lower = clean.toLowerCase();
  const next = [
    clean,
    ...current.filter((item) => item.trim().toLowerCase() !== lower),
  ].slice(0, MAX_SEARCH_HISTORY);
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(next));
  } catch { /* ignore quota */ }
  return next;
}

export function removeSearchHistoryTerm(
  term: string,
  current: string[],
  userId?: string | null,
): string[] {
  const lower = term.trim().toLowerCase();
  const next = current.filter((item) => item.trim().toLowerCase() !== lower);
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(next));
  } catch { /* ignore */ }
  return next;
}

export function clearSearchHistory(userId?: string | null): string[] {
  try {
    localStorage.removeItem(storageKey(userId));
  } catch { /* ignore */ }
  return [];
}

/**
 * Merges anonymous guest search history (`zf_search_history_anon`) into a logged-in user's
 * search history without duplicates, then clears the anonymous bucket.
 */
export function mergeGuestSearchHistoryIntoUser(userId: string): string[] {
  if (!userId) return [];
  const guestTerms = loadSearchHistory(null);
  if (guestTerms.length === 0) return loadSearchHistory(userId);
  const existing = loadSearchHistory(userId);
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const term of [...guestTerms, ...existing]) {
    const clean = term.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(clean);
    if (merged.length >= MAX_SEARCH_HISTORY) break;
  }
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(merged));
    localStorage.removeItem(storageKey(null));
  } catch { /* ignore quota */ }
  return merged;
}
