// The wire contract between the server that SENDS a push and the service worker
// that shows it. Shared by both (server/utils/pushSender.ts imports this), which
// is the point: a notification whose fields drift is one the SW silently drops.
//
// The service worker itself (public/sw-push.js) is plain JavaScript — it can't
// import this module — so it re-states the field names and nothing else. Keep the
// two in step; the shape below is deliberately small enough that that's easy.

/** What a notification is about. Subscriptions opt in per topic, per device. */
export type PushTopic = 'alerts' | 'messages' | 'community' | 'system'

export const PUSH_TOPICS: readonly PushTopic[] = ['alerts', 'messages', 'community', 'system'] as const

/** Topics a new subscription gets by default: the ones the user is waiting on.
 *  'community' (likes, follows) is opt-in — it's the one that becomes noise. */
export const DEFAULT_PUSH_TOPICS: readonly PushTopic[] = ['alerts', 'messages', 'system'] as const

export function isPushTopic(value: unknown): value is PushTopic {
  return typeof value === 'string' && (PUSH_TOPICS as readonly string[]).includes(value)
}

export interface PushPayload {
  title: string
  body?: string
  topic: PushTopic
  /**
   * Collapse key. Two notifications with the same tag replace each other rather
   * than stacking — so a bot that fires every minute leaves ONE entry on the
   * lock screen, not sixty.
   */
  tag?: string
  /** Where clicking it should land, as an in-app path ('/?account=notices'). */
  url?: string
  /** unix ms, for ordering when several arrive while the device was off. */
  at?: number
  /** Small structured extras the app reads after the click. Scalars only. */
  data?: Record<string, string | number | boolean>
}

/** Control characters, newlines included. Android renders a raw newline as a
 *  break mid-banner and iOS shows it literally, so they are flattened out. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F]+/g

/**
 * A notification is rendered on a LOCK SCREEN — visible without unlocking the
 * device, and on iOS readable by anyone holding the phone. Payloads are
 * end-to-end encrypted to the browser, so this is not about hiding things from
 * the push service; it's about the shoulder next to the user.
 *
 * So: clamp hard, strip control characters, and never let a bot's arbitrary
 * payload text decide how much appears there.
 */
export function clampPushText(input: unknown, max: number): string {
  if (typeof input !== 'string') return ''
  const flat = input.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** Title and body caps chosen to survive Android's two-line collapsed view and
 *  iOS's banner without the OS doing the truncating for us. */
export const PUSH_TITLE_MAX = 80
export const PUSH_BODY_MAX = 240

/** Normalize anything heading out to a push service into a safe payload.
 *  Returns null when there is no title left — a titleless notification renders
 *  as the bare app name, which tells the user nothing. */
export function buildPushPayload(input: {
  title: unknown
  body?: unknown
  topic: PushTopic
  tag?: string
  url?: string
  at?: number
  data?: Record<string, string | number | boolean>
}): PushPayload | null {
  const title = clampPushText(input.title, PUSH_TITLE_MAX)
  if (!title) return null
  const body = clampPushText(input.body, PUSH_BODY_MAX)
  return {
    title,
    ...(body ? { body } : {}),
    topic: input.topic,
    ...(input.tag ? { tag: input.tag } : {}),
    ...(input.url ? { url: input.url } : {}),
    at: input.at ?? Date.now(),
    ...(input.data ? { data: input.data } : {})
  }
}
