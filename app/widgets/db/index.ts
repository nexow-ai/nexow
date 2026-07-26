// IndexedDB persistence for agentic widgets. The heavy data — generated code and
// the full prompt/code version history — lives here, keyed by widget id, kept out
// of the localStorage dashboards blob (which stays lean, geometry-only).
//
// Version control: `versions` is append-only up to MAX_VERSIONS; restoring an old
// prompt/code is just setActiveVersion(); iterating from a version threads
// `parentId`. Once the cap is hit, pruneVersions() drops the oldest non-essential
// snapshots while preserving the active version and its parent chain.
//
// Each read-modify-write mutator runs inside a single IndexedDB transaction so a
// concurrent writer (manual save during a generation, or a second tab) can't read
// a stale record and clobber the other's write (SCALABILITY_FINDINGS #25).
//
// DUAL-BACKEND DISPATCH: this module is the driver seam. Every exported async
// function branches on the storage mode at call time — in cloud mode (the signed-in
// default) it forwards to the identically-named implementation in ~/sync/cloudDb,
// which runs the same read-modify-write logic against the in-memory doc cache and
// enqueues the touched docs into the outbox (flushed as one batched Supabase
// upsert); in privacy/local mode the IndexedDB code below runs unchanged. Callers
// never know which backend served them, and getDb() itself stays IDB-only — in
// cloud mode nothing reaches it through these functions.

import { openDB, type IDBPDatabase } from 'idb'
import { safeIdbWrite, surfaceStorageError } from '~/utils/persistence/safeStorage'
import { isCloudMode } from '~/sync/mode'
import * as cloud from '~/sync/cloudDb'
import { MAX_CHAT_MESSAGES as _MAX_CHAT, MAX_LOGS as _MAX_LOGS, newId, pruneVersions } from './prune'
import type { TokenUsage } from '~/codegen/usage'
import type { AssetOrigin, ScreenPayload } from '~/marketplace/assetTypes'

export { newId, pruneVersions } from './prune'

export interface WidgetVersion {
  id: string
  prompt: string
  code: string
  createdAt: number
  parentId?: string
  /** Tokens spent generating this version — absent on manual saves and on
   *  versions that predate usage accounting. */
  usage?: TokenUsage
}

/** One recorded step the widget agent took during a turn (recognizing/reading a
 *  connector reference, searching the web, writing the widget). Persisted on the
 *  chat message so the transcript of what the agent DID survives reloads + cloud
 *  sync, not just the live "what it's doing" feed. */
export interface WidgetChatAction {
  /** Drives the icon/label. 'connector' = read a venue reference (recognized a
   *  connector); 'web-search' = an Anthropic web_search; 'writing' = wrote the
   *  widget module; 'thinking' = a reasoning pass. */
  kind: 'connector' | 'web-search' | 'writing' | 'thinking'
  /** Short detail: venue name, search query, etc. */
  detail?: string
  /** Web-search results, when kind === 'web-search'. */
  results?: { title: string; url: string }[]
  /** False while the step is in flight, true once it settled. */
  done?: boolean
}

/** One turn in the widget creator's chat thread. Persisted on the WidgetRecord so
 *  the thread — with each turn's recorded actions and reasoning — survives the
 *  prompt panel unmounting AND page reloads, and rides the cloud snapshot. */
export interface WidgetChatMessage {
  id: string
  role: 'user' | 'assistant'
  /** The visible text (assistant prose or the user's message; code lives in versions). */
  content: string
  /** Quick-reply suggestions parsed from a trailing "Options:" line. */
  options?: string[]
  /** This assistant turn called write_widget and produced a new saved version. */
  builtVersion?: boolean
  /** The version this build turn produced — links the "Widget updated" button to
   *  the git-style version (short id + timestamp + click-to-render). */
  versionId?: string
  /** When the build landed (mirrors the version's createdAt, kept on the message
   *  so the timestamp survives even after that version is pruned from history). */
  builtAt?: number
  /** The recorded actions the agent took on this turn (connectors, searches, …). */
  actions?: WidgetChatAction[]
  /** The summarized reasoning for this turn (thinking history, stored). */
  thinking?: string
  /** True while the assistant reply is still streaming. */
  pending?: boolean
  /** When this turn claimed the thread (epoch ms). Transient, never persisted — it
   *  exists so a reconcile can tell a live turn from a placeholder abandoned by a
   *  turn that died, instead of honouring `pending` forever. */
  pendingSince?: number
  /** True when this turn ended in an error (shown in an error style). */
  error?: boolean
  /** A transient/transport failure (network, timeout) — show a Retry affordance.
   *  Persisted: the failure outlives the session that hit it, so the recovery
   *  affordance has to as well. */
  retryable?: boolean
  /** The turn never settled — the page/device closed mid-build. Synthesized on
   *  hydrate when the stored thread ends on a user message; shown as a retryable
   *  "build interrupted" card so the conversation is never silently truncated. */
  interrupted?: boolean
  /** Platform mode without a session — show the sign-in / add-key gate instead of text. */
  authRequired?: boolean
  /** The AI provider was unavailable (operator billing / bad key / rate limit). Nothing
   *  was charged — shown as a "try again shortly" card, never as a credits problem. */
  aiUnavailable?: boolean
  /** Tokens spent on this assistant turn — absent on errors and on turns that
   *  predate usage accounting. Build turns also carry usage on the version. */
  usage?: TokenUsage
  /** Wall-clock the turn took, from send to settled (ms). Absent on turns that
   *  predate timing. Shown next to the token count so a slow build is legible. */
  durationMs?: number
}

