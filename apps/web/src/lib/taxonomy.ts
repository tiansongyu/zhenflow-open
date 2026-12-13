import type { MediaCard, WatchlistStatus } from '../types/api';

export type PrimaryCategoryKey = 'movie' | 'series' | 'anime' | 'variety';
export type CatalogCategoryKey = 'all' | PrimaryCategoryKey | 'documentary';
export type FavoriteCategoryFilter = 'all' | PrimaryCategoryKey;
export type FavoriteSortKey = 'recent' | 'year' | 'rating' | 'name';

export interface CategoryMeta {
  key: CatalogCategoryKey;
  label: string;
  shortLabel: string;
  tagline: string;
  homeSectionKey?: string;
}

export const PRIMARY_CATEGORIES: CategoryMeta[] = [
  {
    key: 'movie',
    label: '电影',
    shortLabel: '电影',
    tagline: '院线热映、影史经典与高分精选电影',
    homeSectionKey: 'global_trending_movies',
  },
  {
    key: 'series',
    label: '剧集',
    shortLabel: '剧集',
    tagline: '华语热播、美剧英剧、韩剧日剧全覆盖',
    homeSectionKey: 'global_trending_series',
  },
  {
    key: 'anime',
    label: '动漫',
    shortLabel: '动漫',
    tagline: '人气新番、长篇连载与高分动画电影',
    homeSectionKey: 'global_trending_anime',
  },
  {
    key: 'variety',
    label: '综艺',
    shortLabel: '综艺',
    tagline: '爆款真人秀、脱口秀、音综与推理综艺',
    homeSectionKey: 'global_trending_variety',
  },
];

export const ALL_CATALOG_CATEGORIES: CategoryMeta[] = [
  ...PRIMARY_CATEGORIES,
  {
    key: 'documentary',
    label: '纪录片',
    shortLabel: '纪录片',
    tagline: '自然、人文、历史与高分纪实巨制',
  },
  {
    key: 'all',
    label: '全部片库',
    shortLabel: '全部',
    tagline: '全站影视联邦聚合检索',
  },
];

export interface FilterOption {
  value: string;
  label: string;
}

export const SORT_OPTIONS: FilterOption[] = [
  { value: 'popularity', label: '近期推荐' },
  { value: 'rating', label: '高分好评' },
  { value: 'release_date', label: '最新上映' },
];

export const YEAR_OPTIONS: FilterOption[] = [
  { value: 'all', label: '全部' },
  { value: 'recent3', label: '近三年' },
  { value: '2026', label: '2026' },
  { value: '2025', label: '2025' },
  { value: '2024', label: '2024' },
  { value: '2023', label: '2023' },
  { value: '2022', label: '2022' },
  { value: '2021', label: '2021' },
  { value: '2020s', label: '2020年代' },
  { value: '2010s', label: '2010年代' },
  { value: '2000s', label: '2000年代' },
  { value: 'earlier', label: '更早' },
];

export const REGION_OPTIONS: FilterOption[] = [
  { value: 'all', label: '全部' },
  { value: '华语', label: '华语' },
  { value: '欧美', label: '欧美' },
  { value: '中国大陆', label: '中国大陆' },
  { value: '香港', label: '香港' },
  { value: '台湾', label: '台湾' },
  { value: '日本', label: '日本' },
  { value: '韩国', label: '韩国' },
  { value: '美国', label: '美国' },
  { value: '英国', label: '英国' },
  { value: '法国', label: '法国' },
];

