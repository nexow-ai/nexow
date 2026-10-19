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

export type UsageKind = 'widget' | 'link' | 'title' | 'bot' | 'agent' | 'copilot' | 'phone'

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
  /** A flat (non-token) charge's credit amount — phone minutes, number rent. Token
   *  events leave it unset and derive credits from `usage`. */
  credits?: number
  usage: TokenUsage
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
