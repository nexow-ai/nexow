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
//    would be absurd); the read path caps instead. NOTICES are (rare enough that the
//    tombstones are nothing, and the row count shouldn't grow forever unseen).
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
import type { WidgetAttachment } from '~/widgets/db/attachmentDb'
import type { UsageEvent } from '~/account/usageDb'
import { buildNoticeEvent, MAX_NOTICE_EVENTS, type NoticeEvent, type NoticeInput } from '~/account/noticeEvent'
import type { TokenUsage } from '~/codegen/usage'
import { MAX_CHAT_MESSAGES, MAX_DRAFT_CHARS, MAX_LOGS, newId, pruneVersions } from '~/widgets/db/prune'
import { plainWidgetChat } from '~/widgets/db/plainChat'
import { applyLibraryHistoryPatch, type LibraryHistoryPatch } from '~/widgets/db/libraryMerge'
import { hashWidgetCode } from '~/widgets/db/codeHash'
import { newLineage, resolveCommitLineage, type WidgetLineage } from '~/widgets/lineage'
import type { PublicCommit } from '~/widgets/history'
import type { AddVersionProvenance, WidgetDataItem } from '~/widgets/db'
import { widgetChildId, widgetIdOfChild } from '~/sync/docTypes'
import { cacheEntries, cacheGet, cacheGetAll } from '~/sync/cache'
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
// Widget records — assembled from THREE collections
//
// 'widget'          the head: { widgetId, activeVersionId, meta? }
// 'widget-version'  one doc per version, id `<widgetId>:<versionId>`
// 'widget-chat'     one doc per message,  id `<widgetId>:<messageId>`
//
// See WIDGET_CHILD_SEP in docTypes for why. Callers never see this: getWidgetRecord
// assembles a normal WidgetRecord and the mutators decompose one, so the dual-backend
// contract (and every consumer) is unchanged. The IndexedDB driver deliberately stays
// monolithic — it has real transactions and no last-writer-wins, so it never had the
// problems this split solves.
// ---------------------------------------------------------------------------------

/** A version child doc. `widgetId` is denormalized so a doc is self-describing (needed
 *  by the bundle round-trip, which has no id parsing context). */
interface WidgetVersionDoc {
  widgetId: string
  version: WidgetVersion
}

/** A chat child doc. `seq` preserves thread ORDER without relying on doc-id sort: message
 *  ids are uuids, so ordering must be carried explicitly. */
interface WidgetChatDoc {
  widgetId: string
  seq: number
  message: WidgetChatMessage
}

/** Child docs of one widget, in stored order. Iterates a single collection bucket and
 *  prefix-matches; the buckets hold thousands of small entries at most, so this stays far
 *  cheaper than the whole-record re-upload the split replaced. */
function childEntries<T>(collection: 'widget-version' | 'widget-chat' | 'widget-data', widgetId: string): [string, T][] {
  const prefix = widgetChildId(widgetId, '')
  return cacheEntries<T>(collection).filter(([docId]) => docId.startsWith(prefix))
}

function versionsOf(widgetId: string): WidgetVersion[] {
  return childEntries<WidgetVersionDoc>('widget-version', widgetId)
    .map(([, d]) => d?.version)
    .filter((v): v is WidgetVersion => !!v)
    .sort((a, b) => a.createdAt - b.createdAt)
}

function chatOf(widgetId: string): WidgetChatMessage[] {
  // seq ties are REAL: two devices appending concurrently both compute "thread
  // length" as the next seq. The doc-id tiebreak makes the interleave deterministic,
  // so every device assembles the same order instead of falling back to cache
  // iteration order (which differs per device and made threads visibly disagree).
  return childEntries<WidgetChatDoc>('widget-chat', widgetId)
    .filter((e): e is [string, WidgetChatDoc] => !!e[1]?.message)
    .sort(([ida, a], [idb, b]) => a.seq - b.seq || (ida < idb ? -1 : ida > idb ? 1 : 0))
    .map(([, d]) => d.message)
}

