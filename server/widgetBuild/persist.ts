// Writing a finished build into the user's replicated widget record (user_docs): read the
// assembled record, append the version + settled turn, and finish a generation end to end.
// See server/utils/widgetBuildJobs.ts.

import type { Json } from '~/types/database.types'
import type { WidgetChatAction, WidgetChatMessage, WidgetRecord, WidgetVersion } from '~/widgets/db'
import { parseAssistantOptions } from '../../app/codegen/widgetPrompt'
import type { WidgetTurnEvent } from '../../app/codegen/turnEvents'
import { sanitizeCode, sanitizeTree } from '../../app/codegen/sanitize'
import { withHeadAssets } from '../../app/widgets/assets'
import { commitFields, versionFiles, type WidgetFile } from '../../app/widgets/files'
import { DEFAULT_CODEGEN_MODEL } from '../../app/codegen/config'
import { totalTokens, type TokenUsage } from '../../app/codegen/usage'
import { newId } from '../../app/widgets/db/prune'
import { WIDGET_CHILD_SEP } from '../../app/sync/docTypes'
import type { CreditGate } from '../utils/billing/credits'
import { finishBuildOnline } from '../utils/widgetApps/finishBuild'
import { resolveCommitLineage } from '../../app/widgets/lineage'
import { hashWidgetFiles } from '../../app/widgets/db/codeHash'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import { headHasTitle, nameUnnamedWidget } from '../utils/widgetAutoTitle'
import { pushBuiltCommit, repoPushFor, type BuiltCommitPush } from '../utils/widgetRepoPush'
import { pgSafe } from '../../app/sync/pgSafe'
import type { Db } from './types'
import { markJobDone } from './jobs'

/**
 * Read the user's replicated widget record, ASSEMBLED from the three collections a
 * widget is stored as: the 'widget' head, one 'widget-version' doc per version and one
 * 'widget-chat' doc per message (see WIDGET_CHILD_SEP in app/sync/docTypes).
 *
 * Returns undefined when absent, null when TOMBSTONED (widget was deleted).
 *
 * Pre-split heads still carry `versions`/`chat` inline; those are used as a fallback,
 * exactly as the client's assembleRecord does, so this server keeps working against
 * accounts that have not been touched since the split.
 */
export async function readWidgetDoc(db: Db, userId: string, widgetId: string): Promise<WidgetRecord | undefined | null> {
  const childPrefix = `${widgetId}${WIDGET_CHILD_SEP}`
  const [head, children] = await Promise.all([
    db
      .from('user_docs')
      .select('data, deleted')
      .eq('user_id', userId)
      .eq('collection', 'widget')
      .eq('doc_id', widgetId)
      .maybeSingle(),
    db
      .from('user_docs')
      .select('collection, doc_id, data, deleted')
      .eq('user_id', userId)
      .in('collection', ['widget-version', 'widget-chat'])
      .like('doc_id', `${childPrefix}%`)
  ])
  if (head.error) throw new Error(`widget doc read failed: ${head.error.message}`)
  if (children.error) throw new Error(`widget child docs read failed: ${children.error.message}`)
  if (head.data?.deleted) return null

  const inline = (head.data?.data ?? undefined) as WidgetRecord | undefined
  const versions: WidgetVersion[] = []
  const chat: { seq: number, message: WidgetChatMessage }[] = []
  for (const row of children.data ?? []) {
    if (row.deleted) continue
    if (row.collection === 'widget-version') {
      const v = (row.data as { version?: WidgetVersion } | null)?.version
      if (v) versions.push(v)
    } else {
      const d = row.data as { seq?: number, message?: WidgetChatMessage } | null
      if (d?.message) chat.push({ seq: Number(d.seq ?? 0), message: d.message })
    }
  }
  if (!head.data && !versions.length && !chat.length) return undefined

  versions.sort((a, b) => a.createdAt - b.createdAt)
  chat.sort((a, b) => a.seq - b.seq)
  const mergedChat = chat.length ? chat.map((c) => c.message) : (inline?.chat ?? [])
  return {
    ...(inline ?? { widgetId, versions: [], activeVersionId: null }),
    widgetId,
    versions: versions.length ? versions : (inline?.versions ?? []),
    activeVersionId: inline?.activeVersionId ?? null,
    ...(mergedChat.length ? { chat: mergedChat } : {})
  }
}

