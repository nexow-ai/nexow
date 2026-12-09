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
  LibraryEntryOrganisation,
  RecycledWidget,
  ScreenLibraryEntry,
  ScreenResumeSource,
  WidgetDbDump,
  WidgetChatMessage,
  WidgetLogEntry,
  WidgetMeta,
  WidgetRecord,
  WidgetRuntimeData,
  WidgetStateRecord,
  WidgetThumbnail,
  WidgetVersion,
  WorkspaceLibraryEntry,
  AddVersionInput,
  WidgetDataItem
} from '~/widgets/db'
import type { AssetOrigin, ScreenPayload } from '~/marketplace/assetTypes'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import { normalizeWidgetAppState, type WidgetAppState } from '~/widgets/apps/record'
import { collectWidgetIcons, type WidgetIconSpec } from '~/widgets/widgetIcon'
import type { WidgetPwaIdentity } from '~/widgets/pwa/identity'
import type { Link, LinkVersion } from '~/widgets/db/linkDb'
import type { WidgetAttachment } from '~/widgets/db/attachmentDb'
import type { UsageEvent } from '~/account/usageDb'
import { buildNoticeEvent, MAX_NOTICE_EVENTS, type NoticeEvent, type NoticeInput } from '~/account/noticeEvent'
import { MAX_DRAFT_CHARS, MAX_LOGS, newId, pruneVersions } from '~/widgets/db/prune'
import { MAX_WIDGET_DATA_CALLS, type WidgetDataCall } from '~/widgets/dataSignature'
import { applyLibraryHistoryPatch, applyLibraryOrganisation, applyLibraryRefresh, reboundLibraryEntry, type LibraryHistoryPatch } from '~/widgets/db/libraryMerge'
import { hashWidgetFiles } from '~/widgets/db/codeHash'
import { commitFields, versionFiles } from '~/widgets/files'
import { newLineage, resolveCommitLineage, type WidgetLineage } from '~/widgets/lineage'
import { ancestryAfterPrune, type PublicCommit } from '~/widgets/history'
import { cloneVersionsForCopy } from '~/widgets/commit'
import { commitIdOf, publicCommitIdOf } from '~/widgets/commitId'
import type { WidgetIconPending } from '~/widgets/iconChoice'
import type { WidgetRepoLink } from '~/widgets/repo/types'
import { titledMeta, withAuthorCategory, withKeptTitle } from '~/widgets/db/meta'
import { widgetChildId } from '~/sync/docTypes'
import { cacheChildEntries, cacheChildOwners, cacheEntries, cacheGet, cacheGetAll } from '~/sync/cache'
import { enqueueDoc, enqueueHeadPatch } from '~/sync/outbox'
import { whenDeferredHydrated } from '~/sync/hydrationGate'
import { ensureAllResident, ensureResident, markResident } from '~/sync/residency'
import { clone, widgetCodec, type DocStore, type WidgetVersionDoc } from '~/sync/docStore'
import { beginWidgetDataOperation } from '~/widgets/db/operationScope'
import { readWidgetRuntimeSnapshot } from '~/widgets/mobilePersistence/snapshot'
import type { WidgetDataArchiveBinding } from '~/widgets/dataCollab/archiveBinding'

// The ACCOUNT's doc store: the in-memory cache reads, the outbox writes. The same
// codec runs over a live shared screen's projection (see ~/sync/collabDb) — which
// is why the widget-record assembly lives in ~/sync/docStore rather than here.
const accountStore: DocStore = {
  get: cacheGet,
  entries: cacheEntries,
  put: enqueueDoc,
  // Create-if-missing, never replace: the blank head a chat-only widget starts with must not
  // overwrite the real one when this device has not pulled it yet.
  ensure: (collection, docId, initial) =>
    enqueueHeadPatch(collection, docId, { set: { widgetId: docId }, unset: [], create: initial as Record<string, unknown> }),
  // The cache keeps an owner index for the child collections; handing the codec these
  // keeps a widget read off the whole-bucket scan (see ~/sync/cache).
  childEntries: cacheChildEntries,
  childOwners: cacheChildOwners
}