/**
 * The head, plus whatever the LEGACY inline fields still hold.
 *
 * Pre-split rows carry `versions`/`chat` inline on the head. They are read here and only
 * migrated when the widget is next written (see decomposeLegacy), so no bulk rewrite is
 * needed and an old client writing an inline row remains readable.
 */
function assembleRecord(widgetId: string): WidgetRecord | undefined {
  const head = cacheGet<WidgetRecord>('widget', widgetId)
  const versions = versionsOf(widgetId)
  const chat = chatOf(widgetId)
  if (!head && !versions.length && !chat.length) return undefined

  // Child docs win when present; fall back to the legacy inline arrays.
  const mergedVersions = versions.length ? versions : (head?.versions ?? [])
  const mergedChat = chat.length ? chat : (head?.chat ?? [])
  /**
   * The active pointer lives on the head, so a widget whose head is MISSING or stale while
   * its version docs are present had no active version at all — and a widget with no active
   * version renders as an empty box, indistinguishable from one that was never built.
   *
   * That is not hypothetical: the three collections flush on different tiers (400ms for
   * versions, 1000ms for the head), so a second device routinely holds versions before the
   * head that points at one, and a head write lost to a dead tab strands the condition
   * permanently. Falling back to the newest version is the same answer the head would have
   * carried — versions are append-only and the newest IS the head of the chain — so this
   * shows the code that exists instead of hiding it behind a bookkeeping row.
   */
  const activeVersionId =
    head?.activeVersionId && mergedVersions.some((v) => v.id === head.activeVersionId)
      ? head.activeVersionId
      : (mergedVersions[mergedVersions.length - 1]?.id ?? null)
  return {
    ...(head ?? { widgetId, versions: [], activeVersionId: null }),
    widgetId,
    versions: mergedVersions,
    activeVersionId,
    ...(mergedChat.length ? { chat: mergedChat } : {})
  }
}

/** The head with its legacy inline payload stripped — what we write once a widget's
 *  versions/chat live in child docs. */
function headOnly(rec: WidgetRecord): WidgetRecord {
  const head = { ...clone(rec) }
  delete (head as { versions?: unknown }).versions
  delete (head as { chat?: unknown }).chat
  return { ...head, widgetId: rec.widgetId, versions: [], activeVersionId: rec.activeVersionId }
}

/** Enqueue a version child doc. */
function putVersionDoc(widgetId: string, version: WidgetVersion): void {
  enqueueDoc('widget-version', widgetChildId(widgetId, version.id), {
    widgetId,
    version: clone(version)
  } satisfies WidgetVersionDoc)
}

/** Enqueue a chat child doc. */
function putChatDoc(widgetId: string, message: WidgetChatMessage, seq: number): void {
  enqueueDoc('widget-chat', widgetChildId(widgetId, message.id), {
    widgetId,
    seq,
    message: clone(message)
  } satisfies WidgetChatDoc)
}

/**
 * If a widget's head still carries inline versions/chat (a pre-split row), fan them out
 * into child docs and clear the inline copies. Idempotent, and the ONLY migration path —
 * lazy, on first write, so nothing has to sweep the account.
 */
function decomposeLegacy(widgetId: string): void {
  const head = cacheGet<WidgetRecord>('widget', widgetId)
  if (!head) return
  const inlineVersions = head.versions ?? []
  const inlineChat = head.chat ?? []
  if (!inlineVersions.length && !inlineChat.length) return
  // Only migrate fields that don't already have child docs, so a partially-migrated
  // widget converges instead of resurrecting superseded content.
  if (inlineVersions.length && !childEntries('widget-version', widgetId).length) {
    for (const v of inlineVersions) putVersionDoc(widgetId, v)
  }
  if (inlineChat.length && !childEntries('widget-chat', widgetId).length) {
    inlineChat.forEach((m, i) => putChatDoc(widgetId, m, i))
  }
  enqueueDoc('widget', widgetId, headOnly({ ...head, widgetId }))
}

/** Every widget id the cache knows about — from the heads, plus any child doc whose head
 *  is missing (a torn write must not hide a widget's history from a backup). */