export interface WidgetRecord {
  widgetId: string
  versions: WidgetVersion[]
  activeVersionId: string | null
  /** The creator chat thread (persisted so it survives reloads + rides cloud sync).
   *  Absent on records that predate chat persistence / were never chatted with. */
  chat?: WidgetChatMessage[]
  /** AI-completed discovery metadata (search-before-create, marketplace cards).
   *  Absent on records that predate it; backfilled at publication time. */
  meta?: WidgetMeta
}

/** Discovery metadata: what a widget does, for humans and search. */
export interface WidgetMeta {
  description: string
  category: string
  tags: string[]
}

/**
 * A saved, reusable widget in the global library. Closing a non-empty widget
 * archives a snapshot of it here (rather than deleting it), and it can be
 * deployed back onto any screen as an independent copy. Library entries carry
 * no logs — they're keyed by their own id, separate from any canvas instance.
 */
export interface LibraryEntry {
  id: string
  title: string
  versions: WidgetVersion[]
  activeVersionId: string | null
  createdAt: number
  updatedAt: number
  /** Discovery metadata carried over from the source widget (or an installed
   *  marketplace artifact); powers the search-before-create flow. */
  meta?: WidgetMeta
  /** Set when this entry was installed from the marketplace: the published version
   *  it came from. Publishing an edited copy passes it as the parent, which is what
   *  keeps the marketplace history a chain (see app/marketplace/assetTypes.ts). */
  origin?: AssetOrigin
  /**
   * The build conversation, carried over when a widget is archived on close.
   * Closing a widget deletes its WidgetRecord, so without this the thread of a
   * widget closed BEFORE its first build was destroyed outright — the archive
   * only ever kept `versions`. An entry with a chat and no versions is a DRAFT
   * (see isDraftEntry): resumable, not deployable.
   *
   * Never published: the marketplace payload is built from `versions` alone, and
   * publishing paths take an explicit field list (see app/marketplace/capture.ts).
   */
  chat?: WidgetChatMessage[]
}

/** A library entry that holds a conversation but no built version yet — archived
 *  from a widget closed mid-chat. Resuming it restores the thread; deploying it as
 *  a copy would produce a codeless widget, so the UI offers Resume instead. */
export function isDraftEntry(entry: Pick<LibraryEntry, 'versions' | 'chat'>): boolean {
  return !entry.versions.length && !!entry.chat?.length
}

/**
 * A saved SCREEN: one complete dashboard configuration — every widget's published
 * code, the groups, the links between them and the layout — stored as a publishable
 * payload rather than as live canvas objects, so it can be deployed onto any screen
 * (or shipped to the marketplace) without touching the current canvas.
 */
export interface ScreenLibraryEntry {
  id: string
  title: string
  screen: ScreenPayload
  createdAt: number
  updatedAt: number
  meta?: WidgetMeta
  origin?: AssetOrigin
}

/** A saved WORKSPACE: several saved screens under one name (and rail icon). */
export interface WorkspaceLibraryEntry {
  id: string
  title: string
  icon?: string
  screens: ScreenPayload[]
  createdAt: number
  updatedAt: number
  meta?: WidgetMeta
  origin?: AssetOrigin
}

/** A single console line / runtime error captured from a widget's sandbox. */
export interface WidgetLogEntry {
  level: 'log' | 'warn' | 'error'
  message: string
  time: number
}

/**
 * A rendered PNG/JPEG preview of a widget, captured automatically after each
 * codegen so the library + on-canvas panel rows can show what the widget looks
 * like. Keyed by whatever id owns the preview — a live widget's `widgetId` or a
 * `LibraryEntry.id` — so the same store backs both surfaces.
 */
export interface WidgetThumbnail {
  id: string
  /** A (downscaled) data URL — small enough to keep the store lean. */
  dataUrl: string
  updatedAt: number
}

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
const DB_VERSION = 9
const STORE = 'widgets'
// Logs live in their own store keyed by version id, so appending log lines never
// rewrites the (much heavier) code/version record, and each version keeps its
// own log history.
const LOG_STORE = 'logs'
// Saved/reusable widgets, keyed by their own entry id (see LibraryEntry).
const LIBRARY_STORE = 'library'
// Inter-widget Links, keyed by their own id (see linkDb.ts). Co-located in this
// DB so cascade-deleting a widget's links happens against the same connection.
const LINK_STORE = 'links'
// Per-widget-instance runtime state (a small JSON-safe object the widget code
// persists via ctx.setState), keyed by widget id so it survives reloads. Kept
// out of the version record so frequent state writes never rewrite the code.
const STATE_STORE = 'state'
// Saved/reusable Groups, keyed by their own entry id (see useGroupLibrary).
const GROUP_LIBRARY_STORE = 'groups'
// Token-usage events (one per completed AI generation), keyed by their own id
// (see app/account/usageDb.ts). Co-located here so the account's usage history
// travels with the rest of the local state in backup export/import.
const USAGE_STORE = 'usage'
// Rendered widget previews (see WidgetThumbnail), keyed by widget id or library
// entry id. Kept in its own store so writing a fresh preview never rewrites the
// (much heavier) code/version record.
const THUMBNAIL_STORE = 'thumbnails'
// Saved SCREENS — a complete dashboard configuration (widgets + their code, groups,
// links and layout), keyed by entry id. The screen equivalent of LIBRARY_STORE.
const SCREEN_LIBRARY_STORE = 'screenLibrary'
// Saved WORKSPACES — several saved screens under one name, keyed by entry id.
const WORKSPACE_LIBRARY_STORE = 'workspaceLibrary'
// The retention caps (MAX_VERSIONS / chat / logs) and the pruneVersions helper live
// in ./prune — pure code shared with the cloud driver — and are re-exported above.

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function plainStrings(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const strings = value.filter((item): item is string => typeof item === 'string')
  return strings.length ? strings : undefined
}

