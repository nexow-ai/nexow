// The CLOUD driver for the widget/link/usage stores: the same ~40-function surface
// app/widgets/db (+ linkDb, usageDb) exposes, implemented against the in-memory doc
// cache + the outbox instead of IndexedDB. In cloud mode the store modules dispatch
// here; in privacy mode they run their original IndexedDB code untouched.
//
// Semantics preserved from the IndexedDB driver:
//  * read-modify-write mutations rebuild the record and write it whole (LWW per doc);
//  * a widget delete cascades (record + state + thumbnail + links by endpoint) — the
//    tombstones enter the outbox together and flush as ONE batched upsert, keeping
//    the single-transaction atomicity of the original;
//  * version histories are pruned with the same pruneVersions (active + ancestors
//    protected).
//
// Deliberate differences:
//  * LOGS are not replicated — they are device telemetry (the old sync checksums
//    deliberately ignored them). In cloud mode they live in tab memory only.
//  * usage events are not cap-pruned at write time (2000 tombstones for telemetry
//    would be absurd); the read path caps instead.
//
// Reads CLONE what they return: the cache holds the canonical objects, and callers
// (and Vue reactivity) must never mutate them in place behind the outbox's back.

import type {
  GroupLibraryEntry,
  LibraryEntry,
  RecycledWidget,
  ScreenLibraryEntry,
  WidgetDbDump,
  WidgetChatMessage,
  WidgetLogEntry,
  WidgetMeta,
  WidgetRecord,
  WidgetStateRecord,
  WidgetThumbnail,
  WidgetVersion,
  WorkspaceLibraryEntry
} from '~/widgets/db'
import type { AssetOrigin, ScreenPayload } from '~/marketplace/assetTypes'
import type { Link, LinkVersion } from '~/widgets/db/linkDb'
import type { UsageEvent } from '~/account/usageDb'
import type { TokenUsage } from '~/codegen/usage'
import { MAX_CHAT_MESSAGES, MAX_LOGS, newId, pruneVersions } from '~/widgets/db/prune'
import { plainWidgetChat } from '~/widgets/db/plainChat'
import { cacheGet, cacheGetAll } from '~/sync/cache'
import { enqueueDoc } from '~/sync/outbox'

function clone<T>(value: T): T {
  if (value == null) return value
  try {
    return structuredClone(value)
  } catch {
    // Callers hand us Vue REACTIVE objects (library entries via useState, group
    // members, ctx.state) and structuredClone throws DataCloneError on any Proxy —
    // which made deploying from the library a cloud-mode-only crash. These payloads
    // are jsonb-bound and must survive a JSON round-trip anyway, so snapshot that way.
    return JSON.parse(JSON.stringify(value)) as T
  }
}

// ---------------------------------------------------------------------------------
// Widget records
// ---------------------------------------------------------------------------------

export async function getWidgetRecord(widgetId: string): Promise<WidgetRecord | undefined> {
  return clone(cacheGet<WidgetRecord>('widget', widgetId))
}

export async function getActiveVersion(widgetId: string): Promise<WidgetVersion | null> {
  const rec = cacheGet<WidgetRecord>('widget', widgetId)
  if (!rec || !rec.activeVersionId) return null
  return clone(rec.versions.find((v) => v.id === rec.activeVersionId) ?? null)
}

export async function addVersion(
  widgetId: string,
  input: { prompt: string; code: string; parentId?: string; usage?: TokenUsage }
): Promise<WidgetVersion> {
  const version: WidgetVersion = {
    id: newId(),
    prompt: input.prompt,
    code: input.code,
    createdAt: Date.now(),
    parentId: input.parentId,
    usage: input.usage
  }
  const existing = cacheGet<WidgetRecord>('widget', widgetId)
  const versions = existing ? [...clone(existing.versions), version] : [version]
  // SPREAD the existing record rather than re-listing its fields. Enumerating them
  // by hand silently dropped every field not on the list — `meta` was wiped on every
  // build (usually masked because View.vue re-derives it a beat later with an AI
  // call), and any provenance/attribution field added later would go the same way.
  // The server's detached writer already does it this way (persistBuildResult
  // structuredClones the record), so this also makes the two writers agree.
  const record: WidgetRecord = existing
    ? {
        ...clone(existing),
        widgetId,
        versions: pruneVersions(versions, version.id),
        activeVersionId: version.id
      }
    : { widgetId, versions: [version], activeVersionId: version.id }
  enqueueDoc('widget', widgetId, record)
  return version
}