function allWidgetIds(): string[] {
  const ids = new Set<string>()
  for (const [docId] of cacheEntries('widget')) ids.add(docId)
  for (const c of ['widget-version', 'widget-chat'] as const) {
    for (const [docId] of cacheEntries(c)) {
      const owner = widgetIdOfChild(docId)
      if (owner) ids.add(owner)
    }
  }
  return [...ids]
}

export async function getWidgetRecord(widgetId: string): Promise<WidgetRecord | undefined> {
  return clone(assembleRecord(widgetId))
}

/** Every widget id this account has a record for — see the IndexedDB twin for why. */
export async function getAllWidgetIds(): Promise<string[]> {
  return allWidgetIds()
}

export async function getActiveVersion(widgetId: string): Promise<WidgetVersion | null> {
  const rec = assembleRecord(widgetId)
  if (!rec || !rec.activeVersionId) return null
  return clone(rec.versions.find((v) => v.id === rec.activeVersionId) ?? null)
}

export async function addVersion(
  widgetId: string,
  input: {
    prompt: string
    code: string
    parentId?: string
    usage?: TokenUsage
    provenance?: AddVersionProvenance
  }
): Promise<WidgetVersion> {
  const version: WidgetVersion = {
    id: newId(),
    prompt: input.prompt,
    code: input.code,
    createdAt: Date.now(),
    parentId: input.parentId,
    usage: input.usage,
    // Stamped at commit time and never rewritten; the hash always describes the stored code.
    provenance: {
      origin: 'ai',
      ...input.provenance,
      codeHash: hashWidgetCode(input.code)
    }
  }
  decomposeLegacy(widgetId)
  // Resolved BEFORE the version doc is written: resolveCommitLineage stamps
  // `provenance.fork` on the version when this commit forks someone else's widget,
  // and the doc has to carry that mark. Same helper as the IndexedDB writer, so both
  // stacks agree on what a fork is.
  const lineage = resolveCommitLineage(assembleRecord(widgetId), version, newId)
  // ONE new doc for the version — no other version is rewritten, so a concurrent append
  // from a peer or the build sweep lands alongside it instead of overwriting it. This is
  // the whole point of the split: `versions` is an append-only list and per-doc LWW is the
  // wrong merge for one.
  putVersionDoc(widgetId, version)
  // The head carries only the active pointer (+ meta + lineage), so it stays tiny.
  // Spread what is there: fields not enumerated here must survive.
  const head = cacheGet<WidgetRecord>('widget', widgetId)
  enqueueDoc('widget', widgetId, {
    ...(head ? headOnly({ ...head, widgetId }) : { widgetId, versions: [], activeVersionId: null }),
    widgetId,
    versions: [],
    activeVersionId: version.id,
    lineage
  } satisfies WidgetRecord)
  return version
}

export async function updateVersionCode(widgetId: string, versionId: string, code: string): Promise<void> {
  decomposeLegacy(widgetId)
  const docId = widgetChildId(widgetId, versionId)
  const existing = cacheGet<WidgetVersionDoc>('widget-version', docId)
  if (!existing?.version) return
  // Rewrites ONLY this version's doc. (Whether a committed version should be mutable at
  // all is a separate question — see useWidgetVersions, which now supersedes instead.)
  enqueueDoc('widget-version', docId, {
    ...clone(existing),
    version: { ...clone(existing.version), code }
  } satisfies WidgetVersionDoc)
}

export async function setActiveVersion(widgetId: string, versionId: string): Promise<void> {
  decomposeLegacy(widgetId)
  const rec = assembleRecord(widgetId)
  if (!rec || !rec.versions.some((v) => v.id === versionId)) return
  enqueueDoc('widget', widgetId, { ...headOnly(rec), activeVersionId: versionId })
}

