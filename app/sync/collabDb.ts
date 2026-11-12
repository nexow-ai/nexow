// The widget store of a LIVE SHARED SCREEN.
//
// Same surface as the cloud driver for the functions a shared canvas actually
// uses, over the session's projection instead of the account's docs. Thin,
// because the hard part — assembling a widget from head + version docs + chat
// docs, and merging a thread two people are appending to at once — is shared
// with `cloudDb` through `~/sync/docStore`, not copied.
//
// SCOPE. Only widget-id-keyed operations route here. Account-scoped ones
// (`getAllWidgetIds`, `getLibrary`, `exportWidgetDb`, every save-to-library) stay
// on the account store — your library is yours, and a backup of your account
// should not contain somebody else's screen.
//
// VIEWER WRITES NO-OP RATHER THAN THROW. A refusal has to be survivable at call
// sites that have no catch: the sandbox's postMessage handler, the codegen sweep,
// a wake hook. The RPC refuses independently (`readOnlyShare`), so this is about
// not making a read-only screen feel broken, not about security.

import type { WidgetApiSpec } from '~/widgets/apiSpec'
import { normalizeWidgetAppState, type WidgetAppState } from '~/widgets/apps/record'
import type {
  WidgetChatMessage,
  WidgetDataItem,
  WidgetMeta,
  WidgetRecord,
  WidgetStateRecord,
  WidgetThumbnail,
  WidgetVersion,
  AddVersionInput,
  AddVersionProvenance
} from '~/widgets/db'
import type { AssetOrigin } from '~/marketplace/assetTypes'
import { ancestryAfterPrune, type PublicCommit } from '~/widgets/history'
import { cloneVersionsForCopy } from '~/widgets/commit'
import { titledMeta, withKeptTitle } from '~/widgets/db/meta'
import type { TokenUsage } from '~/codegen/usage'
import { MAX_DRAFT_CHARS, newId, pruneVersions } from '~/widgets/db/prune'
import { MAX_WIDGET_DATA_CALLS, type WidgetDataCall } from '~/widgets/dataSignature'
import { hashWidgetCode, hashWidgetFiles } from '~/widgets/db/codeHash'
import { commitFields, versionFiles } from '~/widgets/files'
import { newLineage, resolveCommitLineage, type WidgetLineage } from '~/widgets/lineage'
import { widgetChildId } from '~/sync/docTypes'
import { clone, widgetCodec, type DocStore, type WidgetVersionDoc } from '~/sync/docStore'
import { collabEntries, collabGet } from '~/sync/collabCache'
import { enqueueCollabDoc } from '~/sync/collabOutbox'
import { widgetCollabWritable } from '~/sync/collabRouting'
import type { CollabCollection } from '~/sync/collabTypes'

/** One codec per session, memoized — building it is cheap but the closures are
 *  the hot read path of every widget on a shared screen. */
const _codecs = new Map<string, ReturnType<typeof widgetCodec>>()

function codecFor(sessionId: string) {
  let codec = _codecs.get(sessionId)
  if (!codec) {
    const store: DocStore = {
      get: (collection, docId) => collabGet(sessionId, collection as CollabCollection, docId),
      entries: (collection) => collabEntries(sessionId, collection as CollabCollection),
      put: (collection, docId, data) =>
        enqueueCollabDoc(sessionId, collection as CollabCollection, docId, data)
    }
    codec = widgetCodec(store)
    _codecs.set(sessionId, codec)
  }
  return codec
}

function put(sessionId: string, collection: CollabCollection, docId: string, data: unknown | null): void {
  enqueueCollabDoc(sessionId, collection, docId, data)
}

/** A write this account may not perform. Silent by design (see the header), but
 *  loud in dev so a mis-routed write is findable. */
function refused(widgetId: string, what: string): boolean {
  if (widgetCollabWritable(widgetId)) return false
  if (import.meta.dev) console.warn(`[nexow] collab: ${what} refused — view-only on this screen`)
  return true
}

