// A BYOK build's SAVED WORK, on this device — what lets Retry continue it.
//
// A platform build is saved server-side, on its job row (see server/utils/widgetBuildJobs:
// every round checkpointed, a failure saved with everything it had). A turn on the user's
// OWN key runs its tool loop in this tab and the key never leaves it, so the server has
// nothing — and a failed BYOK turn used to leave nothing to continue from: Retry sent the
// request again and every round, file and token of the first attempt was spent for nothing.
//
// So the in-browser loop checkpoints here after every completed round: the exact request it
// was sent (the history the loop's tail continues), the loop state, the files as they stand,
// the timeline and the reasoning. A turn that finishes clears its entry; a turn that fails or
// is stopped keeps it, and Retry resumes the loop from it.
//
// Its own database (the posterCache precedent): a working copy, never the record — the chat
// keeps the failed turn's timeline on its own. One entry per widget (the newest turn's), so
// it cannot grow without bound, and every operation is best-effort: no IndexedDB, a quota
// error, a blocked upgrade all degrade to "Retry sends the request again", never to an error.
// Dropped with the rest of the device's data by "sign out & remove from this device".

import { openDB, type IDBPDatabase } from 'idb'
import type { LoopCheckpoint } from '~/codegen/widgetToolLoop'
import type { WidgetTurnEvent } from '~/codegen/turnEvents'
import type { WidgetFile } from '~/widgets/files'

export const BUILD_RESUME_DB_NAME = 'nexow-build-resume'
const DB_VERSION = 1
const STORE = 'turns'

export interface LocalBuildResume {
  widgetId: string
  turnId: string
  /** The request the turn was sent as — the history the loop's tail continues. */
  apiMessages: unknown[]
  /** The loop as of its last completed round. */
  loop: LoopCheckpoint
  /** The repo draft as it stands (files written mid-step included), or null if untouched. */
  files: WidgetFile[] | null
  /** The turn's timeline so far. */
  events: WidgetTurnEvent[]
  thinking: string
  /** Why the attempt ended, when it failed or was stopped (told to the model on Retry). */
  failure?: string
  at: number
}

let dbPromise: Promise<IDBPDatabase> | null = null
/** Turn ids with saved work, for the synchronous "can Retry continue this?" check. */
const known = new Set<string>()

function db(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(BUILD_RESUME_DB_NAME, DB_VERSION, {
      upgrade(database) {
        // Keyed by widget: one entry each, the newest turn's.
        if (!database.objectStoreNames.contains(STORE)) database.createObjectStore(STORE)
      }
    }).catch((err) => {
      dbPromise = null
      throw err
    })
  }
  return dbPromise
}

/** Plain data only: the timeline is a reactive array, and IndexedDB clones structurally. */
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** Writes land in the order they were asked for: an older round's save can never overwrite a
 *  newer one that was issued after it. */
let chain: Promise<void> = Promise.resolve()

/** Save (replace) the widget's saved work. Never throws. */
export function saveLocalBuildResume(entry: LocalBuildResume): Promise<void> {
  if (typeof indexedDB === 'undefined') return Promise.resolve()
  // Cloned NOW, while the timeline is the one this round ended with.
  let row: LocalBuildResume
  try {
    row = plain(entry)
  } catch {
    return Promise.resolve()
  }
  // Known at once: the failure card that asks is painted right after the failing round, while
  // this write may still be landing. A write that then fails only means Retry finds nothing
  // and sends the request again.
  known.add(row.turnId)
  chain = chain.then(() => writeResume(row))
  return chain
}

async function writeResume(entry: LocalBuildResume): Promise<void> {
  try {
    const database = await db()
    const prev = (await database.get(STORE, entry.widgetId)) as LocalBuildResume | undefined
    await database.put(STORE, entry, entry.widgetId)
    if (prev && prev.turnId !== entry.turnId) known.delete(prev.turnId)
  } catch (err) {
    known.delete(entry.turnId)
    console.warn('[nexow] could not save the build’s progress on this device', err)
  }
}

/** The saved work of `turnId`, or null. Never throws. */
export async function loadLocalBuildResume(widgetId: string, turnId: string): Promise<LocalBuildResume | null> {
  if (typeof indexedDB === 'undefined') return null
  try {
    // A Retry right after the failure reads the save that failure just issued.
    await chain
    const row = (await (await db()).get(STORE, widgetId)) as LocalBuildResume | undefined
    return row && row.turnId === turnId && row.loop ? row : null
  } catch {
    return null
  }
}

/** Forget the widget's saved work (its turn finished, or the widget went away). Queued
 *  behind any save still landing, so a late round's save cannot bring it back. */
export function clearLocalBuildResume(widgetId: string, turnId?: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return Promise.resolve()
  chain = chain.then(() => dropResume(widgetId, turnId))
  return chain
}

async function dropResume(widgetId: string, turnId?: string): Promise<void> {
  try {
    const database = await db()
    const row = (await database.get(STORE, widgetId)) as LocalBuildResume | undefined
    if (!row || (turnId && row.turnId !== turnId)) return
    await database.delete(STORE, widgetId)
    known.delete(row.turnId)
  } catch {
    /* best-effort */
  }
}

/** Is there saved work for this turn (as far as this session has seen)? Synchronous. */
export function hasLocalBuildResume(turnId: string | undefined): boolean {
  return !!turnId && known.has(turnId)
}
