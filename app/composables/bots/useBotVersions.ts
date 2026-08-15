// useBotVersions — a bot's commit history and the actions that extend it.
//
// The bot-side counterpart of useWidgetVersions, and deliberately the same shape, because
// the two features are meant to be one authoring model with two runtimes. The differences
// are all consequences of WHERE a bot lives:
//
//   · a widget's history is IndexedDB-first and replicated; a bot's is `bot_versions` in
//     Postgres, because the executor runs server-side with no browser tab to read from.
//   · a widget commit is complete once it is written — the sandbox reloads from it. A bot
//     commit has a SECOND write: the `bots` row itself, which is what the scheduler reads.
//     Committing and activating are therefore one operation here (`commit`), and a version
//     that is active is by definition the configuration running in the cloud.
//   · there is no `updateVersionCode` equivalent to resist: `bot_versions` has no UPDATE
//     policy at all, so amending is an append by construction (see migration 0145).
//
// State is shared per bot id through useState, not held per composable instance: the
// workbench, the code tab, the chat and the rail all instantiate this and must agree about
// which version is running. (useWidgetVersions can keep its record instance-local because a
// finished generation unmounts the panel; a bot's tabs stay mounted side by side.)

import type { ComputedRef, Ref } from 'vue'
import type { Database, Json } from '~/types/database.types'
import type { TokenUsage } from '~/codegen/usage'
import { useApiKey } from '~/composables/codegen/useApiKey'
import { useBots, type BotRow } from '~/composables/bots/useBots'
import {
  activeBotVersion,
  hashBotSource,
  newestFirst,
  MAX_BOT_VERSIONS,
  type BotVersion,
  type BotVersionOrigin,
  type BotVersionProvenance
} from '~/bots/versions'
import { parseBotDoc, rowToDoc, serializeBotDoc, docToRowPatch, type BotDoc } from '~/bots/source'

type VersionRow = Database['public']['Tables']['bot_versions']['Row']

/** Map a stored row to the in-memory version. `provenance` is jsonb from the network, so
 *  it is read defensively — a junk stamp must not break the rail that draws it. */
function rowToVersion(r: VersionRow): BotVersion {
  const p = (r.provenance ?? {}) as Record<string, unknown>
  const origin = p.origin
  const provenance: BotVersionProvenance = {
    origin: origin === 'manual' || origin === 'amend' ? origin : 'ai',
    ...(typeof p.authorId === 'string' ? { authorId: p.authorId } : {}),
    ...(typeof p.authorUsername === 'string' ? { authorUsername: p.authorUsername } : {}),
    ...(typeof p.model === 'string' ? { model: p.model } : {}),
    ...(p.mode === 'platform' || p.mode === 'private' ? { mode: p.mode } : {}),
    ...(typeof p.codeHash === 'string' ? { codeHash: p.codeHash } : {})
  }
  return {
    id: r.id,
    prompt: r.prompt,
    code: r.code,
    createdAt: new Date(r.created_at).getTime(),
    ...(r.parent_id ? { parentId: r.parent_id } : {}),
    ...(r.usage ? { usage: r.usage as unknown as TokenUsage } : {}),
    provenance
  }
}

export interface CommitInput {
  /** What was asked for — the chat turn's message, or a label for a hand edit. */
  prompt: string
  /** The serialized bot document this commit contains. */
  code: string
  origin: BotVersionOrigin
  usage?: TokenUsage | null
  /** Explicit parent. Defaults to whatever is active at commit time. */
  parentId?: string
}

export interface UseBotVersions {
  /** Every commit for this bot, newest first — the order the rail draws. */
  history: ComputedRef<BotVersion[]>
  /** The version the bot is RUNNING (`bots.active_version`), or null before the first
   *  commit exists. */
  activeVersion: ComputedRef<BotVersion | null>
  activeVersionId: ComputedRef<string | null>
  /** The running configuration as a document — from the active version when there is one,
   *  and from the row itself for a bot that predates versions. Never null for a saved bot,
   *  which is what lets every reader treat "the source" as one thing. */
  activeDoc: ComputedRef<BotDoc | null>
  /** `activeDoc` serialized: what the editor opens and what `isModified` compares against. */
  activeCode: ComputedRef<string>
  loading: Ref<boolean>
  loaded: ComputedRef<boolean>
  error: Ref<string | null>
  /** Whether the given editor draft differs from the running configuration. */
  isModified(draft: string): boolean
  /** Read this bot's history, minting the first version from the row when it has none. */
  load(): Promise<void>
  /** Append a commit AND make it the running configuration. Resolves to the new version,
   *  or null when the document is invalid / the write failed (`error` says which). */
  commit(input: CommitInput): Promise<BotVersion | null>
  /** Roll the bot back to a previous commit: it becomes the running configuration.
   *  Resolves false when that version no longer exists. */
  restore(versionId: string): Promise<boolean>
  /** Delete a commit. Refuses the running one — a bot must always have a version that
   *  explains the configuration it is executing. */
  discard(versionId: string): Promise<boolean>
}