export function dropCollabCodec(sessionId: string): void {
  _codecs.delete(sessionId)
}

// --- reads ------------------------------------------------------------------

export async function getWidgetRecord(sessionId: string, widgetId: string): Promise<WidgetRecord | undefined> {
  return clone(codecFor(sessionId).assembleRecord(widgetId))
}

export async function getActiveVersion(sessionId: string, widgetId: string): Promise<WidgetVersion | null> {
  const rec = codecFor(sessionId).assembleRecord(widgetId)
  if (!rec || !rec.activeVersionId) return null
  return clone(rec.versions.find((v) => v.id === rec.activeVersionId) ?? null)
}

export async function getWidgetState(sessionId: string, widgetId: string): Promise<Record<string, unknown>> {
  return clone(collabGet<WidgetStateRecord>(sessionId, 'state', widgetId)?.state ?? {})
}

export async function listWidgetData(sessionId: string, widgetId: string): Promise<WidgetDataItem[]> {
  return codecFor(sessionId)
    .childEntries<WidgetDataItem>('widget-data', widgetId)
    .map(([, d]) => d)
    .filter((d): d is WidgetDataItem => !!d && typeof d.key === 'string')
    .sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0))
    .map((d) => clone(d))
}

export async function getWidgetDataItem(
  sessionId: string,
  widgetId: string,
  key: string
): Promise<WidgetDataItem | null> {
  const doc = collabGet<WidgetDataItem>(sessionId, 'widget-data', widgetChildId(widgetId, key))
  return doc && typeof doc.key === 'string' ? clone(doc) : null
}

export async function getThumbnail(sessionId: string, id: string): Promise<WidgetThumbnail | undefined> {
  return clone(collabGet<WidgetThumbnail>(sessionId, 'thumbnail', id))
}

// --- writes -----------------------------------------------------------------

export async function addVersion(
  sessionId: string,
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
    provenance: {
      origin: 'ai',
      ...input.provenance,
      codeHash: hashWidgetFiles(versionFiles(stored))
    }
  }
  // A refused write still returns the version object: the caller's optimistic UI
  // has already rendered it, and handing back a half-built record would break
  // more than the refusal it is reporting.
  if (refused(widgetId, 'addVersion')) return version

  const codec = codecFor(sessionId)
  codec.decomposeLegacy(widgetId)
  const lineage = resolveCommitLineage(codec.assembleRecord(widgetId), version, newId)
  // ONE new doc — no other version is rewritten, so a concurrent append from
  // another collaborator lands alongside it instead of overwriting it.
  codec.putVersionDoc(widgetId, version)
  const head = collabGet<WidgetRecord>(sessionId, 'widget', widgetId)
  put(sessionId, 'widget', widgetId, {
    ...(head ? codec.headOnly({ ...head, widgetId }) : { widgetId, versions: [], activeVersionId: null }),
    widgetId,
    versions: [],
    activeVersionId: version.id,
    lineage
  } satisfies WidgetRecord)
  return version
}

export async function updateVersionCode(
  sessionId: string,
  widgetId: string,
  versionId: string,
  code: string
): Promise<void> {
  if (refused(widgetId, 'updateVersionCode')) return
  const codec = codecFor(sessionId)
  codec.decomposeLegacy(widgetId)
  const docId = widgetChildId(widgetId, versionId)
  const existing = collabGet<WidgetVersionDoc>(sessionId, 'widget-version', docId)
  if (!existing?.version) return
  put(sessionId, 'widget-version', docId, {
    ...clone(existing),
    version: { ...clone(existing.version), code }
  } satisfies WidgetVersionDoc)
}

export async function setActiveVersion(
  sessionId: string,
  widgetId: string,
  versionId: string
): Promise<void> {
  if (refused(widgetId, 'setActiveVersion')) return
  const codec = codecFor(sessionId)
  codec.decomposeLegacy(widgetId)
  const rec = codec.assembleRecord(widgetId)
  if (!rec || !rec.versions.some((v) => v.id === versionId)) return
  put(sessionId, 'widget', widgetId, { ...codec.headOnly(rec), activeVersionId: versionId })
}