const GENRES_BY_CATEGORY: Record<CatalogCategoryKey, string[]> = {
  movie: ['动作', '喜剧', '爱情', '科幻', '悬疑', '惊悚', '犯罪', '剧情', '奇幻', '冒险', '战争', '动画'],
  series: ['剧情', '爱情', '喜剧', '古装', '悬疑', '惊悚', '犯罪', '动作', '武侠', '奇幻', '科幻', '家庭'],
  anime: ['动作', '奇幻', '冒险', '热血', '喜剧', '爱情', '科幻', '校园', '治愈', '日常', '悬疑', '机战'],
  variety: ['真人秀', '脱口秀', '音乐', '旅行', '美食', '推理', '游戏', '喜剧', '选秀', '文化', '亲子', '访谈'],
  documentary: ['自然', '历史', '人文', '美食', '科学', '犯罪', '宇宙', '动物', '传记', '社会'],
  all: ['剧情', '科幻', '悬疑', '喜剧', '动作', '犯罪', '爱情', '奇幻', '惊悚', '动画', '真人秀', '纪录片'],
};

export function normalizeCatalogCategory(raw?: string | null): CatalogCategoryKey {
  switch ((raw || '').trim().toLowerCase()) {
    case 'movie':
      return 'movie';
    case 'series':
    case 'tv':
      return 'series';
    case 'anime':
      return 'anime';
    case 'variety':
      return 'variety';
    case 'documentary':
      return 'documentary';
    default:
      return 'all';
  }
}

export function getCategoryMeta(cat: CatalogCategoryKey): CategoryMeta {
  return ALL_CATALOG_CATEGORIES.find((c) => c.key === cat) ?? ALL_CATALOG_CATEGORIES[0];
}

export function getGenreOptionsForCategory(cat: CatalogCategoryKey): FilterOption[] {
  const list = GENRES_BY_CATEGORY[cat] ?? GENRES_BY_CATEGORY.all;
  return [{ value: 'all', label: '全部' }, ...list.map((g) => ({ value: g, label: g }))];
}

export function classifyFavoriteCategory(
  item: Pick<MediaCard, 'kind' | 'content_category' | 'genres'>,
): PrimaryCategoryKey {
  const cat = (item.content_category || '').toLowerCase();
  if (cat === 'movie') return 'movie';
  if (cat === 'anime') return 'anime';
  if (cat === 'variety') return 'variety';
  if (cat === 'series') return 'series';
  const genres = item.genres || [];
  if (genres.some((g) => /真人秀|脱口秀|综艺|选秀/.test(g))) return 'variety';
  if (genres.some((g) => /动画|动漫|anime/i.test(g))) return 'anime';
  return item.kind === 'movie' ? 'movie' : 'series';
}

export function computeFavoriteCounts<T extends Pick<MediaCard, 'kind' | 'content_category' | 'genres'>>(
  items: T[],
): Record<FavoriteCategoryFilter, number> {
  const counts: Record<FavoriteCategoryFilter, number> = {
    all: items.length,
    movie: 0,
    series: 0,
    anime: 0,
    variety: 0,
  };
  for (const item of items) {
    counts[classifyFavoriteCategory(item)] += 1;
  }
  return counts;
}

export interface WatchlistLike extends MediaCard {
  list_status: WatchlistStatus;
}

export function filterAndSortFavorites<T extends WatchlistLike>(
  items: T[],
  categoryFilter: FavoriteCategoryFilter,
  statusFilter: 'all' | WatchlistStatus,
  sortKey: FavoriteSortKey,
): T[] {
  const filtered = items.filter((item) => {
    if (categoryFilter !== 'all' && classifyFavoriteCategory(item) !== categoryFilter) {
      return false;
    }
    if (statusFilter !== 'all' && item.list_status !== statusFilter) {
      return false;
    }
    return true;
  });

  if (sortKey === 'recent') return filtered;

  const sorted = filtered.slice();
  if (sortKey === 'year') {
    sorted.sort((a, b) => (b.release_year ?? 0) - (a.release_year ?? 0));
  } else if (sortKey === 'rating') {
    const scoreOf = (m: T) => m.douban_rating ?? m.imdb_rating ?? m.vote_average ?? 0;
    sorted.sort((a, b) => scoreOf(b) - scoreOf(a));
  } else if (sortKey === 'name') {
    sorted.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'));
  }
  return sorted;
}
