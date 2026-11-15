// What Discover can be narrowed to. Everything shareable is a widget now (bots and
// agents are gone; there is no separate "images" or "videos" shelf), so there is ONE
// switch — Only widgets — and the widget categories a widget is filed under when it
// is published (to the community feed, free, or the marketplace, paid).
//
// The server does the filtering (community_feed's p_kind + p_category, migration
// 0202); `matchesFeedFilter` is the same rule in the browser, for posts that arrive
// live and for the fallback while a database hasn't got 0202 yet.

import { WIDGET_CATEGORIES, isWidgetCategory, normalizeWidgetCategory, type WidgetCategory } from '~/codegen/metaContract'
import type { CommunityFeedItem } from '~/types/profileFeed'

export interface FeedFilter {
  /** Hide everything that isn't a widget post. Implied by a category. */
  widgetsOnly: boolean
  /** Only widgets filed under this category. */
  category: WidgetCategory | null
}

export const NO_FEED_FILTER: Readonly<FeedFilter> = Object.freeze({ widgetsOnly: false, category: null })

export function isFeedFilterActive(filter: FeedFilter): boolean {
  return filter.widgetsOnly || filter.category !== null
}

/** A category narrows to widgets by definition — only widgets are filed under one. */
export function showsWidgetsOnly(filter: FeedFilter): boolean {
  return filter.widgetsOnly || filter.category !== null
}

export function sameFeedFilter(a: FeedFilter, b: FeedFilter): boolean {
  return a.widgetsOnly === b.widgetsOnly && a.category === b.category
}

/** The category a widget post is filed under (legacy slugs folded), or null for any
 *  other kind of post. */
export function postCategory(item: Pick<CommunityFeedItem, 'kind' | 'artifact'>): WidgetCategory | null {
  if (item.kind !== 'widget') return null
  return normalizeWidgetCategory(item.artifact?.category)
}

export function matchesFeedFilter(
  item: Pick<CommunityFeedItem, 'kind' | 'artifact'>,
  filter: FeedFilter
): boolean {
  if (showsWidgetsOnly(filter) && item.kind !== 'widget') return false
  if (filter.category !== null && postCategory(item) !== filter.category) return false
  return true
}

export function filterByFeedFilter<T extends Pick<CommunityFeedItem, 'kind' | 'artifact'>>(
  items: T[],
  filter: FeedFilter
): T[] {
  if (!isFeedFilterActive(filter)) return items
  return items.filter((item) => matchesFeedFilter(item, filter))
}

/**
 * Deep links from before the redesign: `?view=widget` meant "widgets only";
 * `image` / `video` / `all` / `feed` picked shelves that no longer exist and land on
 * the unfiltered mosaic. A `?category=<slug>` link opens that category.
 */
export function feedFilterFromQuery(view: unknown, category: unknown): FeedFilter {
  const slug = typeof category === 'string' ? category.trim().toLowerCase() : ''
  if (isWidgetCategory(slug)) return { widgetsOnly: true, category: slug }
  return { widgetsOnly: view === 'widget', category: null }
}

export { WIDGET_CATEGORIES }
