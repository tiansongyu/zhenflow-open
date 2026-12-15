import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  type InfiniteData,
  useInfiniteQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useAuth } from '../contexts/AuthContext';
import { api } from './api';
import {
  addSearchHistoryTerm,
  clearSearchHistory as clearLocalSearchHistory,
  loadSearchHistory,
  mergeSearchHistoryPages,
  normalizeSearchHistoryQuery,
  removeCloudSearchHistoryItem,
  removeSearchHistoryTerm,
  subscribeGuestSearchHistory,
  upsertCloudSearchHistoryItem,
} from './searchHistory';
import type { SearchHistoryEntry, SearchHistoryListResponse } from '../types/api';

const PAGE_SIZE = 200;

function searchHistoryQueryKey(userId: string) {
  return ['search-history', userId] as const;
}

/**
 * Unified search history hook backed by cloud PostgreSQL (`/api/v1/me/search-history`)
 * for authenticated accounts and browser localStorage for anonymous guests.
 */
export function useSearchHistory() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const userId = user?.id ?? null;

  const [guestTerms, setGuestTerms] = useState<string[]>(() => loadSearchHistory(null));

  useEffect(() => {
    if (userId) return;
    setGuestTerms(loadSearchHistory(null));
    return subscribeGuestSearchHistory(() => {
      setGuestTerms(loadSearchHistory(null));
    });
  }, [userId]);

  const cloudQuery = useInfiniteQuery({
    queryKey: userId ? searchHistoryQueryKey(userId) : ['search-history', 'guest'],
    queryFn: ({ pageParam }) => api.getSearchHistory(PAGE_SIZE, pageParam),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) => {
      if (!lastPage.has_more) return undefined;
      return allPages.reduce((sum, page) => sum + page.items.length, 0);
    },
    enabled: Boolean(userId),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });

  const items: SearchHistoryEntry[] = useMemo(() => {
    if (userId) {
      const pages = cloudQuery.data?.pages.map((p) => p.items) ?? [];
      return mergeSearchHistoryPages(pages);
    }
    return guestTerms.map((term) => ({
      id: `guest:${normalizeSearchHistoryQuery(term)?.normalized ?? term.toLowerCase()}`,
      query: term,
      search_count: 1,
      first_searched_at: '',
      last_searched_at: '',
    }));
  }, [cloudQuery.data?.pages, guestTerms, userId]);

  const terms = useMemo(() => items.map((entry) => entry.query), [items]);
  const total = userId ? (cloudQuery.data?.pages[0]?.total ?? items.length) : guestTerms.length;
  const hasMore = Boolean(userId && cloudQuery.hasNextPage);

  const patchCloudCache = useCallback(
    (
      updater: (
        data: InfiniteData<SearchHistoryListResponse, number>,
      ) => InfiniteData<SearchHistoryListResponse, number>,
    ) => {
      if (!userId) return;
      queryClient.setQueryData<InfiniteData<SearchHistoryListResponse, number>>(
        searchHistoryQueryKey(userId),
        (prev) => {
          const base: InfiniteData<SearchHistoryListResponse, number> = prev ?? {
            pages: [{ items: [], total: 0, has_more: false }],
            pageParams: [0],
          };
          return updater(base);
        },
      );
    },
    [queryClient, userId],
  );

  const refresh = useCallback(() => {
    if (!userId) {
      setGuestTerms(loadSearchHistory(null));
      return;
    }
    void queryClient.invalidateQueries({ queryKey: searchHistoryQueryKey(userId) });
  }, [queryClient, userId]);

  const recordSearch = useCallback(
    (term: string, opts?: { persist?: boolean }) => {
      const parsed = normalizeSearchHistoryQuery(term);
      if (!parsed) return;

      if (!userId) {
        setGuestTerms((prev) => addSearchHistoryTerm(parsed.clean, prev, null));
        return;
      }

      const nowIso = new Date().toISOString();
      patchCloudCache((prev) => {
        const merged = mergeSearchHistoryPages(prev.pages.map((p) => p.items));
        const { items: nextItems, inserted } = upsertCloudSearchHistoryItem(
          merged,
          parsed.clean,
          nowIso,
        );
        const prevTotal = prev.pages[0]?.total ?? merged.length;
        const nextTotal = inserted ? prevTotal + 1 : prevTotal;
        const lastHasMore = prev.pages[prev.pages.length - 1]?.has_more ?? false;
        return {
          pages: [
            {
              items: nextItems,
              total: nextTotal,
              has_more: lastHasMore,
            },
          ],
          pageParams: [0],
        };
      });

      if (opts?.persist) {
        void api
          .addSearchHistory(parsed.clean)
          .then((saved) => {
            patchCloudCache((prev) => {
              const merged = mergeSearchHistoryPages(prev.pages.map((p) => p.items));
              const { items: nextItems } = upsertCloudSearchHistoryItem(
                merged,
                saved.query,
                saved.last_searched_at,
                saved,
              );
              const prevTotal = prev.pages[0]?.total ?? nextItems.length;
              const lastHasMore = prev.pages[prev.pages.length - 1]?.has_more ?? false;
              return {
                pages: [
                  {
                    items: nextItems,
                    total: Math.max(prevTotal, nextItems.length),
                    has_more: lastHasMore,
                  },
                ],
                pageParams: [0],
              };
            });
          })
          .catch(() => {
            void queryClient.invalidateQueries({ queryKey: searchHistoryQueryKey(userId) });
          });
      }
    },
    [patchCloudCache, queryClient, userId],
  );

  const removeEntry = useCallback(
    async (entry: Pick<SearchHistoryEntry, 'id' | 'query'>) => {
      if (!userId) {
        setGuestTerms((prev) => removeSearchHistoryTerm(entry.query, prev, null));
        return;
      }

      patchCloudCache((prev) => {
        const merged = mergeSearchHistoryPages(prev.pages.map((p) => p.items));
        const { items: nextItems, removed } = removeCloudSearchHistoryItem(merged, entry);
        const prevTotal = prev.pages[0]?.total ?? merged.length;
        const nextTotal = removed ? Math.max(0, prevTotal - 1) : prevTotal;
        const lastHasMore = prev.pages[prev.pages.length - 1]?.has_more ?? false;
        return {
          pages: [
            {
              items: nextItems,
              total: nextTotal,
              has_more: lastHasMore,
            },
          ],
          pageParams: [0],
        };
      });

      try {
        if (!entry.id.startsWith('pending:')) {
          await api.deleteSearchHistoryEntry(entry.id);
        } else {
          // Resolve the authoritative server UUID if the user deleted an optimistic item mid-flight.
          const latest = await api.getSearchHistory(50, 0);
          const targetNorm = normalizeSearchHistoryQuery(entry.query)?.normalized;
          const match = latest.items.find(
            (item) => normalizeSearchHistoryQuery(item.query)?.normalized === targetNorm,
          );
          if (match) {
            await api.deleteSearchHistoryEntry(match.id);
          }
        }
      } catch {
        void queryClient.invalidateQueries({ queryKey: searchHistoryQueryKey(userId) });
      }
    },
    [patchCloudCache, queryClient, userId],
  );

  const clearAll = useCallback(async () => {
    if (!userId) {
      setGuestTerms(clearLocalSearchHistory(null));
      return;
    }

    patchCloudCache(() => ({
      pages: [{ items: [], total: 0, has_more: false }],
      pageParams: [0],
    }));

    try {
      await api.clearSearchHistory();
    } catch {
      void queryClient.invalidateQueries({ queryKey: searchHistoryQueryKey(userId) });
    }
  }, [patchCloudCache, queryClient, userId]);

  const loadMore = useCallback(async () => {
    if (!userId || !cloudQuery.hasNextPage || cloudQuery.isFetchingNextPage) return;
    await cloudQuery.fetchNextPage();
  }, [cloudQuery, userId]);

  return {
    items,
    terms,
    total,
    hasMore,
    isLoading: Boolean(userId && cloudQuery.isLoading),
    isLoadingMore: Boolean(userId && cloudQuery.isFetchingNextPage),
    isCloudSynced: Boolean(userId),
    loadMore,
    recordSearch,
    removeEntry,
    clearAll,
    refresh,
  };
}
