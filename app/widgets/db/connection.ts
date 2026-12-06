// The IndexedDB connection: the schema, its upgrades, and the store names every
// other part of the widget store opens transactions on.

import { openDB, type IDBPDatabase } from 'idb'
import * as collab from '~/sync/collabDb'
import { unregisterCollabWidget, widgetCollabId } from '~/sync/collabRouting'
import { flushCollabOutbox } from '~/sync/collabOutbox'
import { newId } from './prune'

const DB_NAME = 'nexow-widgets'
// Schema timeline (all upgrades are additive so far; the upgrade() below branches
// on oldVersion so the next structural change has a defined home — mirrors the
// versioned migration connectionDb.ts already uses):
//   v1-v5  created the widgets / logs / library / links / state / groups stores.
//   v6     added sourceWidgetId + targetWidgetId indexes to the links store so
//          cascade-delete and per-widget link lookups stop scanning the whole
//          store (SCALABILITY_FINDINGS #26, #51).
//   v7     added the usage store (+ time index): per-generation token-usage
//          events for the Account → Usage history (see app/account/usageDb.ts).
//   v8     added the thumbnails store: rendered widget previews captured after
//          each codegen, keyed by widget id or library-entry id.
//   v9     added the screenLibrary + workspaceLibrary stores: saved SCREENS (a whole
//          dashboard configuration) and WORKSPACES (several screens), the units the
//          marketplace publishes alongside single widgets.
//   v10    added the widgetData store (+ widgetId index): durable ctx.store items.
//   v11    added the notices store (+ at index): the account's platform-notice
//          history — badges, promos, tips, alerts, errors (see app/account/noticeDb.ts).
//   v12    added the attachments store (+ widgetId index): lightweight, non-versioned
//          declarations that a widget is wired to a data Connection, Bot, or Agent (see
//          app/widgets/db/attachmentDb.ts). Distinct from links: no glue code, no history.
//   v13    added the stats store (+ widgetId and ts indexes): per-minute widget runtime
//          metrics (CPU/memory/network) for the Stats tab — device-local, 7-day
//          retention, deliberately NEVER cloud-replicated and NOT part of the backup
//          dump (telemetry, not content) — see app/widgets/db/statsDb.ts.
const DB_VERSION = 13
export const STORE = 'widgets'
// Logs live in their own store keyed by version id, so appending log lines never
// rewrites the (much heavier) code/version record, and each version keeps its
// own log history.
export const LOG_STORE = 'logs'
// Saved/reusable widgets, keyed by their own entry id (see LibraryEntry).
export const LIBRARY_STORE = 'library'
// Inter-widget Links, keyed by their own id (see linkDb.ts). Co-located in this
// DB so cascade-deleting a widget's links happens against the same connection.
export const LINK_STORE = 'links'
// Per-widget-instance runtime state (a small JSON-safe object the widget code
// persists via ctx.setState), keyed by widget id so it survives reloads. Kept
// out of the version record so frequent state writes never rewrite the code.
export const STATE_STORE = 'state'
// Durable per-widget key/value items (ctx.store): one row per (widget, key) so
// authored content (todos, notes) never rides the churny state blob. Cloud mode
// mirrors this as one 'widget-data' doc per key.
export const WIDGET_DATA_STORE = 'widgetData'
// Saved/reusable Groups, keyed by their own entry id (see useGroupLibrary).
export const GROUP_LIBRARY_STORE = 'groups'
// Token-usage events (one per completed AI generation), keyed by their own id
// (see app/account/usageDb.ts). Co-located here so the account's usage history
// travels with the rest of the local state in backup export/import.
export const USAGE_STORE = 'usage'
// Rendered widget previews (see WidgetThumbnail), keyed by widget id or library
// entry id. Kept in its own store so writing a fresh preview never rewrites the
// (much heavier) code/version record.
export const THUMBNAIL_STORE = 'thumbnails'
// Saved SCREENS — a complete dashboard configuration (widgets + their code, groups,
// links and layout), keyed by entry id. The screen equivalent of LIBRARY_STORE.
export const SCREEN_LIBRARY_STORE = 'screenLibrary'
// Saved WORKSPACES — several saved screens under one name, keyed by entry id.
export const WORKSPACE_LIBRARY_STORE = 'workspaceLibrary'
// Platform notices (one per thing the platform told the account: badge unlocks,
// promos, tips, alerts, errors), keyed by their own id — see app/account/noticeDb.ts.
// Co-located with usage for the same reason: the account's own history travels with
// the rest of the local state through backup export/import.
export const NOTICE_STORE = 'notices'
// Widget Attachments — declared (Connection|Bot|Agent) wiring with no glue code of its
// own, keyed by their own id and indexed by widgetId (see attachmentDb.ts). Co-located
// so cascade-deleting a widget's attachments happens against the same connection, same
// as links.
export const ATTACHMENT_STORE = 'attachments'
// Per-minute widget runtime metrics (CPU/memory/network rollups for the Stats tab),
// keyed `${widgetId}:${minuteTs}` and indexed by widgetId (hydrate + cascade delete)
// and ts (the 7-day retention sweep) — see statsDb.ts. DEVICE-LOCAL IN BOTH MODES,
// like logs: observability, not account content.
export const STATS_STORE = 'stats'
// The retention caps (MAX_VERSIONS / chat / logs) and the pruneVersions helper live
// in ./prune — pure code shared with the cloud driver — and are re-exported above.
// The chat plain-data sanitizers live in ./plainChat for the same reason, and are now
// applied by BOTH drivers (they used to guard local writes only).