export async function updateVersionCode(widgetId: string, versionId: string, code: string): Promise<void> {
  const existing = cacheGet<WidgetRecord>('widget', widgetId)
  if (!existing) return
  const record = clone(existing)
  const version = record.versions.find((v) => v.id === versionId)
  if (!version) return
  version.code = code
  enqueueDoc('widget', widgetId, record)
}

export async function setActiveVersion(widgetId: string, versionId: string): Promise<void> {
  const existing = cacheGet<WidgetRecord>('widget', widgetId)
  if (!existing || !existing.versions.some((v) => v.id === versionId)) return
  enqueueDoc('widget', widgetId, { ...clone(existing), activeVersionId: versionId })
}

export async function setWidgetChat(widgetId: string, chat: WidgetChatMessage[]): Promise<void> {
  const existing = cacheGet<WidgetRecord>('widget', widgetId)
  const trimmed = chat.length > MAX_CHAT_MESSAGES ? chat.slice(chat.length - MAX_CHAT_MESSAGES) : chat
  // Sanitize with the SAME whitelist the IndexedDB driver uses. This path previously
  // stored whatever it was handed, so the two backends disagreed about what a durable
  // thread contains — cloud kept in-flight transients (`pending`, `pendingSince`) that
  // local dropped, on the backend that is actually the signed-in default.
  const persisted = plainWidgetChat(trimmed)
  const record: WidgetRecord = existing
    ? { ...clone(existing), chat: persisted }
    : { widgetId, versions: [], activeVersionId: null, chat: persisted }
  enqueueDoc('widget', widgetId, record)
}

export async function setWidgetMeta(widgetId: string, meta: WidgetMeta): Promise<void> {
  const existing = cacheGet<WidgetRecord>('widget', widgetId)
  const record: WidgetRecord = existing
    ? { ...clone(existing), meta: clone(meta) }
    : { widgetId, versions: [], activeVersionId: null, meta: clone(meta) }
  enqueueDoc('widget', widgetId, record)
}

export async function deleteWidgetRecord(widgetId: string): Promise<void> {
  const record = cacheGet<WidgetRecord>('widget', widgetId)
  // Tombstone the whole cascade together — the queue drains in one upsert batch, so
  // the removal applies atomically (mirrors the original single IDB transaction).
  enqueueDoc('widget', widgetId, null)
  enqueueDoc('state', widgetId, null)
  enqueueDoc('thumbnail', widgetId, null)
  if (record) for (const v of record.versions) _logs.delete(v.id)
  for (const link of linksTouching(widgetId)) enqueueDoc('link', link.id, null)
}

export async function createWidgetRecord(
  newWidgetId: string,
  versions: WidgetVersion[],
  activeVersionId: string | null,
  meta?: WidgetMeta
): Promise<void> {
  versions = pruneVersions(clone(versions), activeVersionId)
  const idMap = new Map<string, string>()
  for (const v of versions) idMap.set(v.id, newId())
  const cloned: WidgetVersion[] = versions.map((v) => ({
    ...v,
    id: idMap.get(v.id)!,
    parentId: v.parentId ? idMap.get(v.parentId) : undefined
  }))
  // Field-by-field ON PURPOSE — see the IndexedDB twin: a copy must not inherit the
  // source's conversation, but `meta` describes the code, which IS copied.
  const record: WidgetRecord = {
    widgetId: newWidgetId,
    versions: cloned,
    activeVersionId: activeVersionId ? (idMap.get(activeVersionId) ?? null) : null,
    ...(meta ? { meta: clone(meta) } : {})
  }
  enqueueDoc('widget', newWidgetId, record)
}

export async function snapshotWidgetForRecycle(widgetId: string): Promise<RecycledWidget | null> {
  const record = cacheGet<WidgetRecord>('widget', widgetId)
  if (!record) return null
  const state = cacheGet<WidgetStateRecord>('state', widgetId)
  return {
    record: clone(record),
    state: clone(state?.state ?? {}),
    links: clone(linksTouching(widgetId))
  }
}