const codec = widgetCodec(accountStore)
const {
  childEntries,
  assembleRecord,
  headOnly,
  putVersionDoc,
  putChatDoc,
  decomposeLegacy,
  allWidgetIds,
  activeVersionOf
} = codec

/**
 * Before anything reads or rewrites a widget's version/chat/data docs: they live on the
 * server until a widget is first touched (see ~/sync/residency). Head-only writers pass
 * through `prep(id)` too — decomposeLegacy reads the children only when the head still
 * carries pre-split inline copies, so only then is the load worth its round trip.
 */
async function prep(widgetId: string, children = false): Promise<void> {
  const head = cacheGet<WidgetRecord>('widget', widgetId)
  if (children || head?.versions?.length || head?.chat?.length) await ensureResident(widgetId)
  decomposeLegacy(widgetId)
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

export async function getWidgetRecord(widgetId: string): Promise<WidgetRecord | undefined> {
  await ensureResident(widgetId)
  return clone(assembleRecord(widgetId))
}

/** Every widget id this account has a record for — see the IndexedDB twin for why. */
export async function getAllWidgetIds(): Promise<string[]> {
  return allWidgetIds()
}

/** Every chosen icon — see the IndexedDB twin. Heads are small and already cached, so
 *  this never assembles a record. */
export async function getAllWidgetIcons(): Promise<Record<string, string>> {
  // Keyed by doc id, not by the payload's own `widgetId`: the doc id IS the widget id,
  // and a head written by another client is not obliged to repeat it.
  const heads = cacheEntries<WidgetRecord | null>('widget').map(([id, h]) => ({ id, icon: h?.icon }))
  const entries = cacheEntries<LibraryEntry | null>('library').map(([id, e]) => ({ id, icon: e?.icon }))
  return { ...collectWidgetIcons(heads), ...collectWidgetIcons(entries) }
}

/** Undrawn icon choices of widgets with no uploaded icon — see db.getAllPendingIcons. */
export async function getAllPendingIcons(): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {}
  for (const [id, head] of cacheEntries<WidgetRecord | null>('widget')) {
    if (head?.iconPending && !head.icon) out[id] = head.iconPending
  }
  return out
}

export async function getActiveVersion(widgetId: string): Promise<WidgetVersion | null> {
  // Deliberately NOT assembleRecord: this is the mount path's read, and building a
  // widget's whole version history AND chat thread just to pick one version is what
  // made a screenful of widgets cost O(everything the account has ever generated).
  // activeVersionOf keeps assembleRecord for the cases that need it (a missing or
  // stale head, a legacy inline row), so the answer is identical either way.
  await ensureResident(widgetId)
  return clone(activeVersionOf(widgetId) ?? null)
}

/**
 * Field-level head write (see HeadPatch in ~/sync/outbox). Every head writer goes through
 * here: re-uploading the WHOLE head from this device's cache let a stale copy overwrite the
 * active-version pointer, title and lineage another device had just written, which is how
 * widgets came up empty or "lost" edits across devices. A patch names only what changed.
 *
 * `create` = the row may be created if the server has none (a widget's first write);
 * without it a patch never creates or resurrects anything.
 */
function patchHead(widgetId: string, changes: Partial<Record<keyof WidgetRecord, unknown>>, create = false): void {
  const set: Record<string, unknown> = {}
  const unset: string[] = []
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) unset.push(key)
    else set[key] = value
  }
  enqueueHeadPatch('widget', widgetId, {
    set,
    unset,
    ...(create ? { create: { widgetId, versions: [], activeVersionId: null } } : {})
  })
}

export async function addVersion(
  widgetId: string,
  input: AddVersionInput
): Promise<WidgetVersion> {
  // Same helper as the IndexedDB writer: the three drivers must produce byte-identical
  // versions, or a widget's content hash would depend on which backend committed it.
  const stored = commitFields(input)
  const version: WidgetVersion = {
    id: newId(),
    prompt: input.prompt,
    ...stored,
    createdAt: Date.now(),
    parentId: input.parentId,
    usage: input.usage,
    // Stamped at commit time and never rewritten; the hash always describes the stored code.
    provenance: {
      origin: 'ai',
      ...input.provenance,
      codeHash: hashWidgetFiles(versionFiles(stored))
    }
  }
  await prep(widgetId, true)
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
  // The head takes only the active pointer and lineage, as a patch: whatever else it holds
  // (meta, icon, app state...) is another device's to change, and must survive this commit.
  patchHead(widgetId, { activeVersionId: version.id, lineage: clone(lineage) }, true)
  return version
}

