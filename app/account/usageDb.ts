// Persistence for AI token-usage events — the Account → Usage history. One event
// per completed generation (widget code, link code, auto-title), read newest-first.
//
// Reuses the shared nexow-widgets connection: the store + its time index are
// created by the v7 upgrade in ~/widgets/db (the single schema owner), mirroring
// how linkDb.ts co-locates the links store. Events deliberately survive widget
// deletion — accounting history outlives the thing that was generated.

import { getDb, newId } from '~/widgets/db'
import { isCloudMode } from '~/sync/mode'
import * as cloud from '~/sync/cloudDb'
import type { TokenUsage } from '~/codegen/usage'
import { creditsFor } from '~/codegen/credits'

/** `bot` / `agent` are the rows the pre-conversion automations wrote; a deployed
 *  widget backend's AI calls are `widget-app`. `vm` is a PC widget's metered machine
 *  time, `phone` is device minutes or number rent and `media` a generated image or
 *  video — none has tokens, so the cost is carried by `credits` below. */
export type UsageKind = 'widget' | 'link' | 'title' | 'bot' | 'agent' | 'widget-app' | 'copilot' | 'vm' | 'phone' | 'media'

export interface UsageEvent {
  id: string
  time: number
  kind: UsageKind
  /** Which transport spent the tokens: the user's own key or the platform proxy. */
  mode: 'private' | 'platform'
  model: string
  /** The prompt that was billed (display snippet, capped at write time). */
  label: string
  /** Set for kind 'widget': ties the event to the version it produced. */
  widgetId?: string
  versionId?: string
  /** Set for kind 'link'. */
  linkId?: string
  /** Set for kind 'phone'. */
  phoneId?: string
  usage: TokenUsage
  /** A flat (non-token) charge — VM minutes, phone minutes, number rent. When present
   *  it is the source of truth; token kinds leave it unset and derive the cost from `usage`. */
  credits?: number
}

/** What one usage event cost in credits. Non-token kinds (a VM's metered time, phone
 *  minutes, number rent) carry the charge directly on `credits`; token kinds derive it
 *  from the recorded usage with the same peg the server charged with. The single source
 *  of truth for both the Usage tab's rows/totals and its charts. */
export function eventCredits(e: UsageEvent): number {
  return e.credits ?? (e.mode === 'private' ? 0 : creditsFor(e.usage, e.model))
}

const USAGE_STORE = 'usage'
// Events are ~200 bytes each; the cap bounds years of heavy use to well under a
// megabyte while keeping enough history for the Usage tab to be meaningful.
const MAX_USAGE_EVENTS = 2000
// Labels are display snippets, not archives of the (possibly huge) prompt.
const MAX_LABEL_CHARS = 200

/** Append one usage event, pruning the oldest past the cap. */
export async function addUsageEvent(input: Omit<UsageEvent, 'id' | 'time'>): Promise<UsageEvent> {
  if (isCloudMode()) return cloud.addUsageEvent(input)
  const event: UsageEvent = {
    ...input,
    id: newId(),
    time: Date.now(),
    label: input.label.length > MAX_LABEL_CHARS ? `${input.label.slice(0, MAX_LABEL_CHARS)}…` : input.label
  }
  const database = await getDb()
  const tx = database.transaction(USAGE_STORE, 'readwrite')
  await tx.store.put(event)
  const count = await tx.store.count()
  if (count > MAX_USAGE_EVENTS) {
    // Walk the time index ascending (oldest first) and delete the overflow.
    let excess = count - MAX_USAGE_EVENTS
    let cursor = await tx.store.index('time').openCursor()
    while (cursor && excess > 0) {
      await cursor.delete()
      excess--
      cursor = await cursor.continue()
    }
  }
  await tx.done
  return event
}

/** Every usage event, newest first (optionally capped to the most recent N). */
export async function getUsageEvents(limit?: number): Promise<UsageEvent[]> {
  if (isCloudMode()) return cloud.getUsageEvents(limit)
  const database = await getDb()
  const events: UsageEvent[] = await database.getAllFromIndex(USAGE_STORE, 'time')
  events.reverse()
  return limit && events.length > limit ? events.slice(0, limit) : events
}

/** Forget the whole usage history (the Usage tab's clear button). */
export async function clearUsageEvents(): Promise<void> {
  if (isCloudMode()) return cloud.clearUsageEvents()
  await (await getDb()).clear(USAGE_STORE)
}