export function useBotVersions(botId: () => string | null): UseBotVersions {
  const supabase = useSupabaseClient<Database>()
  const { userId, profile } = useAuth()
  const { mode, model } = useApiKey()
  const store = useBots()

  // Keyed by bot id in ONE shared map rather than a per-id useState key: the panel switches
  // between bots freely, and useState keys are created for the lifetime of the app.
  const byBot = useState<Record<string, BotVersion[]>>('bot-versions', () => ({}))
  const loadedIds = useState<Record<string, boolean>>('bot-versions-loaded', () => ({}))
  const loading = useState<boolean>('bot-versions-loading', () => false)
  const error = ref<string | null>(null)

  const row = computed<BotRow | null>(() => {
    const id = botId()
    return id ? (store.bots.value.find((b) => b.id === id) ?? null) : null
  })

  const versions = computed<BotVersion[]>(() => {
    const id = botId()
    return id ? (byBot.value[id] ?? []) : []
  })

  const history = computed(() => newestFirst(versions.value))
  const loaded = computed(() => {
    const id = botId()
    return !!id && !!loadedIds.value[id]
  })

  const activeVersion = computed(() => activeBotVersion(versions.value, row.value?.active_version))
  const activeVersionId = computed(() => activeVersion.value?.id ?? null)

  /**
   * The running configuration.
   *
   * The fallback to the ROW is not a nicety — it is what makes this shippable against a
   * fleet of bots created before versions existed. Such a bot has no commits, and its
   * configuration is exactly what the `bots` row says. `load()` mints a first version from
   * this same document, so the fallback is only ever read before that has happened.
   */
  const activeDoc = computed<BotDoc | null>(() => {
    const v = activeVersion.value
    if (v) {
      const parsed = parseBotDoc(v.code)
      if (parsed.ok) return parsed.doc
      // A stored version that no longer parses (hand-edited in the database, or written by
      // a newer client) must not blank the editor: fall through to the row, which is what
      // is actually running either way.
    }
    return row.value ? rowToDoc(row.value) : null
  })

  const activeCode = computed(() => {
    const doc = activeDoc.value
    return doc ? serializeBotDoc(doc) : ''
  })

  function isModified(draft: string): boolean {
    if (!draft.trim()) return false
    return draft.trim() !== activeCode.value.trim()
  }

  /** Who committed, stamped at commit time and never rewritten — usernames are settable,
   *  so resolving the author by a live join would silently rewrite history on a rename. */
  function stamp(origin: BotVersionOrigin): BotVersionProvenance {
    return {
      origin,
      ...(userId.value ? { authorId: userId.value } : {}),
      ...(profile.value?.username ? { authorUsername: profile.value.username } : {}),
      ...(origin === 'ai' ? { model: model.value, mode: mode.value } : {})
    }
  }

  async function fetchVersions(id: string): Promise<BotVersion[]> {
    const { data, error: err } = await supabase
      .from('bot_versions')
      .select('*')
      .eq('bot_id', id)
      .order('created_at', { ascending: false })
      .limit(MAX_BOT_VERSIONS)
    if (err) throw new Error(err.message)
    return (data ?? []).map(rowToVersion)
  }

  function setVersions(id: string, list: BotVersion[]) {
    byBot.value = { ...byBot.value, [id]: list }
    loadedIds.value = { ...loadedIds.value, [id]: true }
  }

  async function load(): Promise<void> {
    const id = botId()
    if (!id || !userId.value) return
    loading.value = true
    error.value = null
    try {
      const list = await fetchVersions(id)
      setVersions(id, list)
      // A bot that predates versions gets its history STARTED from what it is running,
      // rather than beginning at its next edit with no record of how it got here. The
      // first commit is honest about what it is: a manual one, labelled as imported.
      if (!list.length && row.value) {
        const minted = await insertVersion(id, {
          prompt: '(existing configuration)',
          code: serializeBotDoc(rowToDoc(row.value)),
          origin: 'manual'
        })
        if (minted) {
          setVersions(id, [minted])
          await store.update(id, { activeVersion: minted.id })
        }
      }
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Could not load the bot history'
    } finally {
      loading.value = false
    }
  }

  /** The raw insert. Kept separate from `commit` so the first-version mint can reuse it
   *  without also re-writing the row it was just read from. */
  async function insertVersion(id: string, input: CommitInput): Promise<BotVersion | null> {
    if (!userId.value) return null
    const provenance: BotVersionProvenance = { ...stamp(input.origin), codeHash: hashBotSource(input.code) }
    const { data, error: err } = await supabase
      .from('bot_versions')
      .insert({
        bot_id: id,
        user_id: userId.value,
        prompt: input.prompt.slice(0, 4000),
        code: input.code,
        parent_id: input.parentId ?? activeVersionId.value ?? null,
        usage: (input.usage ?? null) as unknown as Json,
        provenance: provenance as unknown as Json
      })
      .select('*')
      .single()
    if (err || !data) {
      error.value = err?.message ?? 'Could not save this version'
      return null
    }
    return rowToVersion(data)
  }

  async function commit(input: CommitInput): Promise<BotVersion | null> {
    const id = botId()
    if (!id) return null
    error.value = null

    // Validate BEFORE writing anything. A version is a record of a configuration that
    // could run; committing one the executor would reject would put a lie in the history
    // and leave the row and the rail disagreeing about what the bot is.
    const parsed = parseBotDoc(input.code)
    if (!parsed.ok) {
      error.value = parsed.error
      return null
    }
    // Re-serialize from the parsed document rather than storing the user's keystrokes:
    // the stored text is then canonical, so its hash is comparable with every other copy
    // and a reformat is not a commit.
    const code = serializeBotDoc(parsed.doc)

    const version = await insertVersion(id, { ...input, code })
    if (!version) return null

    // The SECOND write, and the one that makes a commit mean something: the `bots` row is
    // what the cloud scheduler reads. Until this lands the bot is still running the old
    // configuration, however the history reads.
    try {
      await store.update(id, { ...docToRowPatch(parsed.doc), activeVersion: version.id })
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Saved the version but could not apply it'
      // Keep the version in the list anyway: it exists in the database, and hiding it
      // would leave a commit nobody can see or restore from.
    }

    const next = [version, ...versions.value]
    setVersions(id, next.slice(0, MAX_BOT_VERSIONS))
    // The overflow is pruned in the database too, or a long-lived bot would keep rows the
    // client can no longer reach. Fire-and-forget: losing this race costs storage, not
    // correctness, and it must never fail a commit.
    if (next.length > MAX_BOT_VERSIONS) {
      const doomed = next.slice(MAX_BOT_VERSIONS).map((v) => v.id)
      void supabase.from('bot_versions').delete().in('id', doomed)
    }
    return version
  }

  async function restore(versionId: string): Promise<boolean> {
    const id = botId()
    if (!id) return false
    error.value = null
    const target = versions.value.find((v) => v.id === versionId)
    if (!target) {
      error.value = 'That version is no longer available'
      return false
    }
    const parsed = parseBotDoc(target.code)
    if (!parsed.ok) {
      error.value = parsed.error
      return false
    }
    try {
      // Restoring writes the row and moves the pointer — it does NOT mint a new commit.
      // The history is a record of what was authored; rolling back is navigation, and a
      // rail that grew a node every time someone looked at an older one would stop being
      // readable exactly when it is most needed.
      await store.update(id, { ...docToRowPatch(parsed.doc), activeVersion: versionId })
      return true
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Could not restore that version'
      return false
    }
  }

  async function discard(versionId: string): Promise<boolean> {
    const id = botId()
    if (!id) return false
    if (versionId === activeVersionId.value) {
      error.value = 'That version is the one running'
      return false
    }
    const { error: err } = await supabase.from('bot_versions').delete().eq('id', versionId)
    if (err) {
      error.value = err.message
      return false
    }
    setVersions(id, versions.value.filter((v) => v.id !== versionId))
    return true
  }

  return {
    history,
    activeVersion,
    activeVersionId,
    activeDoc,
    activeCode,
    loading,
    loaded,
    error,
    isModified,
    load,
    commit,
    restore,
    discard
  }
}