export async function restoreWidgetFromRecycle(snap: RecycledWidget): Promise<void> {
  enqueueDoc('widget', snap.record.widgetId, snap.record)
  enqueueDoc('state', snap.record.widgetId, { widgetId: snap.record.widgetId, state: snap.state })
  for (const l of snap.links as Link[]) if (l?.id) enqueueDoc('link', l.id, l)
}

// ---------------------------------------------------------------------------------
// Logs — tab-memory only in cloud mode (device telemetry, never replicated)
// ---------------------------------------------------------------------------------

const _logs = new Map<string, WidgetLogEntry[]>()

export async function getVersionLogs(versionId: string, limit?: number): Promise<WidgetLogEntry[]> {
  const entries = _logs.get(versionId) ?? []
  const out = limit && entries.length > limit ? entries.slice(entries.length - limit) : entries
  return clone(out)
}

export async function saveVersionLogs(versionId: string, entries: WidgetLogEntry[]): Promise<void> {
  const trimmed = entries.length > MAX_LOGS ? entries.slice(entries.length - MAX_LOGS) : entries
  _logs.set(
    versionId,
    trimmed.map((e) => ({ level: e.level, message: e.message, time: e.time }))
  )
}

export async function clearVersionLogs(versionId: string): Promise<void> {
  _logs.delete(versionId)
}

// ---------------------------------------------------------------------------------
// Per-widget runtime state
// ---------------------------------------------------------------------------------

export async function getWidgetState(widgetId: string): Promise<Record<string, unknown>> {
  return clone(cacheGet<WidgetStateRecord>('state', widgetId)?.state ?? {})
}

export async function setWidgetState(widgetId: string, state: Record<string, unknown>): Promise<void> {
  enqueueDoc('state', widgetId, { widgetId, state: clone(state) })
}

export async function deleteWidgetState(widgetId: string): Promise<void> {
  enqueueDoc('state', widgetId, null)
}

// ---------------------------------------------------------------------------------
// Widget library
// ---------------------------------------------------------------------------------

export async function saveToLibrary(input: {
  title: string
  versions: WidgetVersion[]
  activeVersionId: string | null
  meta?: WidgetMeta
  origin?: AssetOrigin
  /** The build conversation — see LibraryEntry.chat. */
  chat?: WidgetChatMessage[]
}): Promise<LibraryEntry> {
  const now = Date.now()
  const entry: LibraryEntry = {
    id: newId(),
    title: input.title,
    versions: pruneVersions(clone(input.versions), input.activeVersionId),
    activeVersionId: input.activeVersionId,
    createdAt: now,
    updatedAt: now,
    ...(input.meta ? { meta: clone(input.meta) } : {}),
    ...(input.origin ? { origin: clone(input.origin) } : {}),
    ...(input.chat?.length ? { chat: clone(input.chat) } : {})
  }
  enqueueDoc('library', entry.id, entry)
  return entry
}

export async function stampLibraryEntryOrigin(id: string, origin: AssetOrigin): Promise<void> {
  const entry = cacheGet<LibraryEntry>('library', id)
  if (!entry) return
  enqueueDoc('library', id, { ...clone(entry), origin: clone(origin), updatedAt: Date.now() })
}

