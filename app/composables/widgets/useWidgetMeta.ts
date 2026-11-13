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
import { withAuthorCategory, withKeptTitle } from '~/widgets/db/meta'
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

/**
 * Ask the metadata model about a widget's code, for callers that hold the code but no
 * live record — a saved library entry being posted, for one. Never throws: a failed
 * call returns the heuristic answer (title + scanned venues as tags, category 'other').
 */
export async function generateMeta(input: { title: string; prompt?: string; code: string }): Promise<WidgetMeta> {
  try {
    return await requestMeta(input)
  } catch {
    return heuristicMeta(input.title, input.code)
  }
}

async function requestMeta(input: { title: string; prompt?: string; code: string; widgetId?: string }): Promise<WidgetMeta> {
  const res = await $fetch<{ meta: WidgetMeta }>('/api/widgets/meta', {
    method: 'POST',
    body: {
      title: input.title,
      prompt: (input.prompt ?? '').slice(0, PROMPT_SLICE),
      code: input.code.slice(0, CODE_SLICE),
      // Files the spend under the widget in its Stats tab (absent for a library entry).
      ...(input.widgetId ? { widgetId: input.widgetId } : {})
    }
  })
  if (!res?.meta || typeof res.meta !== 'object') throw new Error('No widget metadata in the reply')
  return res.meta
}

/** The discovery fields a meta is missing (no description and no tags) — worth generating. */
export function needsDiscoveryMeta(meta: WidgetMeta | undefined): boolean {
  return !hasDiscoveryMeta(meta)
}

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
      const prompt = rec.versions.find((v) => v.id === rec.activeVersionId)?.prompt ?? ''
      let meta: WidgetMeta
      try {
        meta = await requestMeta({ title, prompt, code, widgetId })
      } catch {
        // A failed call keeps the discovery fields the record already had.
        meta = hasDiscoveryMeta(rec.meta) ? rec.meta : heuristicMeta(title, code)
      }
      const previous = rec.meta
      const name = headTitle(previous)
      const next = name ? ({ ...meta, title: name } as WidgetMeta) : meta
      await setWidgetMeta(widgetId, next)
      // A category the author picked survives the regeneration (withKeptTitle keeps it
      // on the record), so hand back what was STORED for it, not the model's guess.
      const stored = withKeptTitle(next, previous)
      return stored.categoryByAuthor ? { ...meta, category: stored.category, categoryByAuthor: true } : meta
    })().finally(() => inflight.delete(widgetId))

    inflight.set(widgetId, job)
    return job
  }

  /**
   * The author picked `category` while publishing: write it on the widget's record so the
   * next publish starts from it and a regeneration after a code change keeps it.
   */
  async function setAuthorCategory(widgetId: string, category: string): Promise<void> {
    if (!import.meta.client) return
    const rec = await getWidgetRecord(widgetId)
    if (!rec) return
    if (rec.meta?.categoryByAuthor && rec.meta.category === category) return
    await setWidgetMeta(widgetId, withAuthorCategory(rec.meta, category))
  }

  return { ensureWidgetMeta, setAuthorCategory }
}