function plainUsage(value: unknown): TokenUsage | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Partial<Record<keyof TokenUsage, unknown>>
  const usage: TokenUsage = {
    inputTokens: Math.max(0, finiteNumber(raw.inputTokens) ?? 0),
    outputTokens: Math.max(0, finiteNumber(raw.outputTokens) ?? 0),
    cacheReadTokens: Math.max(0, finiteNumber(raw.cacheReadTokens) ?? 0),
    cacheWriteTokens: Math.max(0, finiteNumber(raw.cacheWriteTokens) ?? 0)
  }
  return usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens > 0 ? usage : undefined
}

function plainChatAction(value: unknown): WidgetChatAction | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<WidgetChatAction>
  if (raw.kind !== 'connector' && raw.kind !== 'web-search' && raw.kind !== 'writing' && raw.kind !== 'thinking') return null
  const action: WidgetChatAction = { kind: raw.kind }
  if (typeof raw.detail === 'string') action.detail = raw.detail
  if (typeof raw.done === 'boolean') action.done = raw.done
  if (Array.isArray(raw.results)) {
    const results = raw.results
      .map((result) => {
        if (!result || typeof result !== 'object') return null
        const r = result as { title?: unknown; url?: unknown }
        return typeof r.title === 'string' && typeof r.url === 'string'
          ? { title: r.title, url: r.url }
          : null
      })
      .filter((result): result is { title: string; url: string } => !!result)
    if (results.length) action.results = results
  }
  return action
}

function plainChatMessage(value: unknown): WidgetChatMessage | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<WidgetChatMessage>
  if (typeof raw.id !== 'string') return null
  if (raw.role !== 'user' && raw.role !== 'assistant') return null
  if (typeof raw.content !== 'string') return null

  const message: WidgetChatMessage = {
    id: raw.id,
    role: raw.role,
    content: raw.content
  }

  const options = plainStrings(raw.options)
  if (options) message.options = options
  if (typeof raw.builtVersion === 'boolean') message.builtVersion = raw.builtVersion
  if (typeof raw.versionId === 'string') message.versionId = raw.versionId
  const builtAt = finiteNumber(raw.builtAt)
  if (builtAt !== undefined) message.builtAt = builtAt
  if (Array.isArray(raw.actions)) {
    const actions = raw.actions.map(plainChatAction).filter((a): a is WidgetChatAction => !!a)
    if (actions.length) message.actions = actions
  }
  if (typeof raw.thinking === 'string') message.thinking = raw.thinking
  if (typeof raw.error === 'boolean') message.error = raw.error
  // `retryable` IS durable: it is the only flag the UI keys the Retry affordance on
  // (PromptChat's `m.error && m.retryable` test). Dropping it turned a recoverable
  // failed turn into a dead red bubble after any reload — and because the stored
  // thread then ended on an ASSISTANT message, decorate()'s interrupted-card fallback
  // never fired either, so the turn became unrecoverable from the UI entirely.
  // Only `true` is stored: `false` is the default and carries no information.
  if (raw.retryable === true) message.retryable = true
  if (typeof raw.authRequired === 'boolean') message.authRequired = raw.authRequired
  if (typeof raw.aiUnavailable === 'boolean') message.aiUnavailable = raw.aiUnavailable
  const usage = plainUsage(raw.usage)
  if (usage) message.usage = usage
  const durationMs = finiteNumber(raw.durationMs)
  if (durationMs !== undefined) message.durationMs = durationMs

  return message
}

function plainWidgetChat(chat: WidgetChatMessage[]): WidgetChatMessage[] {
  return chat.map(plainChatMessage).filter((message): message is WidgetChatMessage => !!message)
}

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
const db = getDb

const uid = newId

export async function getWidgetRecord(widgetId: string): Promise<WidgetRecord | undefined> {
  if (isCloudMode()) return cloud.getWidgetRecord(widgetId)
  return (await db()).get(STORE, widgetId)
}

/** The currently active version of a widget, or null if none generated yet. */
export async function getActiveVersion(widgetId: string): Promise<WidgetVersion | null> {
  if (isCloudMode()) return cloud.getActiveVersion(widgetId)
  const rec = await getWidgetRecord(widgetId)
  if (!rec || !rec.activeVersionId) return null
  return rec.versions.find((v) => v.id === rec.activeVersionId) ?? null
}