export async function updateVersionCode(widgetId: string, versionId: string, code: string): Promise<void> {
  await prep(widgetId, true)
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
  await prep(widgetId, true)
  const rec = assembleRecord(widgetId)
  if (!rec || !rec.versions.some((v) => v.id === versionId)) return
  patchHead(widgetId, { activeVersionId: versionId })
}

export async function setWidgetChat(
  widgetId: string,
  chat: WidgetChatMessage[],
  opts?: { replace?: boolean }
): Promise<void> {
  await prep(widgetId, true)
  codec.setChat(widgetId, chat, opts)
}

/** Replace the venue ids this widget's runtime has requested. Head-only. */
export async function setWidgetVenues(widgetId: string, venues: string[]): Promise<void> {
  await prep(widgetId)
  const list = [...new Set(venues)].slice(0, 24)
  patchHead(widgetId, { venues: list.length ? list : undefined }, true)
}

/** Replace the recorded ctx.data calls (see WidgetRecord.dataCalls). Head-only. */
export async function setWidgetDataCalls(widgetId: string, calls: WidgetDataCall[]): Promise<void> {
  await prep(widgetId)
  const list = calls.slice(0, MAX_WIDGET_DATA_CALLS)
  patchHead(widgetId, { dataCalls: list.length ? list : undefined }, true)
}

/** Replace the widget's declared API spec. Head-only, like dataCalls. */
export async function setWidgetApiSpec(widgetId: string, spec: WidgetApiSpec | null): Promise<void> {
  await prep(widgetId)
  patchHead(widgetId, { api: spec && spec.controllers?.length ? spec : undefined }, true)
}

/** Replace (or clear) this copy's app state — see WidgetRecord.app. Head-only. */
export async function setWidgetApp(widgetId: string, state: WidgetAppState | null): Promise<void> {
  await prep(widgetId)
  patchHead(widgetId, { app: normalizeWidgetAppState(state) ?? undefined }, true)
}

/** Replace (or clear) this widget's installed-app identity — see WidgetRecord.pwa. Head-only. */
export async function setWidgetPwa(widgetId: string, identity: WidgetPwaIdentity | null): Promise<void> {
  await prep(widgetId)
  if (!cacheGet<WidgetRecord>('widget', widgetId)) return
  patchHead(widgetId, { pwa: identity ?? undefined })
}

/** Grant (or revoke) the auto-trade consent — see WidgetRecord.autoTrade. Head-only. */
export async function setWidgetAutoTrade(widgetId: string, on: boolean): Promise<void> {
  await prep(widgetId)
  if (!cacheGet<WidgetRecord>('widget', widgetId)) return
  patchHead(widgetId, { autoTrade: on ? { at: Date.now() } : undefined })
}

/** Replace the owner's per-agent model picks — see WidgetRecord.agentModels. Head-only. */
export async function setWidgetAgentModels(widgetId: string, models: Record<string, string>): Promise<void> {
  await prep(widgetId)
  if (!cacheGet<WidgetRecord>('widget', widgetId)) return
  patchHead(widgetId, { agentModels: Object.keys(models).length ? { ...models } : undefined })
}

/** Replace (or clear) the icon the owner chose — see WidgetRecord.icon. Head-only. */
export async function setWidgetIcon(widgetId: string, icon: WidgetIconSpec | null): Promise<void> {
  await prep(widgetId)
  if (!cacheGet<WidgetRecord>('widget', widgetId)) return
  patchHead(widgetId, { icon: icon ?? undefined })
}

/** Store (or clear) the unsent composer text. Head-only, so it costs one small doc. */
export async function setWidgetDraft(widgetId: string, draft: string): Promise<void> {
  await prep(widgetId)
  const text = draft.slice(0, MAX_DRAFT_CHARS)
  patchHead(widgetId, { draft: text || undefined }, true)
}