export async function setWidgetChat(
  sessionId: string,
  widgetId: string,
  chat: WidgetChatMessage[],
  opts?: { replace?: boolean }
): Promise<void> {
  if (refused(widgetId, 'setWidgetChat')) return
  codecFor(sessionId).setChat(widgetId, chat, opts)
}

/** Head-only patches. Spread what is there so fields not enumerated survive. */
function patchHead(sessionId: string, widgetId: string, patch: Partial<WidgetRecord>): void {
  const codec = codecFor(sessionId)
  codec.decomposeLegacy(widgetId)
  const head = collabGet<WidgetRecord>(sessionId, 'widget', widgetId)
  put(sessionId, 'widget', widgetId, {
    ...(head ? codec.headOnly({ ...head, widgetId }) : { widgetId, versions: [], activeVersionId: null }),
    ...patch
  } satisfies WidgetRecord)
}

export async function setWidgetMeta(sessionId: string, widgetId: string, meta: WidgetMeta): Promise<void> {
  if (refused(widgetId, 'setWidgetMeta')) return
  const head = collabGet<WidgetRecord>(sessionId, 'widget', widgetId)
  patchHead(sessionId, widgetId, { meta: clone(withKeptTitle(meta, head?.meta)) })
}

export async function setWidgetTitle(sessionId: string, widgetId: string, title: string): Promise<void> {
  if (refused(widgetId, 'setWidgetTitle')) return
  const head = collabGet<WidgetRecord>(sessionId, 'widget', widgetId)
  if ((head?.meta?.title ?? '') === title) return
  patchHead(sessionId, widgetId, { meta: clone(titledMeta(head?.meta, title)) })
}

export async function stampWidgetRecordOrigin(
  sessionId: string,
  widgetId: string,
  origin: AssetOrigin
): Promise<void> {
  if (refused(widgetId, 'stampWidgetRecordOrigin')) return
  patchHead(sessionId, widgetId, { origin: clone(origin) })
}

export async function setWidgetVenues(sessionId: string, widgetId: string, venues: string[]): Promise<void> {
  if (refused(widgetId, 'setWidgetVenues')) return
  const list = [...new Set(venues)].slice(0, 24)
  patchHead(sessionId, widgetId, { venues: list.length ? list : undefined })
}

export async function setWidgetDataCalls(
  sessionId: string,
  widgetId: string,
  calls: WidgetDataCall[]
): Promise<void> {
  if (refused(widgetId, 'setWidgetDataCalls')) return
  const list = calls.slice(0, MAX_WIDGET_DATA_CALLS)
  patchHead(sessionId, widgetId, { dataCalls: list.length ? list : undefined })
}

/** Replace the widget's declared API spec on a collaborative session's copy.
 *  Head-only, like dataCalls — `refused` still gates it, so a guest cannot
 *  redeclare the host widget's API. */
export async function setWidgetApiSpec(
  sessionId: string,
  widgetId: string,
  spec: WidgetApiSpec | null
): Promise<void> {
  if (refused(widgetId, 'setWidgetApiSpec')) return
  patchHead(sessionId, widgetId, { api: spec && spec.controllers?.length ? spec : undefined })
}

/** This copy's app state on a collaborative session's copy — see WidgetRecord.app. */
export async function setWidgetApp(sessionId: string, widgetId: string, state: WidgetAppState | null): Promise<void> {
  if (refused(widgetId, 'setWidgetApp')) return
  patchHead(sessionId, widgetId, { app: normalizeWidgetAppState(state) ?? undefined })
}

export async function setWidgetDraft(sessionId: string, widgetId: string, draft: string): Promise<void> {
  if (refused(widgetId, 'setWidgetDraft')) return
  const text = draft.slice(0, MAX_DRAFT_CHARS)
  patchHead(sessionId, widgetId, { draft: text || undefined })
}