export async function setWidgetChat(widgetId: string, chat: WidgetChatMessage[], opts?: { replace?: boolean }): Promise<void> {
  decomposeLegacy(widgetId)
  const trimmed = chat.length > MAX_CHAT_MESSAGES ? chat.slice(chat.length - MAX_CHAT_MESSAGES) : chat
  // Sanitize with the SAME whitelist the IndexedDB driver uses. This path previously
  // stored whatever it was handed, so the two backends disagreed about what a durable
  // thread contains — cloud kept in-flight transients (`pending`, `pendingSince`) that
  // local dropped, on the backend that is actually the signed-in default.
  const persisted = plainWidgetChat(trimmed)

  // DIFF against the stored thread and write only what changed. The caller hands us the
  // whole thread (that is its API), but turning that into a whole-thread overwrite is what
  // let two devices delete each other's turns. Per-message docs mean device A adding m3 and
  // device B adding m4 touch different rows and both survive.
  const before = new Map(childEntries<WidgetChatDoc>('widget-chat', widgetId))
  const keep = new Set<string>()

  /**
   * Where a message sits in the thread.
   *
   * Using the caller's array index looks obvious and is wrong on a MERGE, because the
   * caller's array is only as long as what THIS tab has seen. A device holding a stale
   * copy of a five-turn thread ([m1, m2]) that appends a turn would stamp the new one
   * seq 2 — colliding with the m3 it never saw — and every device would then assemble
   * the new turn spliced into the middle of a conversation it came after. The turn was
   * never lost, but the transcript stopped being the conversation that happened.
   *
   * So on a merge, a message ALREADY stored keeps the seq it was stored with (its place
   * is settled and re-deriving it from a partial view can only corrupt it), and a genuinely
   * new one is appended past every seq on record. A replace is the one case where the
   * caller's array really is the whole thread by definition — reset, edit, retry,
   * Stop-retract — so there the index is authoritative.
   */
  let nextSeq = 0
  for (const [, doc] of before) nextSeq = Math.max(nextSeq, (doc?.seq ?? 0) + 1)
  persisted.forEach((message, index) => {
    const docId = widgetChildId(widgetId, message.id)
    keep.add(docId)
    const prev = before.get(docId)
    const seq = opts?.replace ? index : (prev?.seq ?? nextSeq++)
    // Unchanged message at an unchanged position → no write at all.
    if (prev && prev.seq === seq && JSON.stringify(prev.message) === JSON.stringify(message)) return
    putChatDoc(widgetId, message, seq)
  })
  if (opts?.replace) {
    // Messages the caller DELIBERATELY dropped (reset, editLastPrompt, retry, Stop
    // retracting a turn) are tombstoned — otherwise they'd reappear on next assemble.
    for (const docId of before.keys()) {
      if (!keep.has(docId)) enqueueDoc('widget-chat', docId, null)
    }
  } else {
    // MERGE (the default): a stored message absent from the caller's thread is NOT
    // deletion intent — it is usually a turn another device (or the build sweep)
    // appended while this tab's copy was stale, e.g. blocked from reconciling behind
    // a local mid-generation persist. Tombstoning those here silently destroyed
    // remote turns; leaving them lets the next assemble interleave both sides by
    // (seq, id). Only the bounded cap still prunes, oldest first — cap semantics are
    // deletion intent by definition.
    const total = before.size + [...keep].filter((id) => !before.has(id)).length
    if (total > MAX_CHAT_MESSAGES) {
      const overflow = [...before.entries()]
        .filter((e): e is [string, WidgetChatDoc] => !!e[1] && !keep.has(e[0]))
        .sort(([ida, a], [idb, b]) => a.seq - b.seq || (ida < idb ? -1 : ida > idb ? 1 : 0))
        .slice(0, total - MAX_CHAT_MESSAGES)
      for (const [docId] of overflow) enqueueDoc('widget-chat', docId, null)
    }
  }

  // Materialize a head so a chat-only widget (a conversation before its first build) is a
  // real, assemblable record — the durability-from-first-input guarantee.
  if (!cacheGet<WidgetRecord>('widget', widgetId)) {
    enqueueDoc('widget', widgetId, { widgetId, versions: [], activeVersionId: null } satisfies WidgetRecord)
  }
}