let dbPromise: Promise<IDBPDatabase> | null = null

/** Shared client-only connection. linkDb.ts reuses this so there's a single
 *  schema owner (the upgrade below) and one open handle. */
export function getDb(): Promise<IDBPDatabase> {
  if (!import.meta.client) {
    return Promise.reject(new Error('widgetDb is client-only'))
  }
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(database, _oldVersion, _newVersion, tx) {
        // Stores are created additively (create-if-missing), so a fresh install
        // and any older install converge to the same set. `oldVersion` is bound
        // and branched on below for non-additive steps (the link indexes), giving
        // the next structural migration a defined home.
        if (!database.objectStoreNames.contains(STORE)) {
          database.createObjectStore(STORE, { keyPath: 'widgetId' })
        }
        if (!database.objectStoreNames.contains(LOG_STORE)) {
          database.createObjectStore(LOG_STORE, { keyPath: 'versionId' })
        }
        if (!database.objectStoreNames.contains(LIBRARY_STORE)) {
          database.createObjectStore(LIBRARY_STORE, { keyPath: 'id' })
        }
        const linkStore = database.objectStoreNames.contains(LINK_STORE)
          ? tx.objectStore(LINK_STORE)
          : database.createObjectStore(LINK_STORE, { keyPath: 'id' })
        if (!database.objectStoreNames.contains(STATE_STORE)) {
          database.createObjectStore(STATE_STORE, { keyPath: 'widgetId' })
        }
        if (!database.objectStoreNames.contains(GROUP_LIBRARY_STORE)) {
          database.createObjectStore(GROUP_LIBRARY_STORE, { keyPath: 'id' })
        }
        // v6: index links by each endpoint. IndexedDB backfills these over the
        // existing records during this upgrade transaction, so cascade-delete and
        // getLinksForWidget switch from full-store scans to index lookups.
        if (!linkStore.indexNames.contains('sourceWidgetId')) {
          linkStore.createIndex('sourceWidgetId', 'sourceWidgetId')
        }
        if (!linkStore.indexNames.contains('targetWidgetId')) {
          linkStore.createIndex('targetWidgetId', 'targetWidgetId')
        }
        // v7: usage events, indexed by time so history reads newest-first and
        // pruning walks oldest-first without scanning the whole store.
        const usageStore = database.objectStoreNames.contains(USAGE_STORE)
          ? tx.objectStore(USAGE_STORE)
          : database.createObjectStore(USAGE_STORE, { keyPath: 'id' })
        if (!usageStore.indexNames.contains('time')) {
          usageStore.createIndex('time', 'time')
        }
        // v8: rendered widget previews, keyed by widget/library-entry id.
        if (!database.objectStoreNames.contains(THUMBNAIL_STORE)) {
          database.createObjectStore(THUMBNAIL_STORE, { keyPath: 'id' })
        }
        // v9: saved screens + workspaces (the marketplace's larger units).
        if (!database.objectStoreNames.contains(SCREEN_LIBRARY_STORE)) {
          database.createObjectStore(SCREEN_LIBRARY_STORE, { keyPath: 'id' })
        }
        if (!database.objectStoreNames.contains(WORKSPACE_LIBRARY_STORE)) {
          database.createObjectStore(WORKSPACE_LIBRARY_STORE, { keyPath: 'id' })
        }
        // v10: durable per-widget key/value items (ctx.store).
        const widgetDataStore = database.objectStoreNames.contains(WIDGET_DATA_STORE)
          ? tx.objectStore(WIDGET_DATA_STORE)
          : database.createObjectStore(WIDGET_DATA_STORE, { keyPath: 'id' })
        if (!widgetDataStore.indexNames.contains('widgetId')) {
          widgetDataStore.createIndex('widgetId', 'widgetId')
        }
        // v11: platform notices, indexed by time — same access shape as usage
        // (read newest-first, prune oldest-first without scanning the store).
        const noticeStore = database.objectStoreNames.contains(NOTICE_STORE)
          ? tx.objectStore(NOTICE_STORE)
          : database.createObjectStore(NOTICE_STORE, { keyPath: 'id' })
        if (!noticeStore.indexNames.contains('at')) {
          noticeStore.createIndex('at', 'at')
        }
        // v12: widget attachments, indexed by widgetId — same access shape as the
        // link endpoint indexes (per-widget lookup + cascade delete without a scan).
        const attachmentStore = database.objectStoreNames.contains(ATTACHMENT_STORE)
          ? tx.objectStore(ATTACHMENT_STORE)
          : database.createObjectStore(ATTACHMENT_STORE, { keyPath: 'id' })
        if (!attachmentStore.indexNames.contains('widgetId')) {
          attachmentStore.createIndex('widgetId', 'widgetId')
        }
        // v13: per-minute runtime metrics. widgetId for per-widget reads + cascade
        // delete, ts for the age-based retention sweep (the first time-windowed
        // prune in this DB — count caps alone can't express "last 7 days").
        const statsStore = database.objectStoreNames.contains(STATS_STORE)
          ? tx.objectStore(STATS_STORE)
          : database.createObjectStore(STATS_STORE, { keyPath: 'id' })
        if (!statsStore.indexNames.contains('widgetId')) {
          statsStore.createIndex('widgetId', 'widgetId')
        }
        if (!statsStore.indexNames.contains('ts')) {
          statsStore.createIndex('ts', 'ts')
        }
      },
      // A future DB_VERSION bump can't proceed while an older tab holds the DB
      // open; without these handlers the new tab's open() hangs forever.
      blocked() {
        console.warn('[nexow] widgetDb upgrade is blocked by another open Nexow tab — close it to continue.')
      },
      blocking() {
        // We're the old connection blocking a newer tab's upgrade. Close so it can
        // proceed; the next getDb() call here reopens at the new version.
        void dbPromise?.then((d) => d.close()).catch(() => {})
        dbPromise = null
      },
      terminated() {
        // Browser killed the connection (e.g. low resources) — drop the handle so
        // the next call reopens instead of reusing a dead one.
        dbPromise = null
      }
    }).catch((err) => {
      // A failed open/upgrade must not poison the cached promise for the tab's
      // lifetime — null it so a reload / next call can retry.
      dbPromise = null
      throw err
    })
  }
  return dbPromise
}

// Local alias keeps the rest of this file unchanged.
export const db = getDb

export const uid = newId

/**
 * THE COLLAB SEAM.
 *
 * Checked before `isCloudMode()` on every widget-id-keyed function: a widget that
 * lives on a live SHARED screen has its records in that session's projection, not
 * in this account's store. Everything account-scoped — `getAllWidgetIds`,
 * `getLibrary`, `exportWidgetDb`, every save-to-library — deliberately does NOT
 * consult this. That is what makes `recoverOrphanWidgets` structurally safe for a
 * guest: projection docs never enter the account cache, so the sweep cannot see
 * them to delete them, and a backup of your account never contains someone else's
 * screen.
 */
export const _collab = widgetCollabId

/**
 * Delete a widget from a shared screen.
 *
 * The routing entry must survive until the tombstones have FLUSHED. Unregistering
 * first would send them to this account's own store, where they would either do
 * nothing or delete an unrelated record.
 */
export async function _deleteCollabWidget(sessionId: string, widgetId: string): Promise<void> {
  await collab.deleteWidgetRecord(sessionId, widgetId)
  await flushCollabOutbox(sessionId)
  unregisterCollabWidget(widgetId)
}
