// Persistence for PLATFORM NOTICES — everything the platform ever told this account:
// toasts, badge and medal unlocks, promos, tips, alerts and errors. One row per notice,
// read newest-first, and (unlike the device-local log it replaces) replicated with the
// account so the history is the same on every device.
//
// WHY IT IS DURABLE AND NOT CHROME. A toast is ephemeral, but the FACT that the platform
// said something is account history: it is what "you unlocked Architect on the 12th" is
// made of, and Account → Notices charts it over time. Keeping it in localStorage meant a
// new device started with an empty past and a browser wipe erased every achievement the
// user had ever been told about.
//
// Reuses the shared nexow-widgets connection: the store + its `at` index are created by
// the v11 upgrade in ~/widgets/db (the single schema owner), mirroring usageDb.ts. In
// cloud mode every notice is one `notice` doc; in privacy mode it stays in IndexedDB.
// The row shape and its caps live in ./noticeEvent — pure code shared with the cloud
// driver — and are re-exported here so callers have one import path.

import { getDb, newId } from '~/widgets/db'
import { isCloudMode } from '~/sync/mode'
import * as cloud from '~/sync/cloudDb'
import { buildNoticeEvent, MAX_NOTICE_EVENTS, type NoticeEvent, type NoticeInput } from '~/account/noticeEvent'

export {
  isNoticeEvent,
  MAX_NOTICE_EVENTS,
  NOTICE_KINDS,
  type NoticeEvent,
  type NoticeInput,
  type NoticeKind
} from '~/account/noticeEvent'

const NOTICE_STORE = 'notices'

/** Append one notice, pruning the oldest past the cap. */
export async function addNoticeEvent(input: NoticeInput): Promise<NoticeEvent> {
  if (isCloudMode()) return cloud.addNoticeEvent(input)
  const event = buildNoticeEvent(input, newId(), Date.now())
  const database = await getDb()
  const tx = database.transaction(NOTICE_STORE, 'readwrite')
  await tx.store.put(event)
  const count = await tx.store.count()
  if (count > MAX_NOTICE_EVENTS) {
    // Walk the time index ascending (oldest first) and delete the overflow.
    let excess = count - MAX_NOTICE_EVENTS
    let cursor = await tx.store.index('at').openCursor()
    while (cursor && excess > 0) {
      await cursor.delete()
      excess--
      cursor = await cursor.continue()
    }
  }
  await tx.done
  return event
}

/** Import rows the account already had elsewhere (the legacy localStorage log), keeping
 *  their ids and timestamps so a migration can neither duplicate nor re-date history. */
export async function putNoticeEvents(events: NoticeEvent[]): Promise<void> {
  if (!events.length) return
  if (isCloudMode()) return cloud.putNoticeEvents(events)
  const database = await getDb()
  const tx = database.transaction(NOTICE_STORE, 'readwrite')
  await Promise.all(events.map((e) => tx.store.put(e)))
  await tx.done
}

/** Every notice, newest first (optionally capped to the most recent N).
 *  Always hard-capped at MAX_NOTICE_EVENTS so privacy and cloud reads match —
 *  a caller asking for more than the store keeps still only gets the store's
 *  ceiling (same formula as ~/sync/cloudDb.getNoticeEvents). */
export async function getNoticeEvents(limit?: number): Promise<NoticeEvent[]> {
  if (isCloudMode()) return cloud.getNoticeEvents(limit)
  const database = await getDb()
  const events: NoticeEvent[] = await database.getAllFromIndex(NOTICE_STORE, 'at')
  events.reverse()
  const cap = Math.min(limit ?? MAX_NOTICE_EVENTS, MAX_NOTICE_EVENTS)
  return events.length > cap ? events.slice(0, cap) : events
}

/** Forget the whole notice history (the Notices tab's clear button). */
export async function clearNoticeEvents(): Promise<void> {
  if (isCloudMode()) return cloud.clearNoticeEvents()
  await (await getDb()).clear(NOTICE_STORE)
}
