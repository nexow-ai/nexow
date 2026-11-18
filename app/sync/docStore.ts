// How a widget record is taken apart and put back together, over ANY doc store.
//
// A widget is not one row. It is a head plus one doc per version plus one doc per
// chat message (see WIDGET_CHILD_SEP in docTypes for the four reasons), and the
// logic that hides that from callers is subtle in ways that only show up under
// concurrency:
//
//   * the seq tiebreak that makes two devices appending at once assemble the
//     SAME thread order;
//   * the active-version fallback that keeps a widget from rendering empty when
//     its head and its versions arrive on different flush tiers;
//   * the lazy legacy decomposition, which is the only migration path off the
//     pre-split shape and has to converge from a half-migrated state.
//
// There are now two stores that need all of it — the account's own doc cache, and
// the per-session projection a live shared screen writes to. Copying it would be
// the worst possible duplication: the copies would drift, and the resulting bugs
// would only appear when two people edited the same widget at once, which is
// exactly when nobody can reproduce anything.
//
// So the logic lives here once, parameterised by four operations. `cloudDb` binds
// them to cache + outbox; `collabDb` binds them to the session's cache + outbox.

import type { WidgetChatMessage, WidgetRecord, WidgetVersion } from '~/widgets/db'
import { widgetChildId, widgetIdOfChild, type DocCollection } from '~/sync/docTypes'
import { MAX_CHAT_MESSAGES } from '~/widgets/db/prune'
import { plainWidgetChat } from '~/widgets/db/plainChat'

/** The four operations a widget codec needs from whatever is storing the docs. */
export interface DocStore {
  get: <T = unknown>(collection: DocCollection, docId: string) => T | undefined
  entries: <T = unknown>(collection: DocCollection) => [string, T][]
  /** Write, or tombstone when `data` is null. */
  put: (collection: DocCollection, docId: string, data: unknown | null) => void
  /**
   * OPTIONAL: make sure a doc EXISTS with `initial`, without ever replacing one that does.
   * The account store supplies a create-if-missing patch. Without it `put` is used, which is
   * only safe for a store that cannot be stale (a live shared projection): on the account
   * store a blind put of a blank head overwrote a real one another device had written.
   */
  ensure?: (collection: DocCollection, docId: string, initial: unknown) => void
  /**
   * OPTIONAL fast path: one widget's child docs without materializing the whole
   * collection. A store that keeps an owner index (the account cache does) supplies
   * this; anything else is served by the prefix scan below, unchanged.
   *
   * This is the difference between O(this widget's children) and O(every version and
   * chat message the account has ever produced) — per widget, on every mount.
   */
  childEntries?: <T = unknown>(collection: DocCollection, widgetId: string) => [string, T][]
  /** OPTIONAL fast path: the owners of a child collection, from the same index. */
  childOwners?: (collection: DocCollection) => string[]
}

/**
 * A structural snapshot.
 *
 * structuredClone throws DataCloneError on any Proxy, and callers routinely hand
 * us Vue REACTIVE objects (library entries, group members, ctx.state) — which made
 * deploying from the library a cloud-mode-only crash. These payloads are
 * jsonb-bound and must survive a JSON round-trip anyway, so that is the fallback.
 */
export function clone<T>(value: T): T {
  if (value == null) return value
  try {
    return structuredClone(value)
  } catch {
    return JSON.parse(JSON.stringify(value)) as T
  }
}

/** A version child doc. `widgetId` is denormalized so a doc is self-describing
 *  (needed by the bundle round-trip, which has no id-parsing context). */
export interface WidgetVersionDoc {
  widgetId: string
  version: WidgetVersion
}

/** A chat child doc. `seq` preserves thread ORDER without relying on doc-id sort:
 *  message ids are uuids, so ordering must be carried explicitly. */
export interface WidgetChatDoc {
  widgetId: string
  seq: number
  message: WidgetChatMessage
}