/**
 * The reply a turn already has in the thread, or null when it has none yet. Only a SETTLED
 * reply counts: the client stamps a failed or interrupted turn's own stub with the same
 * turnId and `retryable: true` (see persistBuildResult), and that is not an answer.
 */
export function settledTurn(record: WidgetRecord, turnId: string): { versionId: string | null } | null {
  const chat = record.chat ?? []
  if (!chat.some((m) => m.turnId === turnId && m.role === 'assistant' && !m.retryable)) return null
  return { versionId: chat.find((m) => m.turnId === turnId && m.versionId)?.versionId ?? null }
}

/**
 * Whether a due job's turn already has its settled reply in the thread. Its build finished
 * and the client persisted the result, but the job never got its 'done' (an ack lost to a
 * closed tab, or a failed write), so the lease ran out. Re-running that turn costs the user
 * the whole turn again, and the result is then thrown away anyway by persistBuildResult's
 * idempotency check. Worse, by then the user has often sent a newer turn, and the re-run
 * acts on the backend behind it. A failed read answers null: the sweep then runs the job,
 * as it always has.
 */
export async function turnAlreadySettled(
  db: Db,
  job: { user_id: string, widget_id: string, turn_id?: string | null }
): Promise<{ versionId: string | null } | null> {
  if (!job.turn_id) return null
  try {
    const record = await readWidgetDoc(db, job.user_id, job.widget_id)
    return record ? settledTurn(record, job.turn_id) : null
  } catch {
    return null
  }
}

/** How many chat messages the widget already has, so appended messages get the next
 *  `seq` values (thread order is carried explicitly — message ids are uuids). */
function nextChatSeq(record: WidgetRecord): number {
  return (record.chat ?? []).length
}

/**
 * Put a server-started turn's prompt into the widget's thread NOW, before the build
 * runs — so every open device shows what was asked (and by whom) while it builds,
 * instead of a box that just thinks. persistBuildResult recognises the turn by its id
 * and doesn't add it again. Best effort: a failed write only means the prompt arrives
 * with the result, as before.
 */
export async function recordUserTurn(
  db: Db,
  args: { userId: string, widgetId: string, text: string, turnId: string, via?: 'copilot' }
): Promise<void> {
  try {
    const record = await readWidgetDoc(db, args.userId, args.widgetId)
    if (!record) return
    if ((record.chat ?? []).some((m) => m.turnId === args.turnId && m.role === 'user')) return
    const message: WidgetChatMessage = {
      id: newId(),
      role: 'user',
      content: args.text,
      at: Date.now(),
      author: { id: args.userId },
      turnId: args.turnId,
      ...(args.via ? { via: args.via } : {})
    }
    await db.from('user_docs').upsert({
      user_id: args.userId,
      collection: 'widget-chat',
      doc_id: `${args.widgetId}${WIDGET_CHILD_SEP}${message.id}`,
      data: pgSafe({ widgetId: args.widgetId, seq: nextChatSeq(record), message }) as unknown as Json,
      deleted: false,
      origin: 'server:widget-build'
    }, { onConflict: 'user_id,collection,doc_id' })
  } catch (err) {
    console.warn('[widget-build] could not record the user turn up front', err)
  }
}

/**
 * Persist a detached build outcome into the replicated widget record: append the
 * version (when the turn built one), ensure the user turn exists (the client's
 * send-time persist usually flushed it, but a fast close can outrun the outbox),
 * and append the settled assistant message. Written with a server origin so every
 * device's replicator treats it as a foreign change and pulls it.
 */