/** Replace the venue ids this widget's runtime has requested. Head-only. */
export async function setWidgetVenues(widgetId: string, venues: string[]): Promise<void> {
  decomposeLegacy(widgetId)
  const head = cacheGet<WidgetRecord>('widget', widgetId)
  const list = [...new Set(venues)].slice(0, 24)
  enqueueDoc('widget', widgetId, {
    ...(head ? headOnly({ ...head, widgetId }) : { widgetId, versions: [], activeVersionId: null }),
    venues: list.length ? list : undefined
  } satisfies WidgetRecord)
}

/** Store (or clear) the unsent composer text. Head-only, so it costs one small doc. */
export async function setWidgetDraft(widgetId: string, draft: string): Promise<void> {
  decomposeLegacy(widgetId)
  const head = cacheGet<WidgetRecord>('widget', widgetId)
  const text = draft.slice(0, MAX_DRAFT_CHARS)
  enqueueDoc('widget', widgetId, {
    ...(head ? headOnly({ ...head, widgetId }) : { widgetId, versions: [], activeVersionId: null }),
    draft: text || undefined
  } satisfies WidgetRecord)
}

export async function setWidgetMeta(widgetId: string, meta: WidgetMeta): Promise<void> {
  decomposeLegacy(widgetId)
  const head = cacheGet<WidgetRecord>('widget', widgetId)
  enqueueDoc('widget', widgetId, {
    ...(head ? headOnly({ ...head, widgetId }) : { widgetId, versions: [], activeVersionId: null }),
    meta: clone(meta)
  } satisfies WidgetRecord)
}

export async function deleteWidgetRecord(widgetId: string): Promise<void> {
  const record = assembleRecord(widgetId)
  // Tombstone the whole cascade together — the queue drains in one upsert batch, so
  // the removal applies atomically (mirrors the original single IDB transaction).
  // The child docs MUST be tombstoned individually: a deleted head alone would leave
  // orphaned version/chat rows that the next assemble would resurrect the widget from.
  enqueueDoc('widget', widgetId, null)
  for (const [docId] of childEntries('widget-version', widgetId)) enqueueDoc('widget-version', docId, null)
  for (const [docId] of childEntries('widget-chat', widgetId)) enqueueDoc('widget-chat', docId, null)
  for (const [docId] of childEntries('widget-data', widgetId)) enqueueDoc('widget-data', docId, null)
  enqueueDoc('state', widgetId, null)
  enqueueDoc('thumbnail', widgetId, null)
  if (record) for (const v of record.versions) _logs.delete(v.id)
  for (const link of linksTouching(widgetId)) enqueueDoc('link', link.id, null)
  for (const attachment of attachmentsTouching(widgetId)) enqueueDoc('attachment', attachment.id, null)
}

/** Write a full WidgetRecord as head + child docs (the decomposed form). Used by the
 *  paths that materialise a record wholesale: copy/deploy, recycle restore, import. */
function writeRecord(rec: WidgetRecord): void {
  enqueueDoc('widget', rec.widgetId, headOnly(rec))
  for (const v of rec.versions) putVersionDoc(rec.widgetId, v)
  ;(rec.chat ?? []).forEach((m, i) => putChatDoc(rec.widgetId, m, i))
}

export async function createWidgetRecord(
  newWidgetId: string,
  versions: WidgetVersion[],
  activeVersionId: string | null,
  meta?: WidgetMeta,
  /** The source's lineage — see the IndexedDB twin. A copy keeps the widget's
   *  identity even though its widgetId and version ids are re-minted. */
  lineage?: WidgetLineage,
  /** Commits that predate this copy — metadata only (see ~/widgets/history). */
  ancestry?: PublicCommit[],
  origin?: AssetOrigin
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
  // source's conversation, but `meta` describes the code (which IS copied) and
  // `origin` describes where the code came from.
  writeRecord({
    widgetId: newWidgetId,
    versions: cloned,
    activeVersionId: activeVersionId ? (idMap.get(activeVersionId) ?? null) : null,
    ...(meta ? { meta: clone(meta) } : {}),
    lineage: lineage
      ? clone(lineage)
      : newLineage(newId(), cloned[0]?.createdAt ?? Date.now(), {
          authorId: cloned[0]?.provenance?.authorId,
          authorUsername: cloned[0]?.provenance?.authorUsername
        }),
    ...(ancestry?.length ? { ancestry: clone(ancestry) } : {}),
    ...(origin ? { origin: clone(origin) } : {})
  })
}

