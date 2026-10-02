// Discovery metadata for widgets: lazily AI-completed, persisted on the widget
// record, carried into library snapshots and publication artifacts.
//
//   ensureWidgetMeta(widgetId, title)          → existing meta, or generate+persist
//   ensureWidgetMeta(widgetId, title, {force}) → regenerate (post-codegen refresh)
//
// Generation goes through the platform proxy (/api/widgets/meta, small model).
// When the call fails (offline, BYOK-only deployments without a platform key),
// a quiet heuristic fallback (title + detected connectors as tags) keeps the
// flow moving — publication review lets the author fix it up.

import { getWidgetRecord, setWidgetMeta, type WidgetMeta, type WidgetVersion } from '~/widgets/db'
import { scannableCode } from '~/widgets/files'
import { scanWidgetCode } from '~/connections/scanWidgetCode'

const CODE_SLICE = 16000
const PROMPT_SLICE = 4000

/** EVERY file of the active version, not just the entry: the venue tags below come from a
 *  static scan, and a widget whose `provider:` literals live in lib/data.js would otherwise
 *  be tagged with nothing at all. */
function activeCode(rec: { versions: WidgetVersion[]; activeVersionId: string | null }): string {
  const v = rec.versions.find((x) => x.id === rec.activeVersionId) ?? rec.versions[rec.versions.length - 1]
  return scannableCode(v)
}

function heuristicMeta(title: string, code: string): WidgetMeta {
  let tags: string[] = []
  try {
    tags = scanWidgetCode(code).venueIds.slice(0, 6)
  } catch {
    /* scan is best-effort */
  }
  return { description: title, category: 'other', tags }
}

/**
 * The name a head carries in `meta.title` — set by a rename from the mobile app, by
 * the server's auto-title for a build it finished alone (server/utils/widgetAutoTitle.ts)
 * and by an accepted private share (0156). WidgetMeta does not declare it, so it is
 * read loosely; it must survive a discovery-metadata write, which replaces `meta`.
 */
function headTitle(meta: unknown): string | null {
  const title = meta && typeof meta === 'object' ? (meta as { title?: unknown }).title : undefined
  return typeof title === 'string' && title.trim() ? title : null
}

/** A meta that holds only a name is not discovery metadata yet. */
function hasDiscoveryMeta(meta: WidgetMeta | undefined): meta is WidgetMeta {
  return !!meta && (!!meta.description?.trim() || !!meta.tags?.length)
}

// One in-flight generation per widget — the composer and the post-codegen hook
// can both ask around the same time.
const inflight = new Map<string, Promise<WidgetMeta | null>>()

export function useWidgetMeta() {
  async function ensureWidgetMeta(
    widgetId: string,
    title: string,
    opts?: { force?: boolean }
  ): Promise<WidgetMeta | null> {
    if (!import.meta.client) return null
    const rec = await getWidgetRecord(widgetId)
    if (!rec || !rec.versions.length) return null
    if (hasDiscoveryMeta(rec.meta) && !opts?.force) return rec.meta

    const running = inflight.get(widgetId)
    if (running) return running

    const job = (async (): Promise<WidgetMeta | null> => {
      const code = activeCode(rec)
      const prompt = (rec.versions.find((v) => v.id === rec.activeVersionId)?.prompt ?? '').slice(0, PROMPT_SLICE)
      let meta: WidgetMeta
      try {
        const res = await $fetch<{ meta: WidgetMeta }>('/api/widgets/meta', {
          method: 'POST',
          body: { title, prompt, code: code.slice(0, CODE_SLICE) }
        })
        meta = res.meta
      } catch {
        meta = hasDiscoveryMeta(rec.meta) ? rec.meta : heuristicMeta(title, code)
      }
      const name = headTitle(rec.meta)
      await setWidgetMeta(widgetId, name ? ({ ...meta, title: name } as WidgetMeta) : meta)
      return meta
    })().finally(() => inflight.delete(widgetId))

    inflight.set(widgetId, job)
    return job
  }

  return { ensureWidgetMeta }
}