export async function setWidgetMeta(widgetId: string, meta: WidgetMeta): Promise<void> {
  await prep(widgetId)
  const head = cacheGet<WidgetRecord>('widget', widgetId)
  patchHead(widgetId, { meta: clone(withKeptTitle(meta, head?.meta)) }, true)
}

/** Name the widget on its head (`meta.title`), where the phone and the server read it. */
export async function setWidgetTitle(widgetId: string, title: string): Promise<void> {
  await prep(widgetId)
  const head = cacheGet<WidgetRecord>('widget', widgetId)
  if (!head || (head.meta?.title ?? '') === title) return
  patchHead(widgetId, { meta: clone(titledMeta(head.meta, title)) })
}

/** See the IndexedDB twin: an inherited commit's code, held here without committing. */
export async function addCheckedOutVersion(widgetId: string, version: WidgetVersion): Promise<WidgetVersion | null> {
  await prep(widgetId, true)
  const record = assembleRecord(widgetId)
  const head = cacheGet<WidgetRecord>('widget', widgetId)
  if (!record || !head) return null
  const commitId = commitIdOf(version)
  const held = record.versions.find((v) => commitIdOf(v) === commitId)
  if (held) return clone(held)
  const stored: WidgetVersion = { ...clone(version), id: newId() }
  const parent = record.versions.find((v) => commitIdOf(v) === version.provenance?.parentCommitId)
  if (parent) stored.parentId = parent.id
  else delete stored.parentId
  // One new version doc (append-only, like a commit), and the head's ancestry without it.
  putVersionDoc(widgetId, stored)
  const ancestry = (head.ancestry ?? []).filter((c) => publicCommitIdOf(c) !== commitId)
  patchHead(widgetId, { ancestry: ancestry.length ? ancestry : undefined })
  return clone(stored)
}

/** Record (or clear) this copy's place in the registry — see WidgetRecord.repo. */
export async function setWidgetRepo(widgetId: string, link: WidgetRepoLink | null): Promise<void> {
  await prep(widgetId)
  if (!cacheGet<WidgetRecord>('widget', widgetId)) return
  patchHead(widgetId, { repo: link ? clone(link) : undefined })
}

/** Park (or clear) an undrawn icon choice — see WidgetRecord.iconPending. */
export async function setWidgetIconPending(widgetId: string, pending: WidgetIconPending | null): Promise<void> {
  await prep(widgetId)
  if (!cacheGet<WidgetRecord>('widget', widgetId)) return
  patchHead(widgetId, { iconPending: pending ? clone(pending) : undefined })
}

export async function stampWidgetRecordOrigin(widgetId: string, origin: AssetOrigin): Promise<void> {
  await prep(widgetId)
  if (!cacheGet<WidgetRecord>('widget', widgetId)) return
  patchHead(widgetId, { origin: clone(origin) })
}

export async function deleteWidgetRecord(widgetId: string): Promise<void> {
  await ensureResident(widgetId)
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
  enqueueDoc('glance', widgetId, null)
  if (record) for (const v of record.versions) _logs.delete(v.id)
  for (const link of linksTouching(widgetId)) enqueueDoc('link', link.id, null)
  for (const attachment of attachmentsTouching(widgetId)) enqueueDoc('attachment', attachment.id, null)
}

/** Write a full WidgetRecord as head + child docs (the decomposed form). Used by the
 *  paths that materialise a record wholesale: copy/deploy, recycle restore, import. */
function writeRecord(rec: WidgetRecord): void {
  // Written whole from this device: nothing on the server to fetch for it.
  markResident(rec.widgetId)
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
  origin?: AssetOrigin,
  /** The source's declared API, carried as a DRAFT — see the IndexedDB twin. */
  api?: WidgetApiSpec,
  /** The picture its owner chose — see the IndexedDB twin. */
  icon?: WidgetIconSpec
): Promise<void> {
  // Pruning drops code, never credit: what falls out is demoted to ancestry, as the
  // IndexedDB twin does (this driver used to drop it).
  const sourceVersions = clone(versions)
  versions = pruneVersions(sourceVersions, activeVersionId)
  ancestry = ancestryAfterPrune(ancestry, sourceVersions, versions)
  const { versions: cloned, idMap } = cloneVersionsForCopy(versions, newId)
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
    ...(origin ? { origin: clone(origin) } : {}),
    ...(api ? { api: clone(api) } : {}),
    ...(icon ? { icon: clone(icon) } : {})
  })
}