export async function snapshotWidgetForRecycle(widgetId: string): Promise<RecycledWidget | null> {
  const record = assembleRecord(widgetId)
  if (!record) return null
  const state = cacheGet<WidgetStateRecord>('state', widgetId)
  return {
    record: clone(record),
    state: clone(state?.state ?? {}),
    links: clone(linksTouching(widgetId)),
    attachments: clone(attachmentsTouching(widgetId))
  }
}

export async function restoreWidgetFromRecycle(snap: RecycledWidget): Promise<void> {
  writeRecord(clone(snap.record))
  enqueueDoc('state', snap.record.widgetId, { widgetId: snap.record.widgetId, state: snap.state })
  for (const l of snap.links as Link[]) if (l?.id) enqueueDoc('link', l.id, l)
  for (const a of (snap.attachments ?? []) as WidgetAttachment[]) if (a?.id) enqueueDoc('attachment', a.id, a)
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
// Durable per-widget key/value items (ctx.store) — one doc per key, so items
// authored on two devices merge instead of last-write-wins over one blob.
// ---------------------------------------------------------------------------------

export async function listWidgetData(widgetId: string): Promise<WidgetDataItem[]> {
  return childEntries<WidgetDataItem>('widget-data', widgetId)
    .map(([, d]) => d)
    .filter((d): d is WidgetDataItem => !!d && typeof d.key === 'string')
    .sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0))
    .map((d) => clone(d))
}

export async function getWidgetDataItem(widgetId: string, key: string): Promise<WidgetDataItem | null> {
  const doc = cacheGet<WidgetDataItem>('widget-data', widgetChildId(widgetId, key))
  return doc && typeof doc.key === 'string' ? clone(doc) : null
}

export async function putWidgetDataItem(item: WidgetDataItem): Promise<void> {
  enqueueDoc('widget-data', widgetChildId(item.widgetId, item.key), clone(item))
}

export async function deleteWidgetDataItem(widgetId: string, key: string): Promise<void> {
  enqueueDoc('widget-data', widgetChildId(widgetId, key), null)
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
  /** Identity + inherited commits — see the IndexedDB twin. */
  lineage?: WidgetLineage
  ancestry?: PublicCommit[]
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
    ...(input.chat?.length ? { chat: clone(input.chat) } : {}),
    ...(input.lineage ? { lineage: clone(input.lineage) } : {}),
    ...(input.ancestry?.length ? { ancestry: clone(input.ancestry) } : {})
  }
  enqueueDoc('library', entry.id, entry)
  return entry
}

export async function stampLibraryEntryOrigin(id: string, origin: AssetOrigin): Promise<void> {
  const entry = cacheGet<LibraryEntry>('library', id)
  if (!entry) return
  enqueueDoc('library', id, { ...clone(entry), origin: clone(origin), updatedAt: Date.now() })
}

/** Fold a widget's history into an existing entry — see the IndexedDB twin for why a
 *  dedupe must merge rather than discard. The decision logic is shared, so both backends
 *  agree about what "already recorded" means. */
