// Helpers of the widget chat (composables/widgets/useWidgetChat.ts) that its parts share.

import { getCurrentInstance } from 'vue'
import { getVenue } from '~/connections/connectionCatalog'
import { findPublicApiByPin, isPublicApiPin, loadPublicApiDirectory, publicApiPinNote, type PublicApi } from '~/connections/publicApiDirectory'
import { isUrlPin, urlPinNote, urlPinUrl } from '~/connections/urlPin'
import type { WidgetChatAuthor } from '~/widgets/db'

let _uidCounter = 0
export function uid(): string {
  const c: { randomUUID?: () => string } | undefined = typeof crypto !== 'undefined' ? crypto : undefined
  return c?.randomUUID ? c.randomUUID() : `m-${Date.now()}-${++_uidCounter}`
}

/**
 * Who is speaking, for a turn's immutable attribution stamp.
 *
 * Denormalized for the same reason WidgetVersionProvenance is: usernames are
 * user-settable, so resolving the author by joining live would rewrite the record of who
 * said what every time someone renamed themselves. This records the name as it was when
 * the turn was sent. Returns undefined outside a Nuxt context, in privacy mode, or when
 * signed out — there is simply nobody to attribute to.
 */
export function authorStamp(): WidgetChatAuthor | undefined {
  try {
    const { userId, profile } = useAuth()
    const author: WidgetChatAuthor = {}
    if (userId.value) author.id = userId.value
    if (profile.value?.username) author.username = profile.value.username
    if (profile.value?.avatar_url) author.avatarUrl = profile.value.avatar_url
    return author.id || author.username ? author : undefined
  } catch {
    return undefined
  }
}

/**
 * Instance-safe, failure-proof translator (the useWebEmbedAccess pattern).
 *
 * This composable is built from a component in the app but from bare harnesses in the
 * tests, where vue-i18n's useI18n() throws — and a missing i18n context must never be
 * the reason a refusal goes back to being silent, which is the whole point of the copy
 * it fetches. Falls back to the English string.
 */
export function translate(key: string, fallback: string): string {
  try {
    const t = getCurrentInstance()
      ? useI18n({ useScope: 'global' }).t
      : (useNuxtApp().$i18n as { t: (k: string) => string }).t
    const out = t(key)
    return out && out !== key ? out : fallback
  } catch {
    return fallback
  }
}

/**
 * The venues a conversation has drawn on so far, per widget — grow-only.
 *
 * Lives at module scope for the same reason the settled-turn set in useWidgetBuildJobs
 * does: it is per-widget knowledge that has to outlive any one component instance, and
 * it holds nothing but venue ids. Deliberately NOT persisted — a reload starts the
 * conversation's cached prefix over anyway (an ephemeral cache entry is long gone), so
 * there is nothing for stored state to protect.
 */
const _contextVenues = new Map<string, string[]>()

/** Widen this widget's venue set with whatever this turn matched, and return the union
 *  in a STABLE order — the same ids in a different order are different bytes, and
 *  different bytes are a cache miss. */
export function widenContextVenues(widgetId: string, matched: string[]): string[] {
  const merged = [...new Set([...(_contextVenues.get(widgetId) ?? []), ...matched])].sort()
  _contextVenues.set(widgetId, merged)
  return merged
}

/** Forget a widget's accumulated venues — a reset starts the conversation over, so the
 *  context it had widened into should go with it. */
export function clearContextVenues(widgetId: string): void {
  _contextVenues.delete(widgetId)
}

/**
 * Name what the user pinned, for the turn's "attached connections" line.
 *
 * Two kinds share one list: catalog VENUES (named by the catalog) and single entries
 * of the keyless Public APIs directory, pinned as `public_apis:<slug>`, or a bare URL
 * the user added for this widget, pinned as `url:<https url>` (see ~/connections/urlPin).
 * The directory is a lazily imported 150KB JSON, so it is only read when such an id is
 * actually present — a conversation pinned to venues alone never pays for it. An entry
 * that has since left the directory degrades to its slug rather than dropping the pin.
 */
export async function resolvePinned(ids: string[]): Promise<{ id: string; name: string }[]> {
  const apiPins = ids.filter(isPublicApiPin)
  let apis: PublicApi[] = []
  if (apiPins.length) {
    try {
      apis = (await loadPublicApiDirectory()).apis
    } catch {
      /* named by slug below */
    }
  }
  return ids.map((id) => {
    // A pinned URL carries its own record — nothing to look up, and the note names the
    // one call that works inside the sandbox.
    if (isUrlPin(id)) return { id, name: urlPinNote(urlPinUrl(id)) }
    if (!isPublicApiPin(id)) return { id, name: getVenue(id)?.name ?? id }
    const api = findPublicApiByPin(apis, id)
    // Gone from the directory: name it by the slug half of `<slug>@<docs-host>` rather
    // than dropping a pin the user can still see in the composer.
    return { id, name: api ? publicApiPinNote(api) : id.slice(id.indexOf(':') + 1).split('@')[0]! }
  })
}

/**
 * Get one widget's writes onto the server before its build is acked (see useWidgetChat's
 * ackTurn), retrying a few times.
 *
 * The ack used to wait for a flush of the WHOLE outbox, which only says "true" when nothing
 * at all is left queued afterwards. Right after a build — a new widget above all — other
 * writes keep arriving while that flush runs (its thumbnail, the layout, the chat), so it
 * said "false", the ack was skipped, and the server re-ran the finished turn when its lease
 * expired: the user paid for the build twice. Only this widget's docs decide, and a flush
 * that raced a late write gets another go.
 */
export async function flushForAck(flush: () => Promise<boolean>, tries = 3, waitMs = 1_500): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    try {
      if (await flush()) return true
    } catch {
      // A throw is a failed attempt like any other.
    }
    if (i < tries - 1) await new Promise((resolve) => setTimeout(resolve, waitMs))
  }
  return false
}