export async function createWidgetRecord(
  sessionId: string,
  newWidgetId: string,
  versions: WidgetVersion[],
  activeVersionId: string | null,
  meta?: WidgetMeta,
  lineage?: WidgetLineage,
  ancestry?: PublicCommit[],
  origin?: AssetOrigin,
  /** The source's declared API, carried as a DRAFT — see the IndexedDB twin. */
  api?: WidgetApiSpec
): Promise<void> {
  if (refused(newWidgetId, 'createWidgetRecord')) return
  const codec = codecFor(sessionId)
  const source = clone(versions)
  const pruned = pruneVersions(source, activeVersionId)
  ancestry = ancestryAfterPrune(ancestry, source, pruned)
  const { versions: cloned, idMap } = cloneVersionsForCopy(pruned, newId)
  const rec: WidgetRecord = {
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
    ...(api ? { api: clone(api) } : {})
  }
  put(sessionId, 'widget', rec.widgetId, codec.headOnly(rec))
  for (const v of rec.versions) codec.putVersionDoc(rec.widgetId, v)
  ;(rec.chat ?? []).forEach((m, i) => codec.putChatDoc(rec.widgetId, m, i))
}

export async function deleteWidgetRecord(sessionId: string, widgetId: string): Promise<void> {
  if (refused(widgetId, 'deleteWidgetRecord')) return
  const codec = codecFor(sessionId)
  // Tombstone the whole cascade together so it drains in one batch. The child docs
  // MUST be tombstoned individually: a deleted head alone leaves orphaned
  // version/chat rows that the next assemble would resurrect the widget from.
  put(sessionId, 'widget', widgetId, null)
  for (const [docId] of codec.childEntries('widget-version', widgetId)) {
    put(sessionId, 'widget-version', docId, null)
  }
  for (const [docId] of codec.childEntries('widget-chat', widgetId)) {
    put(sessionId, 'widget-chat', docId, null)
  }
  for (const [docId] of codec.childEntries('widget-data', widgetId)) {
    put(sessionId, 'widget-data', docId, null)
  }
  put(sessionId, 'state', widgetId, null)
  put(sessionId, 'thumbnail', widgetId, null)
}

export async function setWidgetState(
  sessionId: string,
  widgetId: string,
  state: Record<string, unknown>
): Promise<void> {
  if (refused(widgetId, 'setWidgetState')) return
  put(sessionId, 'state', widgetId, { widgetId, state: clone(state) })
}

export async function deleteWidgetState(sessionId: string, widgetId: string): Promise<void> {
  if (refused(widgetId, 'deleteWidgetState')) return
  put(sessionId, 'state', widgetId, null)
}

export async function putWidgetDataItem(sessionId: string, item: WidgetDataItem): Promise<void> {
  if (refused(item.widgetId, 'putWidgetDataItem')) return
  put(sessionId, 'widget-data', widgetChildId(item.widgetId, item.key), clone(item))
}

export async function deleteWidgetDataItem(
  sessionId: string,
  widgetId: string,
  key: string
): Promise<void> {
  if (refused(widgetId, 'deleteWidgetDataItem')) return
  put(sessionId, 'widget-data', widgetChildId(widgetId, key), null)
}

export async function saveThumbnail(sessionId: string, id: string, dataUrl: string): Promise<void> {
  if (refused(id, 'saveThumbnail')) return
  put(sessionId, 'thumbnail', id, { id, dataUrl, updatedAt: Date.now() } satisfies WidgetThumbnail)
}

export async function copyThumbnail(sessionId: string, fromId: string, toId: string): Promise<void> {
  const src = collabGet<WidgetThumbnail>(sessionId, 'thumbnail', fromId)
  if (src) await saveThumbnail(sessionId, toId, src.dataUrl)
}

export async function deleteThumbnail(sessionId: string, id: string): Promise<void> {
  if (refused(id, 'deleteThumbnail')) return
  put(sessionId, 'thumbnail', id, null)
}