export async function persistBuildResult(
  db: Db,
  args: {
    userId: string
    widgetId: string
    userText: string
    text: string
    code: string | null
    files?: WidgetFile[] | null
    thinking: string
    actions: WidgetChatAction[]
    /** The turn's timeline, as the transcript renders it (see ~/codegen/turnEvents). */
    events?: WidgetTurnEvent[]
    usage: TokenUsage | null
    durationMs: number
    /** Model that produced this turn, for the usage event. */
    model?: string
    /** The turn's idempotency key. When the stored thread already contains a message
     *  stamped with it, this turn was already persisted and nothing is appended. */
    turnId?: string | null
    /** The API the model declared this turn: stored on the head with the turn. */
    apiSpec?: WidgetApiSpec | null
  }
): Promise<{ versionId: string | null, needsTitle?: boolean, lineageId?: string | null, repoPush?: BuiltCommitPush | null }> {
  const existing = await readWidgetDoc(db, args.userId, args.widgetId)
  if (existing === null) throw new Error('widget was deleted')
  const record: WidgetRecord = existing
    ? structuredClone(existing)
    : { widgetId: args.widgetId, versions: [], activeVersionId: null }

  // IDEMPOTENCY. A rescue of a run that actually SUCCEEDED used to append a second
  // identical version and a second assistant reply, and charge again: the attached run
  // could complete while markJobDone failed (its error was only logged) or while cancel()
  // never fired (silent TCP death, device sleep), leaving the row 'running' until its
  // lease expired and the sweep re-ran the whole turn. De-duping "only the user turn" was
  // not enough, because the give-away is the ASSISTANT side. The turn id makes it explicit.
  //
  // `!m.retryable` matters: the client stamps a failed/interrupted turn's own stub
  // assistant message with the SAME turnId and `retryable: true` before it can know a
  // detached rescue is still in flight (see useWidgetChat.ts's send() catch racing
  // useWidgetBuildJobs' async mirror refresh). Treating that stub as "already persisted"
  // silently discarded the real, successful rescue result underneath it — the job still
  // flipped to 'done', but nothing durable ever got the real answer. No genuinely-settled
  // turn (ask-only or built, with or without lint warnings) ever sets `retryable`, so this
  // stays a clean discriminator between "really done" and "a client gave up on this turn."
  if (args.turnId) {
    const already = settledTurn(record, args.turnId)
    if (already) return already
  }

  const writes: { collection: string, doc_id: string, data: Json }[] = []

  // Version append — ONE new 'widget-version' doc; no other version is rewritten, so a
  // concurrent append from a device cannot be clobbered by this one (or vice versa).
  let version: WidgetVersion | null = null
  if (args.code) {
    // HEAD WINS for file pointers (~/widgets/assets): the build's tree is a snapshot of the
    // version it started from, so without this a file the user uploaded, edited or removed
    // while the build ran — or a pointer an MCP client's whole-tree write fabricated — would
    // land in the commit. A tree with no pointers on either side passes through untouched.
    const headVersion = record.versions.find((v) => v.id === record.activeVersionId)
    const resultTree = withHeadAssets(
      versionFiles(commitFields({ code: args.code, files: args.files ?? undefined })),
      headVersion ? versionFiles(headVersion) : null
    )
    // Same helper the three client drivers use, so a version written by a rescued
    // background build is indistinguishable from one a connected client wrote.
    const fields = commitFields({ files: resultTree })
    version = {
      id: newId(),
      prompt: args.userText || '(chat edit)',
      ...fields,
      createdAt: Date.now(),
      parentId: record.activeVersionId ?? undefined,
      usage: args.usage ?? undefined
    }
    // Stamped as a client's commit stamps them. A deploy needs the lineage, and a widget whose
    // first version came from a background build otherwise never gets one: the Deploy button
    // and every API publish then refuse a widget that plainly exists.
    version.provenance = { origin: 'ai', mode: 'platform', authorId: args.userId, ...(args.model ? { model: args.model } : {}), codeHash: hashWidgetFiles(versionFiles(fields)) }
    record.lineage = resolveCommitLineage(record, version, newId)
    record.activeVersionId = version.id
    writes.push({
      collection: 'widget-version',
      doc_id: `${args.widgetId}${WIDGET_CHILD_SEP}${version.id}`,
      data: { widgetId: args.widgetId, version } as unknown as Json
    })
  }

  // Thread append — mirrors useWidgetChat.send's settled patch + persist, as per-message
  // docs so two writers append instead of overwriting.
  let seq = nextChatSeq(record)
  const chatDoc = (message: WidgetChatMessage) => {
    writes.push({
      collection: 'widget-chat',
      doc_id: `${args.widgetId}${WIDGET_CHILD_SEP}${message.id}`,
      data: { widgetId: args.widgetId, seq: seq++, message } as unknown as Json
    })
  }

  // Was "is the LAST message this user turn" — safe only while a rescue only ever ran
  // against a thread still ending on the user turn. Now that the idempotency check above
  // can see past a poisoned retryable stub, that stub (an assistant message) can be the
  // last one, so the old check would re-append a duplicate user turn underneath it. Scan
  // by turnId instead wherever we have one; keep the old positional check as the fallback
  // for the (theoretical) turnId-less caller.
  const hasUserTurn = args.turnId
    ? (record.chat ?? []).some((m) => m.turnId === args.turnId && m.role === 'user')
    : (() => {
        const last = (record.chat ?? [])[(record.chat ?? []).length - 1]
        return !!last && last.role === 'user' && last.content === args.userText
      })()
  // Dated and attributed like a turn the client would have written (the rescue used to
  // leave both out, so a background-built turn read as undated and anonymous).
  const now = Date.now()
  const author = { id: args.userId }
  if (args.userText && !hasUserTurn) {
    chatDoc({ id: newId(), role: 'user', content: args.userText, at: now, author, ...(args.turnId ? { turnId: args.turnId } : {}) })
  }
  const { content, options } = parseAssistantOptions(args.text)
  chatDoc({
    id: newId(),
    role: 'assistant',
    content: content || args.text,
    at: now,
    author,
    options: options.length ? options : undefined,
    actions: args.actions.length ? args.actions : undefined,
    events: args.events?.length ? args.events : undefined,
    thinking: args.thinking.trim() || undefined,
    usage: args.usage && totalTokens(args.usage) > 0 ? args.usage : undefined,
    durationMs: args.durationMs,
    ...(args.turnId ? { turnId: args.turnId } : {}),
    ...(version
      ? {
          builtVersion: true,
          versionId: version.id,
          ...(version.provenance?.commitId ? { commitId: version.provenance.commitId } : {}),
          builtAt: version.createdAt
        }
      : {})
  })

  // The head carries only the active pointer (+ whatever it already had). Spread the
  // existing head so nothing it holds — meta, provenance — is dropped, and strip the
  // legacy inline arrays now that the content lives in child docs.
  const head: WidgetRecord = { ...record, versions: [], activeVersionId: record.activeVersionId }
  delete (head as { chat?: unknown }).chat
  if (args.apiSpec?.controllers?.length) head.api = args.apiSpec
  writes.push({ collection: 'widget', doc_id: args.widgetId, data: head as unknown as Json })

  // Record the SPEND as a replicated usage event, exactly as the client path does via
  // recordUsage. Detached builds wrote nothing here, so every background/rescued build was
  // missing from Account → Usage and from the per-version token display: the credit ledger
  // knew about the charge but the user's own spend history did not, and the two disagreed
  // for precisely the builds the user never watched happen.
  if (args.usage && totalTokens(args.usage) > 0) {
    const usageId = newId()
    writes.push({
      collection: 'usage',
      doc_id: usageId,
      data: {
        id: usageId,
        time: Date.now(),
        kind: 'widget',
        // A detached run always goes through the platform proxy — a BYOK turn cannot be
        // re-run server-side (the key never leaves the user's browser).
        mode: 'platform',
        model: args.model ?? '',
        label: (args.userText || '(background build)').slice(0, 200),
        widgetId: args.widgetId,
        ...(version ? { versionId: version.id } : {}),
        usage: args.usage
      } as unknown as Json
    })
  }

  const { error } = await db.from('user_docs').upsert(
    writes.map((w) => ({
      user_id: args.userId,
      collection: w.collection,
      doc_id: w.doc_id,
      // jsonb-safe, as the client outbox writes it: one NUL in a tool row must not fail the
      // whole turn's write (and with it the version the build produced).
      data: pgSafe(w.data),
      deleted: false,
      // A non-tab origin: every device's replicator sees a foreign change and pulls.
      origin: 'server:widget-build'
    })),
    { onConflict: 'user_id,collection,doc_id' }
  )
  if (error) throw new Error(`widget doc write failed: ${error.message}`)
  // The widget's FIRST version, on a head nobody has named: the client that would
  // have named it is gone (see widgetAutoTitle.ts), so the caller names it here.
  const needsTitle = !!version && !version.parentId && !headHasTitle(head)
  return {
    versionId: version?.id ?? null,
    needsTitle,
    lineageId: head.lineage?.id ?? null,
    // The widget's live public repo, when it has one: the new commit goes there too.
    repoPush: repoPushFor(head, version, args.userId)
  }
}