export async function mergeLibraryEntryHistory(id: string, patch: LibraryHistoryPatch): Promise<void> {
  const entry = cacheGet<LibraryEntry>('library', id)
  if (!entry) return
  const merged = applyLibraryHistoryPatch(clone(entry), clone(patch))
  if (!merged) return
  enqueueDoc('library', id, merged)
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
// Widget Attachments (declared Connection/Bot/Agent wiring, no glue code)
// ---------------------------------------------------------------------------------

function attachmentsTouching(widgetId: string): WidgetAttachment[] {
  return cacheGetAll<WidgetAttachment>('attachment').filter((a) => a.widgetId === widgetId)
}

export async function getAllAttachments(): Promise<WidgetAttachment[]> {
  return clone(cacheGetAll<WidgetAttachment>('attachment')).sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function getAttachmentsForWidget(widgetId: string): Promise<WidgetAttachment[]> {
  return clone(attachmentsTouching(widgetId)).sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function addAttachment(input: {
  widgetId: string
  kind: WidgetAttachment['kind']
  targetId: string
  label: string
}): Promise<WidgetAttachment> {
  const now = Date.now()
  const attachment: WidgetAttachment = {
    id: newId(),
    widgetId: input.widgetId,
    kind: input.kind,
    targetId: input.targetId,
    label: input.label,
    enabled: true,
    createdAt: now,
    updatedAt: now
  }
  enqueueDoc('attachment', attachment.id, attachment)
  return attachment
}

export async function setAttachmentEnabled(id: string, enabled: boolean): Promise<void> {
  const existing = cacheGet<WidgetAttachment>('attachment', id)
  if (!existing) return
  enqueueDoc('attachment', id, { ...clone(existing), enabled, updatedAt: Date.now() })
}

export async function renameAttachment(id: string, label: string): Promise<void> {
  const existing = cacheGet<WidgetAttachment>('attachment', id)
  if (!existing) return
  enqueueDoc('attachment', id, { ...clone(existing), label, updatedAt: Date.now() })
}

export async function deleteAttachment(id: string): Promise<void> {
  enqueueDoc('attachment', id, null)
}

export async function deleteAttachmentsForWidget(widgetId: string): Promise<void> {
  for (const attachment of attachmentsTouching(widgetId)) enqueueDoc('attachment', attachment.id, null)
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
// Platform notices
// ---------------------------------------------------------------------------------

export async function addNoticeEvent(input: NoticeInput): Promise<NoticeEvent> {
  const event = buildNoticeEvent(input, newId(), Date.now())
  enqueueDoc('notice', event.id, event)
  // Cap on WRITE here, unlike usage: notices are rare enough that tombstoning the
  // overflow costs nothing, and the account's row count should not grow forever just
  // because the read path hides the tail.
  const all = cacheGetAll<NoticeEvent>('notice')
  if (all.length > MAX_NOTICE_EVENTS) {
    const oldestFirst = [...all].sort((a, b) => a.at - b.at)
    for (const e of oldestFirst.slice(0, all.length - MAX_NOTICE_EVENTS)) {
      enqueueDoc('notice', e.id, null)
    }
  }
  return event
}

export async function putNoticeEvents(events: NoticeEvent[]): Promise<void> {
  for (const e of events) enqueueDoc('notice', e.id, e)
}

export async function getNoticeEvents(limit?: number): Promise<NoticeEvent[]> {
  const events = clone(cacheGetAll<NoticeEvent>('notice')).sort((a, b) => b.at - a.at)
  const cap = Math.min(limit ?? MAX_NOTICE_EVENTS, MAX_NOTICE_EVENTS)
  return events.length > cap ? events.slice(0, cap) : events
}

export async function clearNoticeEvents(): Promise<void> {
  for (const e of cacheGetAll<NoticeEvent>('notice')) enqueueDoc('notice', e.id, null)
}

// ---------------------------------------------------------------------------------
// Whole-store dump/replace — manual backup export/import while in cloud mode
// ---------------------------------------------------------------------------------

export async function exportWidgetDb(): Promise<WidgetDbDump> {
  return {
    // ASSEMBLED records, not raw heads: a bundle is the portable, backend-independent
    // shape (it restores into IndexedDB too), so the split must not leak into it. Every
    // widget the account knows about is enumerated from the heads AND from any child docs
    // whose head is missing, so a torn write can never silently drop a widget's history.
    widgets: allWidgetIds().map((id) => clone(assembleRecord(id))).filter((r): r is WidgetRecord => !!r),
    logs: [...(_logs.entries() ?? [])].map(([versionId, entries]) => ({ versionId, entries: clone(entries) })),
    library: clone(cacheGetAll<LibraryEntry>('library')),
    links: clone(cacheGetAll<Link>('link')),
    attachments: clone(cacheGetAll<WidgetAttachment>('attachment')),
    state: clone(cacheGetAll<WidgetStateRecord>('state')),
    data: clone(cacheGetAll<WidgetDataItem>('widget-data')),
    groups: clone(cacheGetAll<GroupLibraryEntry>('group')),
    usage: clone(cacheGetAll<UsageEvent>('usage')),
    thumbnails: clone(cacheGetAll<WidgetThumbnail>('thumbnail')),
    screenLibrary: clone(cacheGetAll<ScreenLibraryEntry>('screen-lib')),
    workspaceLibrary: clone(cacheGetAll<WorkspaceLibraryEntry>('workspace-lib')),
    notices: clone(cacheGetAll<NoticeEvent>('notice'))
  }
}

/** Replace-semantics import (restoring a backup file INTO the cloud account):
 *  tombstone every doc the dump doesn't contain, upsert everything it does. */
export async function importWidgetDb(dump: Partial<WidgetDbDump>): Promise<void> {
  const replace = (
    collection: 'library' | 'link' | 'attachment' | 'state' | 'widget-data' | 'group' | 'usage' | 'notice' | 'thumbnail' | 'screen-lib' | 'workspace-lib',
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
    if (collection === 'widget-data') {
      const { widgetId, key } = record as Partial<WidgetDataItem>
      return typeof widgetId === 'string' && typeof key === 'string' ? widgetChildId(widgetId, key) : null
    }
    const field = collection === 'state' ? 'widgetId' : 'id'
    const v = record?.[field]
    return typeof v === 'string' ? v : null
  }
  const byId = (rows: unknown[] | undefined, field: 'id' | 'widgetId') =>
    (rows ?? [])
      .map((r) => ({ id: (r as Record<string, unknown>)?.[field] as string, data: r }))
      .filter((r) => typeof r.id === 'string' && r.id)

  // Widgets are imported through the DECOMPOSED writer, and their child docs are
  // replace-swept separately: a bundle carries assembled records, so importing one must
  // tombstone the child docs of widgets the dump omits (and stale versions/messages of the
  // widgets it includes), or the next assemble would resurrect them.
  {
    const incoming = new Map<string, WidgetRecord>()
    for (const r of dump.widgets ?? []) {
      if (typeof r?.widgetId === 'string' && r.widgetId) incoming.set(r.widgetId, r)
    }
    for (const id of allWidgetIds()) {
      if (!incoming.has(id)) {
        enqueueDoc('widget', id, null)
        for (const [docId] of childEntries('widget-version', id)) enqueueDoc('widget-version', docId, null)
        for (const [docId] of childEntries('widget-chat', id)) enqueueDoc('widget-chat', docId, null)
      }
    }
    for (const [id, rec] of incoming) {
      const keepV = new Set((rec.versions ?? []).map((v) => widgetChildId(id, v.id)))
      const keepC = new Set((rec.chat ?? []).map((m) => widgetChildId(id, m.id)))
      for (const [docId] of childEntries('widget-version', id)) {
        if (!keepV.has(docId)) enqueueDoc('widget-version', docId, null)
      }
      for (const [docId] of childEntries('widget-chat', id)) {
        if (!keepC.has(docId)) enqueueDoc('widget-chat', docId, null)
      }
      writeRecord(clone(rec))
    }
  }
  replace('library', byId(dump.library, 'id'))
  replace('link', byId(dump.links, 'id'))
  replace('attachment', byId(dump.attachments, 'id'))
  replace('state', byId(dump.state, 'widgetId'))
  replace('widget-data', (dump.data ?? [])
    .map((d): { id: string; data: unknown } | null => {
      const item = d as Partial<WidgetDataItem>
      return typeof item?.widgetId === 'string' && typeof item?.key === 'string'
        ? { id: widgetChildId(item.widgetId, item.key), data: d }
        : null
    })
    .filter((r): r is { id: string; data: unknown } => !!r))
  replace('group', byId(dump.groups, 'id'))
  replace('usage', byId(dump.usage, 'id'))
  replace('notice', byId(dump.notices, 'id'))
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
