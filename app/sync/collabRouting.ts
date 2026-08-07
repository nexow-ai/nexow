// Which store owns a widget's records: the account's, or a live session's.
//
// THE SEAM. `app/widgets/db` dispatches `isCloudMode() ? cloud : idb` on the first
// line of every function; this map is consulted before that, and a hit routes the
// call to the projection instead.
//
// An explicit id → session map rather than an ambient "current store" set by the
// canvas, because widget writes originate from places with no call-stack
// relationship to the canvas at all: the codegen build sweep, the sandbox's
// postMessage bridge, onWake handlers, the outbox journal replay. A map is the
// only thing all of them can consult.
//
// TWO ORDERING RULES, and both have teeth:
//
//   1. THE LAYOUT MUTATION REGISTERS THE ROUTE; THE DOC WRITE FOLLOWS IT.
//      A widget added to a shared screen must be registered BEFORE
//      createWidgetRecord, or its first read falls through to the account store,
//      returns undefined, and every caller reads undefined as "deleted".
//   2. UNREGISTER AFTER THE TOMBSTONES FLUSH, NEVER BEFORE.
//      Unregistering first sends the deletes to the ACCOUNT's store, where they
//      either do nothing or delete an unrelated record.

import type { CollabRole } from '~/sync/collabTypes'

interface Route {
  sessionId: string
  role: CollabRole
  writable: boolean
}

/** widgetId → the session projecting it. */
const _byWidget = new Map<string, Route>()
/** sessionId → its widget ids, so ending a session is one pass. */
const _bySession = new Map<string, Set<string>>()
/** sessionId → the current role/writability, applied to every route it owns. */
const _sessionRoles = new Map<string, { role: CollabRole; writable: boolean }>()

/** The session projecting this widget's records, or null for the account's own
 *  store. Called on the hot path of every widget read and write. */
export function widgetCollabId(widgetId: string): string | null {
  return _byWidget.get(widgetId)?.sessionId ?? null
}

/** What this account may do with a routed widget. `'viewer'` writes no-op. */
export function widgetCollabRole(widgetId: string): CollabRole | null {
  return _byWidget.get(widgetId)?.role ?? null
}

/** True when a routed write should actually be performed. */
export function widgetCollabWritable(widgetId: string): boolean {
  return _byWidget.get(widgetId)?.writable === true
}

export function setCollabRole(sessionId: string, role: CollabRole, writable: boolean): void {
  _sessionRoles.set(sessionId, { role, writable })
  for (const widgetId of _bySession.get(sessionId) ?? []) {
    const route = _byWidget.get(widgetId)
    if (route) {
      route.role = role
      route.writable = writable
    }
  }
}

export function registerCollabWidget(sessionId: string, widgetId: string): void {
  if (!widgetId) return
  const standing = _sessionRoles.get(sessionId) ?? { role: 'editor' as CollabRole, writable: true }
  _byWidget.set(widgetId, { sessionId, ...standing })
  let owned = _bySession.get(sessionId)
  if (!owned) {
    owned = new Set()
    _bySession.set(sessionId, owned)
  }
  owned.add(widgetId)
}

export function registerCollabWidgets(sessionId: string, widgetIds: Iterable<string>): void {
  for (const id of widgetIds) registerCollabWidget(sessionId, id)
}

/** Stop routing one widget. Call only AFTER its tombstones have flushed. */
export function unregisterCollabWidget(widgetId: string): void {
  const route = _byWidget.get(widgetId)
  if (!route) return
  _byWidget.delete(widgetId)
  _bySession.get(route.sessionId)?.delete(widgetId)
}

/** Every widget id any live session is projecting.
 *
 *  Read by `recoverOrphanWidgets`, which is DESTRUCTIVE — it tombstones every
 *  record the current layout doesn't list, and the owner's pointer node carries
 *  no widgets at all. Without this, opening the Library during a live session
 *  would delete everything on the shared screen. */
export function collabProjectedWidgetIds(): Set<string> {
  return new Set(_byWidget.keys())
}

export function collabRoutedSessions(): string[] {
  return [..._bySession.keys()]
}

/** Drop every route for one session — leaving, or it ended. */
export function clearCollabRouting(sessionId: string): void {
  for (const widgetId of _bySession.get(sessionId) ?? []) _byWidget.delete(widgetId)
  _bySession.delete(sessionId)
  _sessionRoles.delete(sessionId)
}

/** Test/teardown hook. */
export function __resetCollabRouting(): void {
  _byWidget.clear()
  _bySession.clear()
  _sessionRoles.clear()
}
