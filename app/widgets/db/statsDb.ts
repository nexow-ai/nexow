// Persistence for widget runtime metrics — the Stats tab's per-minute rollups.
//
// Reuses the shared nexow-widgets connection: the store + its widgetId/ts indexes
// are created by the v13 upgrade in ./index (the single schema owner), mirroring
// how attachmentDb.ts co-locates its store.
//
// DEVICE-LOCAL IN BOTH MODES. Like logs, metrics are per-device observability,
// not account content — this machine's CPU numbers mean nothing on another
// device, and replicating a row a minute per running widget is exactly the
// telemetry-hammering-the-network failure the sync layer's flush tiers exist to
// avoid. So nothing here dispatches on isCloudMode(): IndexedDB always, which
// gives durability without replication churn.
//
// Retention is TIME-based first (a 7-day window — the Stats tab's history is
// "last week", so age is the contract) with a global row cap as the backstop, so
// a pathological sampling rate can't blow the storage quota inside the window.

import type { IDBPObjectStore } from 'idb'
import { getDb } from '~/widgets/db'
import type { WidgetStatsRollup } from '~/widgets/stats/types'

const STATS_STORE = 'stats'
export const STATS_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
// ~10k minute-rows per continuously-running widget per week (~1MB); the global
// cap bounds a dashboard full of always-on widgets to a few MB of telemetry.
export const MAX_STATS_ROWS = 50_000
// Sweeping on every flush would walk the ts index once a minute for no reason —
// rows only age out of a 7-day window so slowly. Every Nth flush is plenty, and
// hydrate() sweeps too, so an idle install still converges.
const SWEEP_EVERY_FLUSHES = 32

let flushesSinceSweep = 0

/** Upsert one minute's rollups (idempotent: re-flushing a minute overwrites its
 *  row, never duplicates it), sweeping retention every Nth call. */
export async function appendStatsRollups(rows: WidgetStatsRollup[]): Promise<void> {
  if (rows.length === 0) return
  const database = await getDb()
  const tx = database.transaction(STATS_STORE, 'readwrite')
  for (const row of rows) await tx.store.put(row)
  if (++flushesSinceSweep >= SWEEP_EVERY_FLUSHES) {
    flushesSinceSweep = 0
    await sweepIn(tx.store)
  }
  await tx.done
}

/** A widget's rollups since `sinceTs`, oldest first. */
export async function getStatsRollups(widgetId: string, sinceTs: number): Promise<WidgetStatsRollup[]> {
  const database = await getDb()
  const rows: WidgetStatsRollup[] = await database.getAllFromIndex(STATS_STORE, 'widgetId', widgetId)
  return rows.filter((r) => r.ts >= sinceTs).sort((a, b) => a.ts - b.ts)
}

/** Age out rows past the retention window, then enforce the global row cap.
 *  Runs on tab open (hydrate) and every Nth flush. */
export async function sweepStatsRetention(): Promise<void> {
  const database = await getDb()
  const tx = database.transaction(STATS_STORE, 'readwrite')
  await sweepIn(tx.store)
  await tx.done
}

/** Forget one widget's history (the Stats tab's clear button). */
export async function clearStatsFor(widgetId: string): Promise<void> {
  const database = await getDb()
  const tx = database.transaction(STATS_STORE, 'readwrite')
  for (const id of await tx.store.index('widgetId').getAllKeys(widgetId)) {
    await tx.store.delete(id)
  }
  await tx.done
}

type StatsTxStore = IDBPObjectStore<unknown, [typeof STATS_STORE], typeof STATS_STORE, 'readwrite'>

async function sweepIn(store: StatsTxStore): Promise<void> {
  // Age first: everything older than the window goes, via the ts index so the
  // walk touches only expired rows.
  const cutoff = Date.now() - STATS_RETENTION_MS
  let cursor = await store.index('ts').openCursor(IDBKeyRange.upperBound(cutoff, true))
  while (cursor) {
    await cursor.delete()
    cursor = await cursor.continue()
  }
  // Then the cap: walk oldest-first and delete the overflow (usageDb's idiom).
  const count = await store.count()
  if (count > MAX_STATS_ROWS) {
    let excess = count - MAX_STATS_ROWS
    let capCursor = await store.index('ts').openCursor()
    while (capCursor && excess > 0) {
      await capCursor.delete()
      excess--
      capCursor = await capCursor.continue()
    }
  }
}
