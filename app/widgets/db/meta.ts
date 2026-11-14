// The widget's NAME on its record (`meta.title`) — pure helpers shared by the three storage
// drivers, kept out of db/index so the cloud and shared-screen drivers can import them without
// a cycle (db/index imports both of them).

import type { WidgetMeta } from '~/widgets/db'

/** Discovery metadata is regenerated wholesale; the NAME rides on it but is not part of that
 *  answer, so a regenerated meta keeps the name it found. The same goes for a category the
 *  AUTHOR picked at publish time (`categoryByAuthor`): a regeneration after the next code
 *  change must not quietly swap it for the model's guess. A meta that carries its own
 *  `categoryByAuthor` (the author picking again) replaces it. */
export function withKeptTitle(next: WidgetMeta, current: WidgetMeta | undefined): WidgetMeta {
  let merged = next.title === undefined && current?.title ? { ...next, title: current.title } : next
  if (next.categoryByAuthor === undefined && current?.categoryByAuthor && current.category) {
    merged = { ...merged, category: current.category, categoryByAuthor: true }
  }
  return merged
}

/** `meta` with the author's own category on it, keeping everything else it had. */
export function withAuthorCategory(meta: WidgetMeta | undefined, category: string): WidgetMeta {
  return {
    ...meta,
    description: meta?.description ?? '',
    tags: meta?.tags ?? [],
    category,
    categoryByAuthor: true
  }
}

/** `meta` with the name set (or removed), keeping the discovery fields it already had. */
export function titledMeta(meta: WidgetMeta | undefined, title: string): WidgetMeta {
  const rest: WidgetMeta = {
    ...meta,
    description: meta?.description ?? '',
    category: meta?.category ?? '',
    tags: meta?.tags ?? []
  }
  delete rest.title
  return title ? { ...rest, title } : rest
}