export async function snapshotWidgetForRecycle(widgetId: string, dataSession?: WidgetDataArchiveBinding): Promise<RecycledWidget | null> {
  const operation = beginWidgetDataOperation()
  try {
    await ensureResident(widgetId)
    const record = assembleRecord(widgetId)
    if (!record) return null
    const canonical = dataSession ? null : await readWidgetRuntimeSnapshot(widgetId)
    operation.assert()
    const state = cacheGet<WidgetStateRecord>('state', widgetId)
    const data = dataSession ? [] : canonical
      ? canonical.items.map(item => ({ ...item, widgetId }))
      : await listWidgetData(widgetId)
    operation.assert()
    return {
      record: clone(record),
      state: dataSession ? {} : clone(canonical?.state ?? state?.state ?? {}),
      links: clone(linksTouching(widgetId)),
      attachments: clone(attachmentsTouching(widgetId)),
      data,
      ...(dataSession ? { dataSession: clone(dataSession) } : {})
    }
  } finally { operation.dispose() }
}

export async function restoreWidgetFromRecycle(snap: RecycledWidget): Promise<void> {
  const operation = beginWidgetDataOperation()
  try {
    writeRecord(clone(snap.record))
    if (!snap.dataSession) enqueueDoc('state', snap.record.widgetId, { widgetId: snap.record.widgetId, state: snap.state })
    for (const item of snap.dataSession ? [] : snap.data ?? []) {
      await putWidgetDataItem({ ...item, widgetId: snap.record.widgetId })
      // Each awaited item yields to auth changes. Do not enqueue the remaining
      // private values or relationships in a newly selected account.
      operation.assert()
    }
    for (const l of snap.links as Link[]) if (l?.id) enqueueDoc('link', l.id, l)
    for (const a of (snap.attachments ?? []) as WidgetAttachment[]) if (a?.id) enqueueDoc('attachment', a.id, a)
  } finally { operation.dispose() }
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
  await ensureResident(widgetId)
  return childEntries<WidgetDataItem>('widget-data', widgetId)
    .map(([, d]) => d)
    .filter((d): d is WidgetDataItem => !!d && typeof d.key === 'string')
    .sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0))
    .map((d) => clone(d))
}

export async function getWidgetDataItem(widgetId: string, key: string): Promise<WidgetDataItem | null> {
  await ensureResident(widgetId)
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
  /** The declared API spec to archive alongside the code — see LibraryEntry.api. */
  api?: WidgetApiSpec
  /** The widget's chosen icon — see LibraryEntry.icon. */
  icon?: WidgetIconSpec
  sourceWidgetId?: string
  runtimeData?: WidgetRuntimeData
  dataSession?: WidgetDataArchiveBinding
  resumeSource?: true
  pinned?: true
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
    ...(input.ancestry?.length ? { ancestry: clone(input.ancestry) } : {}),
    ...(input.api ? { api: clone(input.api) } : {}),
    ...(input.icon ? { icon: clone(input.icon) } : {}),
    ...(input.sourceWidgetId ? { sourceWidgetId: input.sourceWidgetId } : {}),
    ...(input.resumeSource ? { resumeSource: true as const } : {}),
    ...(input.pinned ? { pinned: true as const } : {}),
    ...(input.dataSession ? { dataSession: clone(input.dataSession) }
      : input.runtimeData ? { runtimeData: clone(input.runtimeData) } : {})
  }
  enqueueDoc('library', entry.id, entry)
  return entry
}