/** Append a new version and make it active. Returns the created version. */
export async function addVersion(
  widgetId: string,
  input: { prompt: string; code: string; parentId?: string; usage?: TokenUsage }
): Promise<WidgetVersion> {
  if (isCloudMode()) return cloud.addVersion(widgetId, input)
  const database = await db()
  const version: WidgetVersion = {
    id: uid(),
    prompt: input.prompt,
    code: input.code,
    createdAt: Date.now(),
    parentId: input.parentId,
    usage: input.usage
  }
  // Single transaction: read the current record and write the appended one
  // atomically so a concurrent writer can't clobber the result.
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const versions = existing ? [...existing.versions, version] : [version]
  // SPREAD the existing record rather than re-listing its fields. Enumerating them
  // by hand meant every field not on the list was silently dropped on each build —
  // `chat` was carried forward explicitly, but `meta` was not (and neither would any
  // provenance/attribution field added later). Spreading makes "keep what you don't
  // touch" the default instead of something each new field must opt into.
  const record: WidgetRecord = existing
    ? {
        ...existing,
        widgetId,
        versions: pruneVersions(versions, version.id),
        activeVersionId: version.id
      }
    : { widgetId, versions: [version], activeVersionId: version.id }
  try {
    await tx.store.put(record)
    await tx.done
  } catch (err) {
    surfaceStorageError('this widget', err)
    throw err
  }
  return version
}

/** Overwrite an existing version's code in place — no new version is appended. */
export async function updateVersionCode(
  widgetId: string,
  versionId: string,
  code: string
): Promise<void> {
  if (isCloudMode()) return cloud.updateVersionCode(widgetId, versionId, code)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const record = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (!record) return
  const version = record.versions.find((v) => v.id === versionId)
  if (!version) return
  version.code = code
  await tx.store.put(record)
  await tx.done
}

/** Restore a previous version (version-control rollback). */
export async function setActiveVersion(widgetId: string, versionId: string): Promise<void> {
  if (isCloudMode()) return cloud.setActiveVersion(widgetId, versionId)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const record = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (!record) return
  if (!record.versions.some((v) => v.id === versionId)) return
  record.activeVersionId = versionId
  await tx.store.put(record)
  await tx.done
}

/** Persist the creator chat thread (recorded actions + reasoning + version links)
 *  onto the widget's record, capped to the most recent turns. Upserts a chat-only
 *  record when the widget has no versions yet (clarifying Q&A before the first
 *  build), preserving any existing versions/active pointer. Runs in one transaction
 *  so it can't clobber a concurrent version write. */
/** Attach/replace a widget's discovery metadata. */
export async function setWidgetMeta(widgetId: string, meta: WidgetMeta): Promise<void> {
  if (isCloudMode()) return cloud.setWidgetMeta(widgetId, meta)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const record: WidgetRecord = existing
    ? { ...existing, meta }
    : { widgetId, versions: [], activeVersionId: null, meta }
  await tx.store.put(record)
  await tx.done
}

export async function setWidgetChat(widgetId: string, chat: WidgetChatMessage[]): Promise<void> {
  if (isCloudMode()) return cloud.setWidgetChat(widgetId, chat)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const trimmed = chat.length > _MAX_CHAT ? chat.slice(chat.length - _MAX_CHAT) : chat
  const persisted = plainWidgetChat(trimmed)
  const record: WidgetRecord = existing
    ? { ...existing, chat: persisted }
    : { widgetId, versions: [], activeVersionId: null, chat: persisted }
  try {
    await tx.store.put(record)
    await tx.done
  } catch (err) {
    surfaceStorageError('this widget', err)
    throw err
  }
}

export async function deleteWidgetRecord(widgetId: string): Promise<void> {
  if (isCloudMode()) return cloud.deleteWidgetRecord(widgetId)
  const database = await db()
  // One transaction across every store the widget touches, so a removal either
  // fully cascades or not at all. The link cascade uses the v6 endpoint indexes
  // instead of scanning the whole links store. Done inline (rather than importing
  // linkDb) to keep this the single DB-schema owner and avoid a module cycle.
  const tx = database.transaction([STORE, LOG_STORE, STATE_STORE, LINK_STORE, THUMBNAIL_STORE], 'readwrite')
  const record = (await tx.objectStore(STORE).get(widgetId)) as WidgetRecord | undefined
  await tx.objectStore(STORE).delete(widgetId)
  // Drop each version's logs so deleting a widget leaves nothing orphaned.
  if (record) for (const v of record.versions) await tx.objectStore(LOG_STORE).delete(v.id)
  // Drop the widget's persisted runtime state (keyed by widget id).
  await tx.objectStore(STATE_STORE).delete(widgetId)
  // Drop the widget's rendered preview (keyed by widget id).
  await tx.objectStore(THUMBNAIL_STORE).delete(widgetId)
  const linkStore = tx.objectStore(LINK_STORE)
  const ids = new Set<IDBValidKey>([
    ...(await linkStore.index('sourceWidgetId').getAllKeys(widgetId)),
    ...(await linkStore.index('targetWidgetId').getAllKeys(widgetId))
  ])
  for (const id of ids) await linkStore.delete(id)
  await tx.done
}

interface LogRecord {
  versionId: string
  entries: WidgetLogEntry[]
}

// ---------------------------------------------------------------------------
// Recycle snapshot — capture a widget's full removable state (code/version record
// + runtime state + the links touching it) BEFORE deleteWidgetRecord hard-deletes
// it, so an undo of the deletion can restore everything, not just the layout box
// (SCALABILITY_FINDINGS #39). In-memory, session-scoped (held by useDashboards).
// ---------------------------------------------------------------------------

export interface RecycledWidget {
  record: WidgetRecord
  state: Record<string, unknown>
  links: unknown[]
}