/**
 * Finish a generation whose LLM call has already resolved: settle the credit gate,
 * reject a genuinely empty turn (nothing to persist), persist the result, and mark
 * the job done.
 *
 * Extracted from runBuildJob's own success/catch tail so the sweep's detached re-run
 * and the route's bounded "finish it here instead of throwing the work away and
 * waiting for the next sweep tick" path (see generate.post.ts's cancel() handler) share
 * ONE implementation — including the turn-id idempotency guarantee in persistBuildResult.
 * `gate.finish` is idempotent (safe to call more than once; only the first call settles
 * anything), so the caller's own catch calling it again after this rethrows is harmless.
 */
export async function finishGenerationResult(
  db: Db,
  gate: CreditGate,
  job: { id: string; user_id: string; widget_id: string; turn_id?: string | null; payer_id?: string | null },
  args: {
    label: string
    userText: string
    model?: string
    turnId?: string | null
    text: string
    code: string | null
    files?: WidgetFile[] | null
    apiSpec?: WidgetApiSpec | null
    /** The Cloudflare env bag, where the deploy finds its engine. */
    env?: Record<string, unknown> | null
    thinking: string
    actions: WidgetChatAction[]
    events?: WidgetTurnEvent[]
    /** THIS slice's spend — what the gate settles. */
    usage: TokenUsage
    /** The whole turn's spend across slices — what the stored message and the usage event
     *  show. Defaults to `usage` (a turn that ran in one slice). */
    persistUsage?: TokenUsage
    outChars: number
    durationMs: number
  }
): Promise<{ versionId: string | null }> {
  try {
    await gate.finish({ usage: args.usage, outChars: args.outChars, label: args.label })
    const shownUsage = args.persistUsage ?? args.usage

    // NOTHING came back — no prose, no code. Recording that as a finished build writes
    // a blank assistant turn into the durable thread and marks the job done, so every
    // device hydrates an empty bubble that nothing will ever repair: the sweep only
    // rescues jobs that are queued or whose lease expired. Throw instead, so this
    // attempt is retried and, if it keeps coming back empty, ends as a stated failure
    // the user can retry from the chat.
    if (!args.text.trim() && !args.code) {
      throw new Error('the model produced no reply and no widget code')
    }

    const { versionId, needsTitle, lineageId, repoPush } = await persistBuildResult(db, {
      userId: job.user_id,
      widgetId: job.widget_id,
      // Carry the turn's idempotency key so a SECOND rescue of the same turn recognizes it
      // as already recorded and appends nothing (rather than a duplicate version + reply).
      turnId: job.turn_id ?? args.turnId ?? null,
      model: args.model ?? DEFAULT_CODEGEN_MODEL,
      userText: args.userText,
      text: args.text,
      code: args.code ? sanitizeCode(args.code) : null,
      // The tree, not just the entry: a rescued or detached build that dropped it here
      // stored index.js alone, with its imports pointing at files that never landed.
      files: args.files?.length ? sanitizeTree(args.files) : null,
      apiSpec: args.apiSpec,
      thinking: args.thinking,
      actions: args.actions,
      events: args.events,
      usage: totalTokens(shownUsage) > 0 ? shownUsage : null,
      durationMs: args.durationMs
    })
    await markJobDone(db, job.id, versionId)
    // The owner's open-source widget is a live repo: file this commit there (best effort).
    await pushBuiltCommit(db, job.user_id, repoPush ?? null)
    // After the job is done, never before: a name is cosmetic and must not hold the
    // build up. Best effort — nameUnnamedWidget never throws and never overwrites one.
    if (needsTitle) {
      await nameUnnamedWidget(db, {
        userId: job.user_id,
        payerId: job.payer_id,
        widgetId: job.widget_id,
        prompt: args.userText
      })
    }
    // A guest's build on someone else's screen starts nothing on the owner's account.
    if (!job.payer_id || job.payer_id === job.user_id) {
      await finishBuildOnline({
        supabase: db,
        env: args.env,
        userId: job.user_id,
        widgetId: job.widget_id,
        versionId,
        files: args.files,
        lineageId,
        apiSpec: args.apiSpec
      })
    }
    return { versionId }
  } catch (err) {
    await gate.finish({ usage: args.usage, outChars: args.outChars, label: args.label })
    throw err
  }
}