export async function stampLibraryEntryOrigin(id: string, origin: AssetOrigin): Promise<void> {
  const entry = cacheGet<LibraryEntry>('library', id)
  if (!entry) return
  enqueueDoc('library', id, { ...clone(entry), origin: clone(origin), updatedAt: Date.now() })
}

export async function setLibraryEntryCategory(id: string, category: string): Promise<void> {
  const entry = cacheGet<LibraryEntry>('library', id)
  if (!entry) return
  enqueueDoc('library', id, {
    ...clone(entry),
    meta: withAuthorCategory(clone(entry.meta), category),
    updatedAt: Date.now()
  })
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

/** Refresh a widget's LIVING card in place — see the IndexedDB twin. */
export async function refreshLibraryEntry(
  id: string,
  patch: LibraryHistoryPatch & { title?: string; versions: WidgetVersion[]; activeVersionId: string | null }
): Promise<void> {
  const entry = cacheGet<LibraryEntry>('library', id)
  if (!entry) return
  enqueueDoc('library', id, applyLibraryRefresh(clone(entry), clone(patch)))
}

/** Point an entry at the canvas instance it now follows — see the IndexedDB twin. */
export async function bindLibraryEntrySource(id: string, sourceWidgetId: string): Promise<void> {
  const entry = cacheGet<LibraryEntry>('library', id)
  if (!entry) return
  enqueueDoc('library', id, reboundLibraryEntry(clone(entry), sourceWidgetId))
}

/** Star, file in folders or pin an entry — see the IndexedDB twin. */
export async function organizeLibraryEntry(id: string, patch: LibraryEntryOrganisation): Promise<void> {
  const entry = cacheGet<LibraryEntry>('library', id)
  if (!entry) return
  const next = applyLibraryOrganisation(clone(entry), clone(patch))
  if (next) enqueueDoc('library', id, next)
}

export async function getLibrary(): Promise<LibraryEntry[]> {
  // Shallow copy: a deep clone duplicated every entry's inline versions + chat (48 MB on a long-lived
  // account) on each of ~20 callers, which is what blew the tab's memory at boot. Nothing mutates
  // those nested fields; writers go through enqueueDoc with their own clone.
  // ponytail: nested fields are shared with the cache, so do not mutate them in place.
  return cacheGetAll<LibraryEntry>('library').map((entry) => ({ ...entry })).sort((a, b) => b.updatedAt - a.updatedAt)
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
  resumeSources?: ScreenResumeSource[]
}): Promise<GroupLibraryEntry> {
  const now = Date.now()
  const entry: GroupLibraryEntry = {
    id: newId(),
    title: input.title,
    layout: input.layout,
    members: clone(input.members),
    createdAt: now,
    updatedAt: now,
    ...(input.resumeSources ? { resumeSources: clone(input.resumeSources) } : {})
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
  resumeSources?: ScreenResumeSource[]
}): Promise<ScreenLibraryEntry> {
  const now = Date.now()
  const entry: ScreenLibraryEntry = {
    id: newId(),
    title: input.title,
    screen: clone(input.screen),
    createdAt: now,
    updatedAt: now,
    ...(input.meta ? { meta: clone(input.meta) } : {}),
    ...(input.origin ? { origin: clone(input.origin) } : {}),
    ...(input.resumeSources ? { resumeSources: clone(input.resumeSources) } : {})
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
  // A bundle carries usage, notices and thumbnails, which are pulled after the boot
  // (DEFERRED_HYDRATION_COLLECTIONS) — exporting before they land would write a
  // truthful-looking backup with those three silently empty.
  await whenDeferredHydrated()
  // A bundle holds every widget's children at once: bring them all in and keep them until it is built.
  const release = await ensureAllResident(allWidgetIds())
  try {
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
  } finally { release() }
}

/** Replace-semantics import (restoring a backup file INTO the cloud account):
 *  tombstone every doc the dump doesn't contain, upsert everything it does. */
export async function importWidgetDb(dump: Partial<WidgetDbDump>): Promise<void> {
  // The replace sweep below diffs against every existing child doc.
  const release = await ensureAllResident(allWidgetIds())
  try {
    importResident(dump)
  } finally { release() }
}

function importResident(dump: Partial<WidgetDbDump>): void {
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