/** Snapshot a widget's record + runtime state + links, or null if it has no record. */
export async function snapshotWidgetForRecycle(widgetId: string): Promise<RecycledWidget | null> {
  if (isCloudMode()) return cloud.snapshotWidgetForRecycle(widgetId)
  const database = await db()
  const record = (await database.get(STORE, widgetId)) as WidgetRecord | undefined
  if (!record) return null
  const linkStore = database.transaction(LINK_STORE).objectStore(LINK_STORE)
  const ids = new Set<IDBValidKey>([
    ...(await linkStore.index('sourceWidgetId').getAllKeys(widgetId)),
    ...(await linkStore.index('targetWidgetId').getAllKeys(widgetId))
  ])
  const links = (await Promise.all([...ids].map((id) => database.get(LINK_STORE, id)))).filter(Boolean)
  return { record, state: await getWidgetState(widgetId), links }
}

/** Restore a recycled widget (record + state + links) in one transaction. */
export async function restoreWidgetFromRecycle(snap: RecycledWidget): Promise<void> {
  if (isCloudMode()) return cloud.restoreWidgetFromRecycle(snap)
  const database = await db()
  const tx = database.transaction([STORE, STATE_STORE, LINK_STORE], 'readwrite')
  await tx.objectStore(STORE).put(snap.record)
  await tx.objectStore(STATE_STORE).put({ widgetId: snap.record.widgetId, state: snap.state })
  for (const l of snap.links) await tx.objectStore(LINK_STORE).put(l)
  await tx.done
}

/**
 * Persisted logs for a single version (oldest first), or [] if none. Pass `limit`
 * to load only the most recent N entries (e.g. on widget load, to avoid hydrating
 * a huge backlog).
 */
export async function getVersionLogs(versionId: string, limit?: number): Promise<WidgetLogEntry[]> {
  if (isCloudMode()) return cloud.getVersionLogs(versionId, limit)
  const rec: LogRecord | undefined = await (await db()).get(LOG_STORE, versionId)
  const entries = rec?.entries ?? []
  return limit && entries.length > limit ? entries.slice(entries.length - limit) : entries
}

/** Replace a version's persisted logs, keeping only the most recent MAX_LOGS. */
export async function saveVersionLogs(versionId: string, entries: WidgetLogEntry[]): Promise<void> {
  if (isCloudMode()) return cloud.saveVersionLogs(versionId, entries)
  const trimmed = entries.length > _MAX_LOGS ? entries.slice(entries.length - _MAX_LOGS) : entries
  const persisted = trimmed.map((entry) => ({
    level: entry.level,
    message: entry.message,
    time: entry.time
  }))
  await (await db()).put(LOG_STORE, { versionId, entries: persisted })
}

/** Forget a version's logs (used by the Logs tab's clear button). */
export async function clearVersionLogs(versionId: string): Promise<void> {
  if (isCloudMode()) return cloud.clearVersionLogs(versionId)
  await (await db()).delete(LOG_STORE, versionId)
}

// ---------------------------------------------------------------------------
// Per-widget runtime state — the small JSON-safe object a widget persists via
// ctx.setState(), restored across reloads (and, best-effort, regenerations).
// Keyed by widget id, so a deployed copy starts fresh and library entries (which
// are reusable templates) carry no state.
// ---------------------------------------------------------------------------

export interface WidgetStateRecord {
  widgetId: string
  state: Record<string, unknown>
}

/** The widget's persisted runtime state, or `{}` if none. */
export async function getWidgetState(widgetId: string): Promise<Record<string, unknown>> {
  if (isCloudMode()) return cloud.getWidgetState(widgetId)
  const rec: WidgetStateRecord | undefined = await (await db()).get(STATE_STORE, widgetId)
  return rec?.state ?? {}
}

/** Replace a widget's persisted runtime state. Callers fire-and-forget this, so a
 *  failed write is surfaced (toast + console) rather than left as an unhandled
 *  promise rejection. */
export async function setWidgetState(widgetId: string, state: Record<string, unknown>): Promise<void> {
  if (isCloudMode()) return cloud.setWidgetState(widgetId, state)
  await safeIdbWrite((await db()).put(STATE_STORE, { widgetId, state }), 'widget state')
}

/** Forget a widget's persisted runtime state. */
export async function deleteWidgetState(widgetId: string): Promise<void> {
  if (isCloudMode()) return cloud.deleteWidgetState(widgetId)
  await (await db()).delete(STATE_STORE, widgetId)
}

// ---------------------------------------------------------------------------
// Widget library — saved, reusable widgets
// ---------------------------------------------------------------------------

/** Archive a snapshot of a widget's version history into the library. Pass `chat`
 *  to preserve the build conversation — required when archiving a widget that has
 *  no versions yet, whose thread would otherwise die with its record. */
export async function saveToLibrary(input: {
  title: string
  versions: WidgetVersion[]
  activeVersionId: string | null
  meta?: WidgetMeta
  /** Set when the entry is a marketplace install — see LibraryEntry.origin. */
  origin?: AssetOrigin
  /** The build conversation — see LibraryEntry.chat. */
  chat?: WidgetChatMessage[]
}): Promise<LibraryEntry> {
  if (isCloudMode()) return cloud.saveToLibrary(input)
  const now = Date.now()
  const entry: LibraryEntry = {
    id: uid(),
    title: input.title,
    // Cap the archived history so saving a heavily-iterated widget to the library
    // doesn't clone an unbounded version chain.
    versions: pruneVersions(input.versions, input.activeVersionId),
    activeVersionId: input.activeVersionId,
    createdAt: now,
    updatedAt: now,
    ...(input.meta ? { meta: input.meta } : {}),
    ...(input.origin ? { origin: input.origin } : {}),
    ...(input.chat?.length ? { chat: plainWidgetChat(input.chat) } : {})
  }
  await (await db()).put(LIBRARY_STORE, entry)
  return entry
}