export async function getLibrary(): Promise<LibraryEntry[]> {
  return clone(cacheGetAll<LibraryEntry>('library')).sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function renameLibraryEntry(id: string, title: string): Promise<void> {
  const entry = cacheGet<LibraryEntry>('library', id)
  if (!entry) return
  enqueueDoc('library', id, { ...clone(entry), title, updatedAt: Date.now() })
}

export async function deleteLibraryEntry(id: string): Promise<void> {
  enqueueDoc('library', id, null)
  enqueueDoc('thumbnail', id, null)
}

// ---------------------------------------------------------------------------------
// Thumbnails
// ---------------------------------------------------------------------------------

export async function getThumbnail(id: string): Promise<WidgetThumbnail | undefined> {
  return clone(cacheGet<WidgetThumbnail>('thumbnail', id))
}

export async function getAllThumbnails(): Promise<WidgetThumbnail[]> {
  return clone(cacheGetAll<WidgetThumbnail>('thumbnail'))
}

export async function saveThumbnail(id: string, dataUrl: string): Promise<void> {
  enqueueDoc('thumbnail', id, { id, dataUrl, updatedAt: Date.now() } satisfies WidgetThumbnail)
}

export async function copyThumbnail(fromId: string, toId: string): Promise<void> {
  const src = cacheGet<WidgetThumbnail>('thumbnail', fromId)
  if (src) await saveThumbnail(toId, src.dataUrl)
}

export async function deleteThumbnail(id: string): Promise<void> {
  enqueueDoc('thumbnail', id, null)
}

// ---------------------------------------------------------------------------------
// Group library
// ---------------------------------------------------------------------------------

export async function saveGroupToLibrary(input: {
  title: string
  layout: 'tabs' | 'mosaic' | 'group'
  members: GroupLibraryEntry['members']
}): Promise<GroupLibraryEntry> {
  const now = Date.now()
  const entry: GroupLibraryEntry = {
    id: newId(),
    title: input.title,
    layout: input.layout,
    members: clone(input.members),
    createdAt: now,
    updatedAt: now
  }
  enqueueDoc('group', entry.id, entry)
  return entry
}

export async function getGroupLibrary(): Promise<GroupLibraryEntry[]> {
  return clone(cacheGetAll<GroupLibraryEntry>('group')).sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function renameGroupLibraryEntry(id: string, title: string): Promise<void> {
  const entry = cacheGet<GroupLibraryEntry>('group', id)
  if (!entry) return
  enqueueDoc('group', id, { ...clone(entry), title, updatedAt: Date.now() })
}

export async function deleteGroupLibraryEntry(id: string): Promise<void> {
  enqueueDoc('group', id, null)
}

// ---------------------------------------------------------------------------------
// Screen library — saved dashboard configurations
// ---------------------------------------------------------------------------------

export async function saveScreenToLibrary(input: {
  title: string
  screen: ScreenPayload
  meta?: WidgetMeta
  origin?: AssetOrigin
}): Promise<ScreenLibraryEntry> {
  const now = Date.now()
  const entry: ScreenLibraryEntry = {
    id: newId(),
    title: input.title,
    screen: clone(input.screen),
    createdAt: now,
    updatedAt: now,
    ...(input.meta ? { meta: clone(input.meta) } : {}),
    ...(input.origin ? { origin: clone(input.origin) } : {})
  }
  enqueueDoc('screen-lib', entry.id, entry)
  return entry
}

export async function getScreenLibrary(): Promise<ScreenLibraryEntry[]> {
  return clone(cacheGetAll<ScreenLibraryEntry>('screen-lib')).sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function updateScreenLibraryEntry(
  id: string,
  patch: { title?: string; meta?: WidgetMeta; origin?: AssetOrigin }
): Promise<void> {
  const entry = cacheGet<ScreenLibraryEntry>('screen-lib', id)
  if (!entry) return
  enqueueDoc('screen-lib', id, { ...clone(entry), ...clone(patch), updatedAt: Date.now() })
}

export async function deleteScreenLibraryEntry(id: string): Promise<void> {
  enqueueDoc('screen-lib', id, null)
}

// ---------------------------------------------------------------------------------
// Workspace library — saved multi-screen workspaces
// ---------------------------------------------------------------------------------

export async function saveWorkspaceToLibrary(input: {
  title: string
  icon?: string
  screens: ScreenPayload[]
  meta?: WidgetMeta
  origin?: AssetOrigin
}): Promise<WorkspaceLibraryEntry> {
  const now = Date.now()
  const entry: WorkspaceLibraryEntry = {
    id: newId(),
    title: input.title,
    screens: clone(input.screens),
    createdAt: now,
    updatedAt: now,
    ...(input.icon ? { icon: input.icon } : {}),
    ...(input.meta ? { meta: clone(input.meta) } : {}),
    ...(input.origin ? { origin: clone(input.origin) } : {})
  }
  enqueueDoc('workspace-lib', entry.id, entry)
  return entry
}

export async function getWorkspaceLibrary(): Promise<WorkspaceLibraryEntry[]> {
  return clone(cacheGetAll<WorkspaceLibraryEntry>('workspace-lib')).sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function updateWorkspaceLibraryEntry(
  id: string,
  patch: { title?: string; icon?: string; meta?: WidgetMeta; origin?: AssetOrigin }
): Promise<void> {
  const entry = cacheGet<WorkspaceLibraryEntry>('workspace-lib', id)
  if (!entry) return
  enqueueDoc('workspace-lib', id, { ...clone(entry), ...clone(patch), updatedAt: Date.now() })
}

export async function deleteWorkspaceLibraryEntry(id: string): Promise<void> {
  enqueueDoc('workspace-lib', id, null)
}

// ---------------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------------

function linksTouching(widgetId: string): Link[] {
  return cacheGetAll<Link>('link').filter(
    (l) => l.sourceWidgetId === widgetId || l.targetWidgetId === widgetId
  )
}

export async function getAllLinks(): Promise<Link[]> {
  return clone(cacheGetAll<Link>('link')).sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function getLink(id: string): Promise<Link | undefined> {
  return clone(cacheGet<Link>('link', id))
}

export async function getLinksForWidget(widgetId: string): Promise<Link[]> {
  return clone(linksTouching(widgetId)).sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function addLink(input: {
  sourceWidgetId: string
  targetWidgetId: string
  title?: string
  bidirectional?: boolean
}): Promise<Link> {
  const now = Date.now()
  const link: Link = {
    id: newId(),
    sourceWidgetId: input.sourceWidgetId,
    targetWidgetId: input.targetWidgetId,
    title: input.title ?? 'New link',
    enabled: true,
    bidirectional: input.bidirectional ?? false,
    versions: [],
    activeVersionId: null,
    createdAt: now,
    updatedAt: now
  }
  enqueueDoc('link', link.id, link)
  return link
}

export async function addLinkVersion(
  id: string,
  input: { prompt: string; code: string; parentId?: string }
): Promise<LinkVersion | null> {
  const existing = cacheGet<Link>('link', id)
  if (!existing) return null
  const version: LinkVersion = {
    id: newId(),
    prompt: input.prompt,
    code: input.code,
    createdAt: Date.now(),
    parentId: input.parentId
  }
  const link = clone(existing)
  link.versions = pruneVersions([...link.versions, version], version.id)
  link.activeVersionId = version.id
  link.updatedAt = Date.now()
  enqueueDoc('link', id, link)
  return version
}

export async function updateLinkVersionCode(id: string, versionId: string, code: string): Promise<void> {
  const existing = cacheGet<Link>('link', id)
  if (!existing) return
  const link = clone(existing)
  const version = link.versions.find((v) => v.id === versionId)
  if (!version) return
  version.code = code
  link.updatedAt = Date.now()
  enqueueDoc('link', id, link)
}

export async function setActiveLinkVersion(id: string, versionId: string): Promise<void> {
  const existing = cacheGet<Link>('link', id)
  if (!existing || !existing.versions.some((v) => v.id === versionId)) return
  enqueueDoc('link', id, { ...clone(existing), activeVersionId: versionId, updatedAt: Date.now() })
}

export async function setLinkEnabled(id: string, enabled: boolean): Promise<void> {
  const existing = cacheGet<Link>('link', id)
  if (!existing) return
  enqueueDoc('link', id, { ...clone(existing), enabled, updatedAt: Date.now() })
}

export async function setLinkBidirectional(id: string, bidirectional: boolean): Promise<void> {
  const existing = cacheGet<Link>('link', id)
  if (!existing) return
  enqueueDoc('link', id, { ...clone(existing), bidirectional, updatedAt: Date.now() })
}

export async function renameLink(id: string, title: string): Promise<void> {
  const existing = cacheGet<Link>('link', id)
  if (!existing) return
  enqueueDoc('link', id, { ...clone(existing), title, updatedAt: Date.now() })
}

export async function deleteLink(id: string): Promise<void> {
  enqueueDoc('link', id, null)
}

export async function deleteLinksForWidget(widgetId: string): Promise<void> {
  for (const link of linksTouching(widgetId)) enqueueDoc('link', link.id, null)
}

// ---------------------------------------------------------------------------------
// Usage events
// ---------------------------------------------------------------------------------

const MAX_USAGE_EVENTS = 2000
const MAX_LABEL_CHARS = 200

export async function addUsageEvent(input: Omit<UsageEvent, 'id' | 'time'>): Promise<UsageEvent> {
  const event: UsageEvent = {
    ...input,
    id: newId(),
    time: Date.now(),
    label: input.label.length > MAX_LABEL_CHARS ? `${input.label.slice(0, MAX_LABEL_CHARS)}…` : input.label
  }
  enqueueDoc('usage', event.id, event)
  return event
}

export async function getUsageEvents(limit?: number): Promise<UsageEvent[]> {
  const events = clone(cacheGetAll<UsageEvent>('usage')).sort((a, b) => b.time - a.time)
  const cap = Math.min(limit ?? MAX_USAGE_EVENTS, MAX_USAGE_EVENTS)
  return events.length > cap ? events.slice(0, cap) : events
}

export async function clearUsageEvents(): Promise<void> {
  for (const e of cacheGetAll<UsageEvent>('usage')) enqueueDoc('usage', e.id, null)
}

// ---------------------------------------------------------------------------------
// Whole-store dump/replace — manual backup export/import while in cloud mode
// ---------------------------------------------------------------------------------

export async function exportWidgetDb(): Promise<WidgetDbDump> {
  return {
    widgets: clone(cacheGetAll<WidgetRecord>('widget')),
    logs: [...(_logs.entries() ?? [])].map(([versionId, entries]) => ({ versionId, entries: clone(entries) })),
    library: clone(cacheGetAll<LibraryEntry>('library')),
    links: clone(cacheGetAll<Link>('link')),
    state: clone(cacheGetAll<WidgetStateRecord>('state')),
    groups: clone(cacheGetAll<GroupLibraryEntry>('group')),
    usage: clone(cacheGetAll<UsageEvent>('usage')),
    thumbnails: clone(cacheGetAll<WidgetThumbnail>('thumbnail')),
    screenLibrary: clone(cacheGetAll<ScreenLibraryEntry>('screen-lib')),
    workspaceLibrary: clone(cacheGetAll<WorkspaceLibraryEntry>('workspace-lib'))
  }
}

/** Replace-semantics import (restoring a backup file INTO the cloud account):
 *  tombstone every doc the dump doesn't contain, upsert everything it does. */
export async function importWidgetDb(dump: Partial<WidgetDbDump>): Promise<void> {
  const replace = (
    collection: 'widget' | 'library' | 'link' | 'state' | 'group' | 'usage' | 'thumbnail' | 'screen-lib' | 'workspace-lib',
    rows: { id: string; data: unknown }[]
  ) => {
    const incoming = new Set(rows.map((r) => r.id))
    for (const existing of cacheGetAll<{ [k: string]: unknown }>(collection)) {
      const id = idFieldOf(collection, existing)
      if (id && !incoming.has(id)) enqueueDoc(collection, id, null)
    }
    for (const r of rows) enqueueDoc(collection, r.id, r.data)
  }
  const idFieldOf = (collection: string, record: Record<string, unknown>): string | null => {
    const field = collection === 'widget' || collection === 'state' ? 'widgetId' : 'id'
    const v = record?.[field]
    return typeof v === 'string' ? v : null
  }
  const byId = (rows: unknown[] | undefined, field: 'id' | 'widgetId') =>
    (rows ?? [])
      .map((r) => ({ id: (r as Record<string, unknown>)?.[field] as string, data: r }))
      .filter((r) => typeof r.id === 'string' && r.id)

  replace('widget', byId(dump.widgets, 'widgetId'))
  replace('library', byId(dump.library, 'id'))
  replace('link', byId(dump.links, 'id'))
  replace('state', byId(dump.state, 'widgetId'))
  replace('group', byId(dump.groups, 'id'))
  replace('usage', byId(dump.usage, 'id'))
  replace('thumbnail', byId(dump.thumbnails, 'id'))
  replace('screen-lib', byId(dump.screenLibrary, 'id'))
  replace('workspace-lib', byId(dump.workspaceLibrary, 'id'))
  _logs.clear()
  for (const rec of dump.logs ?? []) {
    const r = rec as { versionId?: string; entries?: WidgetLogEntry[] }
    if (r?.versionId && Array.isArray(r.entries)) _logs.set(r.versionId, clone(r.entries))
  }
}

/** Test hook: reset the in-memory log store between cases. */
export function __resetCloudDb(): void {
  _logs.clear()
}