export interface WidgetCodec {
  childEntries: <T>(collection: 'widget-version' | 'widget-chat' | 'widget-data', widgetId: string) => [string, T][]
  versionsOf: (widgetId: string) => WidgetVersion[]
  chatOf: (widgetId: string) => WidgetChatMessage[]
  assembleRecord: (widgetId: string) => WidgetRecord | undefined
  headOnly: (rec: WidgetRecord) => WidgetRecord
  putVersionDoc: (widgetId: string, version: WidgetVersion) => void
  putChatDoc: (widgetId: string, message: WidgetChatMessage, seq: number) => void
  decomposeLegacy: (widgetId: string) => void
  allWidgetIds: () => string[]
  setChat: (widgetId: string, chat: WidgetChatMessage[], opts?: { replace?: boolean }) => void
  /** The active version without assembling the whole record — the runtime's hot read. */
  activeVersionOf: (widgetId: string) => WidgetVersion | undefined
}

/** Bind the codec to one store. */
export function widgetCodec(store: DocStore): WidgetCodec {
  /** Child docs of one widget, in stored order. Iterates a single collection
   *  bucket and prefix-matches; the buckets hold thousands of small entries at
   *  most, so this stays far cheaper than the whole-record re-upload the split
   *  replaced. */
  function childEntries<T>(
    collection: 'widget-version' | 'widget-chat' | 'widget-data',
    widgetId: string
  ): [string, T][] {
    if (store.childEntries) return store.childEntries<T>(collection, widgetId)
    const prefix = widgetChildId(widgetId, '')
    return store.entries<T>(collection).filter(([docId]) => docId.startsWith(prefix))
  }

  function versionsOf(widgetId: string): WidgetVersion[] {
    return childEntries<WidgetVersionDoc>('widget-version', widgetId)
      .map(([, d]) => d?.version)
      .filter((v): v is WidgetVersion => !!v)
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  function chatOf(widgetId: string): WidgetChatMessage[] {
    // seq ties are REAL: two devices appending concurrently both compute "thread
    // length" as the next seq. The doc-id tiebreak makes the interleave
    // deterministic, so every device assembles the same order instead of falling
    // back to store iteration order (which differs per device and made threads
    // visibly disagree). On a shared screen this is what keeps two people's turns
    // in the same sequence for both of them.
    return childEntries<WidgetChatDoc>('widget-chat', widgetId)
      .filter((e): e is [string, WidgetChatDoc] => !!e[1]?.message)
      .sort(([ida, a], [idb, b]) => a.seq - b.seq || (ida < idb ? -1 : ida > idb ? 1 : 0))
      .map(([, d]) => d.message)
  }

  /**
   * The ACTIVE version alone, without assembling the widget's whole history.
   *
   * The runtime's hot read. `assembleRecord` builds (and sorts) every version and every
   * chat message a widget owns just to pick one of them — for a widget with a long
   * history that is megabytes of array building per mount, and the mount path calls it
   * for every widget on the screen at once. When the head names a version that exists,
   * one map lookup answers the question.
   *
   * Falls back to the full assemble in exactly the cases the fallback exists for: a
   * missing/stale head, or a legacy row still carrying its versions inline.
   */
  function activeVersionOf(widgetId: string): WidgetVersion | undefined {
    const head = store.get<WidgetRecord>('widget', widgetId)
    // A head that names a version, with its history already decomposed into child
    // docs, is the overwhelmingly common case — and it costs one lookup.
    if (head?.activeVersionId && !head.versions?.length) {
      const doc = store.get<WidgetVersionDoc>(
        'widget-version',
        widgetChildId(widgetId, head.activeVersionId)
      )
      if (doc?.version) return doc.version
    }
    // Everything else — no head, a stale pointer, a pruned version, or a legacy row
    // still carrying its versions inline — is what assembleRecord's fallbacks exist
    // for, so defer to it rather than reimplementing them.
    const rec = assembleRecord(widgetId)
    if (!rec?.activeVersionId) return undefined
    return rec.versions.find((v) => v.id === rec.activeVersionId)
  }

  /**
   * The head, plus whatever the LEGACY inline fields still hold.
   *
   * Pre-split rows carry `versions`/`chat` inline on the head. They are read here
   * and only migrated when the widget is next written (see decomposeLegacy), so no
   * bulk rewrite is needed and an old client writing an inline row stays readable.
   */
  function assembleRecord(widgetId: string): WidgetRecord | undefined {
    const head = store.get<WidgetRecord>('widget', widgetId)
    const versions = versionsOf(widgetId)
    const chat = chatOf(widgetId)
    if (!head && !versions.length && !chat.length) return undefined

    // Child docs win when present; fall back to the legacy inline arrays.
    const mergedVersions = versions.length ? versions : (head?.versions ?? [])
    const mergedChat = chat.length ? chat : (head?.chat ?? [])
    /**
     * The active pointer lives on the head, so a widget whose head is MISSING or
     * stale while its version docs are present had no active version at all — and
     * a widget with no active version renders as an empty box, indistinguishable
     * from one that was never built.
     *
     * That is not hypothetical: the three collections flush on different tiers, so
     * a second device routinely holds versions before the head that points at one,
     * and a head write lost to a dead tab strands the condition permanently.
     * Falling back to the newest version is the same answer the head would have
     * carried — versions are append-only and the newest IS the head of the chain —
     * so this shows the code that exists instead of hiding it behind a bookkeeping
     * row.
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

  /** The head with its legacy inline payload stripped — what we write once a
   *  widget's versions/chat live in child docs. */
  function headOnly(rec: WidgetRecord): WidgetRecord {
    const head = { ...clone(rec) }
    delete (head as { versions?: unknown }).versions
    delete (head as { chat?: unknown }).chat
    return { ...head, widgetId: rec.widgetId, versions: [], activeVersionId: rec.activeVersionId }
  }

  function putVersionDoc(widgetId: string, version: WidgetVersion): void {
    store.put('widget-version', widgetChildId(widgetId, version.id), {
      widgetId,
      version: clone(version)
    } satisfies WidgetVersionDoc)
  }

  function putChatDoc(widgetId: string, message: WidgetChatMessage, seq: number): void {
    store.put('widget-chat', widgetChildId(widgetId, message.id), {
      widgetId,
      seq,
      message: clone(message)
    } satisfies WidgetChatDoc)
  }

  /**
   * If a widget's head still carries inline versions/chat (a pre-split row), fan
   * them out into child docs and clear the inline copies. Idempotent, and the ONLY
   * migration path — lazy, on first write, so nothing has to sweep the account.
   */
  function decomposeLegacy(widgetId: string): void {
    const head = store.get<WidgetRecord>('widget', widgetId)
    if (!head) return
    const inlineVersions = head.versions ?? []
    const inlineChat = head.chat ?? []
    if (!inlineVersions.length && !inlineChat.length) return
    // Only migrate fields that don't already have child docs, so a partially
    // migrated widget converges instead of resurrecting superseded content.
    if (inlineVersions.length && !childEntries('widget-version', widgetId).length) {
      for (const v of inlineVersions) putVersionDoc(widgetId, v)
    }
    if (inlineChat.length && !childEntries('widget-chat', widgetId).length) {
      inlineChat.forEach((m, i) => putChatDoc(widgetId, m, i))
    }
    store.put('widget', widgetId, headOnly({ ...head, widgetId }))
  }

  /** Every widget id the store knows about — from the heads, plus any child doc
   *  whose head is missing (a torn write must not hide a widget's history from a
   *  backup). */
  function allWidgetIds(): string[] {
    const ids = new Set<string>()
    for (const [docId] of store.entries('widget')) ids.add(docId)
    for (const c of ['widget-version', 'widget-chat'] as const) {
      if (store.childOwners) {
        for (const owner of store.childOwners(c)) ids.add(owner)
        continue
      }
      for (const [docId] of store.entries(c)) {
        const owner = widgetIdOfChild(docId)
        if (owner) ids.add(owner)
      }
    }
    return [...ids]
  }

  /**
   * Persist a thread the caller hands us whole.
   *
   * DIFFS against what is stored and writes only what changed. The caller's API is
   * "here is the thread", but turning that into a whole-thread overwrite is what
   * let two devices delete each other's turns — and on a SHARED SCREEN it would let
   * two people delete each other's, live. Per-message docs mean one person adding
   * m3 and another adding m4 touch different rows and both survive.
   */
  function setChat(widgetId: string, chat: WidgetChatMessage[], opts?: { replace?: boolean }): void {
    decomposeLegacy(widgetId)
    const trimmed = chat.length > MAX_CHAT_MESSAGES ? chat.slice(chat.length - MAX_CHAT_MESSAGES) : chat
    // The same whitelist the IndexedDB driver uses, so a durable thread means the
    // same thing on every backend (cloud used to keep in-flight transients that
    // local dropped).
    const persisted = plainWidgetChat(trimmed)

    const before = new Map(childEntries<WidgetChatDoc>('widget-chat', widgetId))
    const keep = new Set<string>()

    /**
     * Where a message sits in the thread.
     *
     * Using the caller's array index looks obvious and is wrong on a MERGE, because
     * that array is only as long as what THIS tab has seen. A device holding a stale
     * copy of a five-turn thread ([m1, m2]) that appends a turn would stamp it seq 2
     * — colliding with the m3 it never saw — and every device would then assemble the
     * new turn spliced into the middle of a conversation it came after. The turn was
     * never lost, but the transcript stopped being the conversation that happened.
     *
     * So on a merge, a message ALREADY stored keeps the seq it was stored with, and a
     * genuinely new one is appended past every seq on record. A replace is the one
     * case where the caller's array really is the whole thread by definition — reset,
     * edit, retry, Stop-retract — so there the index is authoritative.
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
      // retracting a turn) are tombstoned — otherwise they reappear on next assemble.
      for (const docId of before.keys()) {
        if (!keep.has(docId)) store.put('widget-chat', docId, null)
      }
    } else {
      // MERGE (the default): a stored message absent from the caller's thread is NOT
      // deletion intent — it is usually a turn someone else (or the build sweep)
      // appended while this tab's copy was stale. Tombstoning those silently destroyed
      // remote turns; leaving them lets the next assemble interleave both sides by
      // (seq, id). Only the bounded cap still prunes, oldest first — cap semantics are
      // deletion intent by definition.
      const total = before.size + [...keep].filter((id) => !before.has(id)).length
      if (total > MAX_CHAT_MESSAGES) {
        const overflow = [...before.entries()]
          .filter((e): e is [string, WidgetChatDoc] => !!e[1] && !keep.has(e[0]))
          .sort(([ida, a], [idb, b]) => a.seq - b.seq || (ida < idb ? -1 : ida > idb ? 1 : 0))
          .slice(0, total - MAX_CHAT_MESSAGES)
        for (const [docId] of overflow) store.put('widget-chat', docId, null)
      }
    }

    // Materialize a head so a chat-only widget (a conversation before its first
    // build) is a real, assemblable record — the durability-from-first-input
    // guarantee.
    if (!store.get<WidgetRecord>('widget', widgetId)) {
      const blank = { widgetId, versions: [], activeVersionId: null } satisfies WidgetRecord
      if (store.ensure) store.ensure('widget', widgetId, blank)
      else store.put('widget', widgetId, blank)
    }
  }

  return {
    childEntries,
    versionsOf,
    chatOf,
    assembleRecord,
    headOnly,
    putVersionDoc,
    putChatDoc,
    decomposeLegacy,
    allWidgetIds,
    setChat,
    activeVersionOf
  }
}