/** Record the published version a library entry now corresponds to, so a later
 *  publish of it descends from that version instead of starting a new lineage. */
export async function stampLibraryEntryOrigin(id: string, origin: AssetOrigin): Promise<void> {
  if (isCloudMode()) return cloud.stampLibraryEntryOrigin(id, origin)
  const database = await db()
  const tx = database.transaction(LIBRARY_STORE, 'readwrite')
  const entry = (await tx.store.get(id)) as LibraryEntry | undefined
  if (!entry) return
  entry.origin = origin
  entry.updatedAt = Date.now()
  await tx.store.put(entry)
  await tx.done
}

/** Every saved widget, most recently updated first. */
export async function getLibrary(): Promise<LibraryEntry[]> {
  if (isCloudMode()) return cloud.getLibrary()
  const entries: LibraryEntry[] = await (await db()).getAll(LIBRARY_STORE)
  return entries.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function renameLibraryEntry(id: string, title: string): Promise<void> {
  if (isCloudMode()) return cloud.renameLibraryEntry(id, title)
  const database = await db()
  const entry: LibraryEntry | undefined = await database.get(LIBRARY_STORE, id)
  if (!entry) return
  entry.title = title
  entry.updatedAt = Date.now()
  await database.put(LIBRARY_STORE, entry)
}

export async function deleteLibraryEntry(id: string): Promise<void> {
  if (isCloudMode()) return cloud.deleteLibraryEntry(id)
  const database = await db()
  const tx = database.transaction([LIBRARY_STORE, THUMBNAIL_STORE], 'readwrite')
  await tx.objectStore(LIBRARY_STORE).delete(id)
  // Drop the entry's rendered preview alongside it.
  await tx.objectStore(THUMBNAIL_STORE).delete(id)
  await tx.done
}

// ---------------------------------------------------------------------------
// Widget thumbnails — rendered previews captured after each codegen, shown in
// the library + on-canvas panel rows. Keyed by widget id or library-entry id.
// ---------------------------------------------------------------------------

/** The rendered preview for an id, or undefined if none captured yet. */
export async function getThumbnail(id: string): Promise<WidgetThumbnail | undefined> {
  if (isCloudMode()) return cloud.getThumbnail(id)
  return (await db()).get(THUMBNAIL_STORE, id)
}

/** Every stored preview (for hydrating the reactive map on panel open). */
export async function getAllThumbnails(): Promise<WidgetThumbnail[]> {
  if (isCloudMode()) return cloud.getAllThumbnails()
  return (await db()).getAll(THUMBNAIL_STORE)
}

/** Store (or replace) an id's rendered preview. */
export async function saveThumbnail(id: string, dataUrl: string): Promise<void> {
  if (isCloudMode()) return cloud.saveThumbnail(id, dataUrl)
  await safeIdbWrite(
    (await db()).put(THUMBNAIL_STORE, { id, dataUrl, updatedAt: Date.now() } satisfies WidgetThumbnail),
    'widget preview'
  )
}

/** Copy one id's preview onto another (deploy / archive), if the source exists. */
export async function copyThumbnail(fromId: string, toId: string): Promise<void> {
  if (isCloudMode()) return cloud.copyThumbnail(fromId, toId)
  const src = await getThumbnail(fromId)
  if (src) await saveThumbnail(toId, src.dataUrl)
}

export async function deleteThumbnail(id: string): Promise<void> {
  if (isCloudMode()) return cloud.deleteThumbnail(id)
  await (await db()).delete(THUMBNAIL_STORE, id)
}

// ---------------------------------------------------------------------------
// Group library — saved, reusable groups (a layout + each member's full version
// history, so a saved group can be redeployed as fresh independent widgets).
// ---------------------------------------------------------------------------

/** One member of a saved group: its title, cloned version history, and its
 *  content-relative geometry (so the arrangement is restored on redeploy). */
export interface GroupLibraryMember {
  title: string
  versions: WidgetVersion[]
  activeVersionId: string | null
  fx: number
  fy: number
  fw: number
  fh: number
}

export interface GroupLibraryEntry {
  id: string
  title: string
  layout: 'tabs' | 'mosaic' | 'group'
  members: GroupLibraryMember[]
  createdAt: number
  updatedAt: number
}

export async function saveGroupToLibrary(input: {
  title: string
  layout: 'tabs' | 'mosaic' | 'group'
  members: GroupLibraryMember[]
}): Promise<GroupLibraryEntry> {
  if (isCloudMode()) return cloud.saveGroupToLibrary(input)
  const now = Date.now()
  const entry: GroupLibraryEntry = {
    id: uid(),
    title: input.title,
    layout: input.layout,
    members: input.members,
    createdAt: now,
    updatedAt: now
  }
  await (await db()).put(GROUP_LIBRARY_STORE, entry)
  return entry
}

/** Every saved group, most recently updated first. */
export async function getGroupLibrary(): Promise<GroupLibraryEntry[]> {
  if (isCloudMode()) return cloud.getGroupLibrary()
  const entries: GroupLibraryEntry[] = await (await db()).getAll(GROUP_LIBRARY_STORE)
  return entries.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function renameGroupLibraryEntry(id: string, title: string): Promise<void> {
  if (isCloudMode()) return cloud.renameGroupLibraryEntry(id, title)
  const database = await db()
  const entry: GroupLibraryEntry | undefined = await database.get(GROUP_LIBRARY_STORE, id)
  if (!entry) return
  entry.title = title
  entry.updatedAt = Date.now()
  await database.put(GROUP_LIBRARY_STORE, entry)
}

export async function deleteGroupLibraryEntry(id: string): Promise<void> {
  if (isCloudMode()) return cloud.deleteGroupLibraryEntry(id)
  await (await db()).delete(GROUP_LIBRARY_STORE, id)
}

// ---------------------------------------------------------------------------
// Screen library — saved dashboard configurations (see ScreenLibraryEntry).
// ---------------------------------------------------------------------------

export async function saveScreenToLibrary(input: {
  title: string
  screen: ScreenPayload
  meta?: WidgetMeta
  origin?: AssetOrigin
}): Promise<ScreenLibraryEntry> {
  if (isCloudMode()) return cloud.saveScreenToLibrary(input)
  const now = Date.now()
  const entry: ScreenLibraryEntry = {
    id: uid(),
    title: input.title,
    screen: input.screen,
    createdAt: now,
    updatedAt: now,
    ...(input.meta ? { meta: input.meta } : {}),
    ...(input.origin ? { origin: input.origin } : {})
  }
  await (await db()).put(SCREEN_LIBRARY_STORE, entry)
  return entry
}

/** Every saved screen, most recently updated first. */
export async function getScreenLibrary(): Promise<ScreenLibraryEntry[]> {
  if (isCloudMode()) return cloud.getScreenLibrary()
  const entries: ScreenLibraryEntry[] = await (await db()).getAll(SCREEN_LIBRARY_STORE)
  return entries.sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Patch a saved screen's editable fields (rename, discovery metadata, and the
 *  provenance stamp a publish writes back). Atomic read-modify-write, like the
 *  other mutators, so a concurrent writer can't clobber it. */
export async function updateScreenLibraryEntry(
  id: string,
  patch: { title?: string; meta?: WidgetMeta; origin?: AssetOrigin }
): Promise<void> {
  if (isCloudMode()) return cloud.updateScreenLibraryEntry(id, patch)
  const database = await db()
  const tx = database.transaction(SCREEN_LIBRARY_STORE, 'readwrite')
  const entry = (await tx.store.get(id)) as ScreenLibraryEntry | undefined
  if (!entry) return
  if (patch.title !== undefined) entry.title = patch.title
  if (patch.meta !== undefined) entry.meta = patch.meta
  if (patch.origin !== undefined) entry.origin = patch.origin
  entry.updatedAt = Date.now()
  await tx.store.put(entry)
  await tx.done
}

export async function deleteScreenLibraryEntry(id: string): Promise<void> {
  if (isCloudMode()) return cloud.deleteScreenLibraryEntry(id)
  await (await db()).delete(SCREEN_LIBRARY_STORE, id)
}

// ---------------------------------------------------------------------------
// Workspace library — saved multi-screen workspaces.
// ---------------------------------------------------------------------------

export async function saveWorkspaceToLibrary(input: {
  title: string
  icon?: string
  screens: ScreenPayload[]
  meta?: WidgetMeta
  origin?: AssetOrigin
}): Promise<WorkspaceLibraryEntry> {
  if (isCloudMode()) return cloud.saveWorkspaceToLibrary(input)
  const now = Date.now()
  const entry: WorkspaceLibraryEntry = {
    id: uid(),
    title: input.title,
    screens: input.screens,
    createdAt: now,
    updatedAt: now,
    ...(input.icon ? { icon: input.icon } : {}),
    ...(input.meta ? { meta: input.meta } : {}),
    ...(input.origin ? { origin: input.origin } : {})
  }
  await (await db()).put(WORKSPACE_LIBRARY_STORE, entry)
  return entry
}

/** Every saved workspace, most recently updated first. */
export async function getWorkspaceLibrary(): Promise<WorkspaceLibraryEntry[]> {
  if (isCloudMode()) return cloud.getWorkspaceLibrary()
  const entries: WorkspaceLibraryEntry[] = await (await db()).getAll(WORKSPACE_LIBRARY_STORE)
  return entries.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function updateWorkspaceLibraryEntry(
  id: string,
  patch: { title?: string; icon?: string; meta?: WidgetMeta; origin?: AssetOrigin }
): Promise<void> {
  if (isCloudMode()) return cloud.updateWorkspaceLibraryEntry(id, patch)
  const database = await db()
  const tx = database.transaction(WORKSPACE_LIBRARY_STORE, 'readwrite')
  const entry = (await tx.store.get(id)) as WorkspaceLibraryEntry | undefined
  if (!entry) return
  if (patch.title !== undefined) entry.title = patch.title
  if (patch.icon !== undefined) entry.icon = patch.icon
  if (patch.meta !== undefined) entry.meta = patch.meta
  if (patch.origin !== undefined) entry.origin = patch.origin
  entry.updatedAt = Date.now()
  await tx.store.put(entry)
  await tx.done
}

export async function deleteWorkspaceLibraryEntry(id: string): Promise<void> {
  if (isCloudMode()) return cloud.deleteWorkspaceLibraryEntry(id)
  await (await db()).delete(WORKSPACE_LIBRARY_STORE, id)
}

/**
 * Materialise a fresh widget record for `newWidgetId` by cloning a version
 * history (from a library entry or another widget's live record), giving every
 * version a new id — and re-linking parent chains — so the copy's logs, which
 * are keyed by version id, never collide with the source's.
 */
export async function createWidgetRecord(
  newWidgetId: string,
  versions: WidgetVersion[],
  activeVersionId: string | null,
  /** Discovery metadata to carry onto the copy. Without it a deployed library or
   *  marketplace widget arrives with no description/category/tags, and re-publishing
   *  it pays for a fresh AI meta generation that may describe it differently. */
  meta?: WidgetMeta
): Promise<void> {
  if (isCloudMode()) return cloud.createWidgetRecord(newWidgetId, versions, activeVersionId, meta)
  // Cap the cloned history so a copy/deploy doesn't carry an unbounded chain.
  versions = pruneVersions(versions, activeVersionId)
  const idMap = new Map<string, string>()
  for (const v of versions) idMap.set(v.id, uid())
  const cloned: WidgetVersion[] = versions.map((v) => ({
    ...v,
    id: idMap.get(v.id)!,
    parentId: v.parentId ? idMap.get(v.parentId) : undefined
  }))
  // Built field-by-field ON PURPOSE (unlike addVersion, which spreads): a copy must
  // NOT inherit the source's conversation — the thread belongs to the widget it was
  // typed into. `meta` is carried because it describes the code, which IS copied.
  const record: WidgetRecord = {
    widgetId: newWidgetId,
    versions: cloned,
    activeVersionId: activeVersionId ? (idMap.get(activeVersionId) ?? null) : null,
    ...(meta ? { meta } : {})
  }
  await (await db()).put(STORE, record)
}

// ---------------------------------------------------------------------------
// Backup export/import — a verbatim dump of every store, used by the
// export/import bundle (SCALABILITY_FINDINGS #27). Import is REPLACE semantics:
// the whole record graph is restored as-is, so widget/link/state ids stay
// consistent and cascade/link integrity is preserved without id remapping.
// ---------------------------------------------------------------------------

const ALL_STORES = [STORE, LOG_STORE, LIBRARY_STORE, LINK_STORE, STATE_STORE, GROUP_LIBRARY_STORE, USAGE_STORE, THUMBNAIL_STORE, SCREEN_LIBRARY_STORE, WORKSPACE_LIBRARY_STORE] as const

export interface WidgetDbDump {
  widgets: WidgetRecord[]
  logs: LogRecord[]
  library: LibraryEntry[]
  links: unknown[]
  state: WidgetStateRecord[]
  groups: GroupLibraryEntry[]
  /** Token-usage events (typed in app/account/usageDb.ts; opaque here like links).
   *  Optional so bundles exported before v7 import cleanly. */
  usage?: unknown[]
  /** Rendered widget previews. Optional so bundles exported before v8 import cleanly. */
  thumbnails?: WidgetThumbnail[]
  /** Saved screens / workspaces. Optional so bundles exported before v9 import cleanly.
   *  Named for their stores, not for the live workspace tree — that lives in the
   *  localStorage blob (`local`), and these are saved COPIES of dashboard setups. */
  screenLibrary?: ScreenLibraryEntry[]
  workspaceLibrary?: WorkspaceLibraryEntry[]
}

export async function exportWidgetDb(): Promise<WidgetDbDump> {
  if (isCloudMode()) return cloud.exportWidgetDb()
  const database = await db()
  const [widgets, logs, library, links, state, groups, usage, thumbnails, screenLibrary, workspaceLibrary] = await Promise.all([
    database.getAll(STORE),
    database.getAll(LOG_STORE),
    database.getAll(LIBRARY_STORE),
    database.getAll(LINK_STORE),
    database.getAll(STATE_STORE),
    database.getAll(GROUP_LIBRARY_STORE),
    database.getAll(USAGE_STORE),
    database.getAll(THUMBNAIL_STORE),
    database.getAll(SCREEN_LIBRARY_STORE),
    database.getAll(WORKSPACE_LIBRARY_STORE)
  ])
  return { widgets, logs, library, links, state, groups, usage, thumbnails, screenLibrary, workspaceLibrary }
}

/** Replace every store with the dump's records, in one transaction. */
export async function importWidgetDb(dump: Partial<WidgetDbDump>): Promise<void> {
  if (isCloudMode()) return cloud.importWidgetDb(dump)
  const database = await db()
  const tx = database.transaction([...ALL_STORES], 'readwrite')
  await Promise.all(ALL_STORES.map((s) => tx.objectStore(s).clear()))
  const put = (store: (typeof ALL_STORES)[number], rows?: unknown[]) =>
    (rows ?? []).map((r) => tx.objectStore(store).put(r))
  await Promise.all([
    ...put(STORE, dump.widgets),
    ...put(LOG_STORE, dump.logs),
    ...put(LIBRARY_STORE, dump.library),
    ...put(LINK_STORE, dump.links),
    ...put(STATE_STORE, dump.state),
    ...put(GROUP_LIBRARY_STORE, dump.groups),
    ...put(USAGE_STORE, dump.usage),
    ...put(THUMBNAIL_STORE, dump.thumbnails),
    ...put(SCREEN_LIBRARY_STORE, dump.screenLibrary),
    ...put(WORKSPACE_LIBRARY_STORE, dump.workspaceLibrary)
  ])
  await tx.done
}
