// The widget's NAME on its record (`meta.title`) — pure helpers shared by the three storage
// drivers, kept out of db/index so the cloud and shared-screen drivers can import them without
// a cycle (db/index imports both of them).

import type { WidgetMeta } from '~/widgets/db'

/** Discovery metadata is regenerated wholesale; the NAME rides on it but is not part of that
 *  answer, so a regenerated meta keeps the name it found. */
export function withKeptTitle(next: WidgetMeta, current: WidgetMeta | undefined): WidgetMeta {
  return next.title === undefined && current?.title ? { ...next, title: current.title } : next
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
