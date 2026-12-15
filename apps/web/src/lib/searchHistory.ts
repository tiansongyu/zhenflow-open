const MAX_GUEST_SEARCH_HISTORY = 12;
export const MAX_SEARCH_QUERY_CHARS = 120;

export interface SearchHistoryRecord {
  id: string;
  query: string;
  search_count: number;
  first_searched_at: string;
  last_searched_at: string;
}

const guestListeners = new Set<() => void>();

function notifyGuestSearchListeners() {
  for (const listener of guestListeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors.
    }
  }
}

export function subscribeGuestSearchHistory(listener: () => void): () => void {
  guestListeners.add(listener);
  return () => {
    guestListeners.delete(listener);
  };
}

function storageKey(userId?: string | null): string {
  return `zf_search_history_${userId || 'anon'}`;
}

/**
 * Mirrors the server's `sanitize_search_query` rules so optimistic client state
 * and cloud PostgreSQL deduplication always agree on keys and length bounds.
 */
export function normalizeSearchHistoryQuery(
  raw: string,
): { clean: string; normalized: string } | null {
  let collapsed = '';
  let prevSpace = true;
  let count = 0;

  for (const ch of raw) {
    if (/[\s\r\n\t]/.test(ch)) {
      if (!prevSpace && count < MAX_SEARCH_QUERY_CHARS) {
        collapsed += ' ';
        count += 1;
        prevSpace = true;
      }
      continue;
    }
    const code = ch.codePointAt(0) ?? 0;
    if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) {
      continue;
    }
    if (count >= MAX_SEARCH_QUERY_CHARS) break;
    collapsed += ch;
    count += 1;
    prevSpace = false;
  }

  const clean = collapsed.trim();
  if (!clean) return null;

  const normalized = Array.from(clean.toLowerCase())
    .slice(0, MAX_SEARCH_QUERY_CHARS)
    .join('')
    .trim();
  if (!normalized) return null;

  return { clean, normalized };
}

/**
 * Optimistically prepends or promotes a search query in an unbounded cloud history list,
 * deduplicating by canonical normalized key.
 */
export function upsertCloudSearchHistoryItem(
  items: SearchHistoryRecord[],
  rawQuery: string,
  nowIso = new Date().toISOString(),
  serverEntry?: SearchHistoryRecord,
): { items: SearchHistoryRecord[]; inserted: boolean } {
  const parsed = normalizeSearchHistoryQuery(serverEntry?.query ?? rawQuery);
  if (!parsed) return { items, inserted: false };

  const existing = items.find((item) => {
    const key = normalizeSearchHistoryQuery(item.query)?.normalized;
    return key === parsed.normalized || (serverEntry && item.id === serverEntry.id);
  });

  const nextEntry: SearchHistoryRecord = serverEntry ?? {
    id: existing?.id ?? `pending:${parsed.normalized}`,
    query: parsed.clean,
    search_count: (existing?.search_count ?? 0) + 1,
    first_searched_at: existing?.first_searched_at ?? nowIso,
    last_searched_at: nowIso,
  };

  const remaining = items.filter((item) => {
    if (serverEntry && item.id === serverEntry.id) return false;
    const key = normalizeSearchHistoryQuery(item.query)?.normalized;
    return key !== parsed.normalized;
  });

  return {
    items: [nextEntry, ...remaining],
    inserted: !existing,
  };
}

/**
 * Removes an item from an unbounded cloud history list by id or normalized query.
 */
export function removeCloudSearchHistoryItem(
  items: SearchHistoryRecord[],
  target: { id?: string; query?: string },
): { items: SearchHistoryRecord[]; removed: boolean } {
  const targetNorm = target.query
    ? normalizeSearchHistoryQuery(target.query)?.normalized
    : undefined;

  const next = items.filter((item) => {
    if (target.id && item.id === target.id) return false;
    if (targetNorm) {
      const key = normalizeSearchHistoryQuery(item.query)?.normalized;
      if (key === targetNorm) return false;
    }
    return true;
  });

  return {
    items: next,
    removed: next.length !== items.length,
  };
}

/**
 * Flattens paginated cloud history responses while eliminating cross-page duplicates
 * that can occur when new searches shift offset boundaries between page fetches.
 */
export function mergeSearchHistoryPages(
  pages: SearchHistoryRecord[][],
): SearchHistoryRecord[] {
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const merged: SearchHistoryRecord[] = [];

  for (const page of pages) {
    for (const item of page) {
      const key = normalizeSearchHistoryQuery(item.query)?.normalized ?? item.query.toLowerCase();
      if (seenIds.has(item.id) || seenKeys.has(key)) continue;
      seenIds.add(item.id);
      seenKeys.add(key);
      merged.push(item);
    }
  }

  return merged;
}

export function loadSearchHistory(userId?: string | null): string[] {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .slice(0, MAX_GUEST_SEARCH_HISTORY);
  } catch {
    return [];
  }
}

export function addSearchHistoryTerm(
  term: string,
  current: string[],
  userId?: string | null,
): string[] {
  const parsed = normalizeSearchHistoryQuery(term);
  if (!parsed) return current;
  const next = [
    parsed.clean,
    ...current.filter(
      (item) => normalizeSearchHistoryQuery(item)?.normalized !== parsed.normalized,
    ),
  ].slice(0, MAX_GUEST_SEARCH_HISTORY);
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(next));
  } catch {
    // Ignore storage quota errors.
  }
  if (!userId) notifyGuestSearchListeners();
  return next;
}

export function removeSearchHistoryTerm(
  term: string,
  current: string[],
  userId?: string | null,
): string[] {
  const target = normalizeSearchHistoryQuery(term)?.normalized ?? term.trim().toLowerCase();
  const next = current.filter(
    (item) => (normalizeSearchHistoryQuery(item)?.normalized ?? item.trim().toLowerCase()) !== target,
  );
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(next));
  } catch {
    // Ignore storage errors.
  }
  if (!userId) notifyGuestSearchListeners();
  return next;
}

export function clearSearchHistory(userId?: string | null): string[] {
  try {
    localStorage.removeItem(storageKey(userId));
  } catch {
    // Ignore storage errors.
  }
  if (!userId) notifyGuestSearchListeners();
  return [];
}
