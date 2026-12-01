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

import type { WidgetTurnEvent } from '~/codegen/turnEvents'
import { openDB, type IDBPDatabase } from 'idb'
import { safeIdbWrite, surfaceStorageError } from '~/utils/persistence/safeStorage'
import { broadcastStoreChange, emitStoreChangeLocally } from '~/utils/persistence/crossTab'
import { isCloudMode } from '~/sync/mode'
import * as cloud from '~/sync/cloudDb'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import { normalizeWidgetAppState, type WidgetAppState } from '~/widgets/apps/record'
import { collectWidgetIcons, type WidgetIconSpec } from '~/widgets/widgetIcon'
import type { WidgetPwaIdentity } from '~/widgets/pwa/identity'
import * as collab from '~/sync/collabDb'
import { unregisterCollabWidget, widgetCollabId } from '~/sync/collabRouting'
import { flushCollabOutbox } from '~/sync/collabOutbox'
import { MAX_CHAT_MESSAGES as _MAX_CHAT, MAX_DRAFT_CHARS, MAX_LOGS as _MAX_LOGS, newId, pruneVersions } from './prune'
import { plainWidgetChat } from './plainChat'
import { applyLibraryHistoryPatch, type LibraryHistoryPatch } from './libraryMerge'
import { hashWidgetCode, hashWidgetFiles } from './codeHash'
import { commitFields, versionFiles, type WidgetFile } from '~/widgets/files'
import type { TokenUsage } from '~/codegen/usage'
import type { AssetOrigin, ScreenPayload } from '~/marketplace/assetTypes'
import { newLineage, resolveCommitLineage, type WidgetLineage } from '~/widgets/lineage'
import { ancestryAfterPrune, type PublicCommit } from '~/widgets/history'
import { cloneVersionsForCopy } from '~/widgets/commit'
import { commitIdOf, publicCommitIdOf } from '~/widgets/commitId'
import type { WidgetIconPending } from '~/widgets/iconChoice'
import type { WidgetRepoLink } from '~/widgets/repo/types'
import { titledMeta, withAuthorCategory, withKeptTitle } from './meta'
import { MAX_WIDGET_DATA_CALLS, type WidgetDataCall } from '~/widgets/dataSignature'
import { beginWidgetDataOperation } from './operationScope'
import type { WidgetDataArchiveBinding } from '~/widgets/dataCollab/archiveBinding'

export { newId, pruneVersions } from './prune'
export { titledMeta, withAuthorCategory, withKeptTitle } from './meta'
export { mergeChatThreads } from './plainChat'
export type { LibraryHistoryPatch } from './libraryMerge'

export interface WidgetVersion {
  id: string
  prompt: string
  /**
   * The ENTRY module's source — and, for the one-file widgets that are still the
   * overwhelming majority, the whole widget.
   *
   * Kept REQUIRED and always written, even once `files` is the real source of truth. It is
   * what every already-published marketplace artifact carries, what the Postgres publish
   * sanitizers rebuild field-by-field, and what a client running an older deploy will read.
   * A stale reader handed a multi-file widget therefore runs index.js and fails on its first
   * unresolved import — a real, legible error in the Logs tab — rather than rendering a
   * blank tile with nothing to explain it.
   *
   * Do not read this directly to INSPECT a widget: `versionFiles()` / `scannableCode()` in
   * ~/widgets/files are the accessors, and using `code` where a scanner belongs silently
   * stops seeing everything outside the entry file.
   */
  code: string
  /**
   * The widget's source tree, when it has more than the entry file. Absent on every version
   * written before repos existed and on any widget that is still a single module — see
   * `versionFiles()`, which is the total read adapter over both shapes.
   *
   * An ARRAY, not a record: Postgres jsonb does not preserve object key order, so a record
   * would come back from user_docs ordered differently than it went in and the tree's content
   * hash would disagree between privacy mode and cloud mode. See ~/widgets/files.
   *
   * NOTE ON SIZE: this does not make history sparse. A version has always stored its complete
   * source and still does; the cap simply rises from one module to MAX_TREE_CHARS. Files exist
   * to make an EDIT cost the size of the edit, not to shrink storage.
   */
  files?: WidgetFile[]
  createdAt: number
  parentId?: string
  /** Tokens spent generating this version — absent on manual saves and on
   *  versions that predate usage accounting. */
  usage?: TokenUsage
  /**
   * ATTRIBUTION. Who/what produced this version, stamped at commit time and never
   * rewritten. Absent on versions committed before provenance existed.
   *
   * Requirement: a widget's code history must be immutable and attributable — with a
   * timestamp, a user, the tokens it cost, and a stable identity that survives being
   * copied, installed, modified and republished by someone else. `createdAt` + `usage`
   * covered two of those; everything else lives here.
   *
   * Note what this is NOT: it is not a security claim. It is written by the client, so it
   * says "this client asserts X" — the authoritative, non-forgeable record of a PUBLISHED
   * version is the marketplace_assets row, which the database stamps server-side.
   */
  provenance?: WidgetVersionProvenance
}

/** How a version came to exist. */
export type WidgetVersionOrigin =
  /** An AI build turn (chat or one-shot generation). */
  | 'ai'
  /** Hand-written in the code editor. */
  | 'manual'
  /** Materialised by copying/deploying/installing an existing widget. */
  | 'import'
  /** Written in place over a previously committed version (legacy; see updateVersionCode). */
  | 'amend'

export interface WidgetVersionProvenance {
  /** Where this version came from. Distinguishes a hand-written version from an AI build —
   *  previously indistinguishable, because saveCode reused the PREVIOUS version's prompt and
   *  left `usage` absent, so the history showed an AI prompt above hand-written code. */
  origin: WidgetVersionOrigin
  /** The account that committed it (profiles.id). Absent in privacy mode / signed out. */
  authorId?: string
  /** Username AS IT WAS at commit time. Denormalized on purpose: usernames are
   *  user-settable, so a live join would silently rewrite the history of who wrote what. */
  authorUsername?: string
  /** Model + AI mode that produced it, for `origin: 'ai'`. */
  model?: string
  mode?: 'platform' | 'private'
  /**
   * This commit is where the widget FORKED: the first change made by someone who is
   * not the author of the history above it (see ~/widgets/lineage).
   *
   * Kept on the version, not just on the record's lineage, because the fork point has
   * to survive being copied again — an installer of this copy reads the version list
   * and must still be able to see where the split happened, and under whom.
   */
  fork?: boolean
  /** Content hash of `code` (see hashWidgetCode). Detects tampering and lets two copies of
   *  the same code be recognized as the same code even though their ids differ — version ids
   *  are re-minted on every copy, so they cannot serve as a cross-user identity. */
  codeHash?: string
  /**
   * The commit's own name — `<codeHash>-<createdAt hex>` (see ~/widgets/commitId). The same
   * on every copy, unlike `WidgetVersion.id`. Absent on versions committed before it was
   * stamped; `commitIdOf()` derives the identical value for those.
   */
  commitId?: string
  /** The commit this one was built on: the tree edge, which survives the copy that
   *  re-mints `parentId`. Absent on a widget's first commit. */
  parentCommitId?: string
  /** The repo (lineage id) this commit was made in — see ~/widgets/commit. */
  lineageId?: string
  /** Its number: unique and increasing within its lineage, 0-based (`v0` is the first
   *  build). See ~/widgets/commit for how forks and branches are numbered. */
  n?: number
  /** The published marketplace version this one descends from, when the widget was
   *  installed from the marketplace. Carries the lineage across USERS, which nothing else
   *  in the record can express. */
  upstream?: {
    assetId: string
    version: number
    authorId?: string
    authorUsername?: string
  }
}

/** One recorded step the widget agent took during a turn (recognizing/reading a
 *  connector reference, searching the web, writing the widget). Persisted on the
 *  chat message so the transcript of what the agent DID survives reloads + cloud
 *  sync, not just the live "what it's doing" feed. */
export interface WidgetChatAction {
  /** Drives the icon/label. 'connector' = read a venue reference (recognized a
   *  connector); 'web-search' = an Anthropic web_search; 'api-search' = looked a
   *  topic up in the keyless Public APIs directory; 'probe' = verified a
   *  public endpoint with probe_url; 'writing' = wrote the widget module;
   *  'thinking' = a reasoning pass. */
  kind: 'connector' | 'web-search' | 'api-search' | 'probe' | 'writing' | 'thinking'
  /** Short detail: venue name, search query, probed host, etc. */
  detail?: string
  /** Web-search results, when kind === 'web-search'. */
  results?: { title: string; url: string }[]
  /** False while the step is in flight, true once it settled. */
  done?: boolean
}

/** A file the user staged onto a chat turn (a screenshot to copy, a PDF spec, a
 *  markdown brief). ONLY the metadata is persisted: the bytes ride the one request
 *  that sends them and are deliberately never written into the widget record — a
 *  base64 screenshot would bloat every cloud replication of that widget forever.
 *  The staged bytes live in useWidgetChatAttachments for the life of the turn. */
export interface WidgetChatAttachment {
  id: string
  /** Drives the chip icon and how the block is built ('text' covers md/txt/csv and the
   *  text of a .docx/.xlsx; 'video' reaches the model as its poster frame). */
  kind: 'image' | 'pdf' | 'text' | 'video'
  /** Filename as the user picked it, e.g. "dashboard-mock.png". */
  name: string
  mediaType: string
  /** Byte size of the original file, for the "· 240 KB" hint. */
  size?: number
  /** Where the file was saved in the widget's own files (`assets/report.pdf`), when it is
   *  one a widget can hold — the transcript opens it from there, since the turn's copy of
   *  the bytes is gone. See ~/widgets/assets. */
  assetPath?: string
}

/** One turn in the widget creator's chat thread. Persisted on the WidgetRecord so
 *  the thread — with each turn's recorded actions and reasoning — survives the
 *  prompt panel unmounting AND page reloads, and rides the cloud snapshot. */
/**
 * WHO wrote a turn, stamped at send time and never rewritten.
 *
 * A widget's thread stops being single-author the moment it is published, installed and
 * iterated on by someone else: the remix carries the original conversation and then adds
 * to it. Without a per-message stamp the merged transcript reads as one anonymous voice,
 * and the people who argued the widget into shape are erased by the person who forked it.
 *
 * Denormalized for the same reason WidgetVersionProvenance is: usernames are user-settable,
 * so a live join would silently rewrite the record of who said what. `avatarUrl` is a
 * convenience for rendering a published thread without N profile lookups; the live profile
 * is authoritative wherever it can be resolved.
 *
 * Absent on turns typed in privacy mode / signed out, which is honest — there is no account
 * to attribute them to.
 */
export interface WidgetChatAuthor {
  /** profiles.id. */
  id?: string
  /** Username AS IT WAS when the turn was sent — also the /<username> profile link. */
  username?: string
  avatarUrl?: string
}

export interface WidgetChatMessage {
  id: string
  role: 'user' | 'assistant'
  /** The visible text (assistant prose or the user's message; code lives in versions). */
  content: string
  /**
   * When the turn was sent (epoch ms).
   *
   * Every other durable record in the app is timestamped and this one was not: a thread
   * could be ordered but not DATED, so a transcript could not say when a widget was
   * argued into shape, and the publish sanitizer's `at` field (which has read this key
   * since 0102) always found nothing to read.
   */
  at?: number
  /** Who sent it — see WidgetChatAuthor. Assistant turns carry the account whose
   *  session produced them, so a remixed thread still shows whose build it was. */
  author?: WidgetChatAuthor
  /** Quick-reply suggestions parsed from a trailing "Options:" line. */
  options?: string[]
  /** Which option the user picked (exact option text). Durable so the choice stays
   *  checked in the transcript after the turn — and across reloads. */
  selectedOption?: string
  /** Files sent with this user turn — metadata only (see WidgetChatAttachment),
   *  rendered as chips under the bubble so the transcript stays honest about what
   *  the model was shown. */
  attachments?: WidgetChatAttachment[]
  /** This assistant turn called write_widget and produced a new saved version. */
  builtVersion?: boolean
  /** The version this build turn produced — links the "Widget updated" button to
   *  the git-style version (short id + timestamp + click-to-render). */
  versionId?: string
  /** The commit id of that version (see ~/widgets/commitId). Survives the copy that
   *  re-mints `versionId`, so an installed thread still links to the right commit. */
  commitId?: string
  /** When the build landed (mirrors the version's createdAt, kept on the message
   *  so the timestamp survives even after that version is pruned from history). */
  builtAt?: number
  /** The recorded actions the agent took on this turn (connectors, searches, …).
   *  Kept for readers that predate `events` (publish, remix, library preview); derived
   *  from the timeline when one exists. */
  actions?: WidgetChatAction[]
  /**
   * The ordered timeline of this assistant turn — prose, reasoning, every tool call with
   * its result, subagent lanes, the todo list — as the transcript renders it. Capped per
   * TURN_EVENT_CAPS on persist (see ~/codegen/turnEvents). Absent on turns recorded
   * before timelines existed; those render from `actions`/`thinking`/`content`.
   */
  events?: WidgetTurnEvent[]
  /**
   * Concrete problems found in the code this turn produced (lintWidgetCode).
   *
   * These were previously computed and THROWN AWAY: the message was flagged `error: true`
   * and nothing else, so a widget with no render() export, a syntax error or a blocked
   * `fetch()` shipped as a red bubble reading "I built your BTC chart!" with no diagnosis
   * anywhere — not for the user, and not for the next turn. Persisting them means the user
   * can see what is wrong and the agent is told on the following turn.
   */
  issues?: string[]
  /** The summarized reasoning for this turn (thinking history, stored). */
  thinking?: string
  /** True while the assistant reply is still streaming. */
  pending?: boolean
  /** When this turn claimed the thread (epoch ms). Transient, never persisted — it
   *  exists so a reconcile can tell a live turn from a placeholder abandoned by a
   *  turn that died, instead of honouring `pending` forever. */
  pendingSince?: number
  /** Idempotency key of the build turn that produced this message. Durable, and the
   *  thing that lets a server-side rescue recognize a turn it has already recorded:
   *  without it, a rescue of a run that actually succeeded appended a duplicate version
   *  and a duplicate reply, and charged the user twice. */
  turnId?: string
  /** True when this turn ended in an error (shown in an error style). */
  error?: boolean
  /** A transient/transport failure (network, timeout) — show a Retry affordance.
   *  Persisted: the failure outlives the session that hit it, so the recovery
   *  affordance has to as well. */
  retryable?: boolean
  /** This failed (or stopped) turn's work is saved — its conversation, every file it wrote,
   *  its timeline — on its build job (platform) or on this device (BYOK, ~/widgets/buildResume),
   *  and Retry CONTINUES it from there instead of starting the request over. Durable, like
   *  `retryable`. */
  resumable?: boolean
  /** The turn never settled — the page/device closed mid-build. Synthesized on
   *  hydrate when the stored thread ends on a user message; shown as a retryable
   *  "build interrupted" card so the conversation is never silently truncated. */
  interrupted?: boolean
  /** What the durable build job said when it gave up, when it said anything — e.g. a
   *  turn that ran past its time limit. The interrupted card's default copy blames a
   *  closed page, which for any other terminal outcome is a guess and sends the user
   *  looking in the wrong place; this replaces it with what actually happened. */
  reason?: string
  /** What an otherwise unclassified failure said: the server's message or the exception
   *  text (see aiFailureDetail). Shown under a "build failed" title instead of the
   *  "check your connection" copy, which is reserved for a request that reached nothing
   *  and is what every server-side failure used to read as. Absent for a network drop. */
  errorDetail?: string
  /** Platform mode without a session — show the sign-in / add-key gate instead of text. */
  authRequired?: boolean
  /** The AI provider was unavailable (operator billing / bad key / rate limit). Nothing
   *  was charged — shown as a "try again shortly" card, never as a credits problem. */
  aiUnavailable?: boolean
  /** The model hit its output cap mid-answer with code in flight, so the half-written
   *  module was DISCARDED rather than committed. The only error here that is not
   *  retryable: the cap is a function of the request, so the same request truncates at
   *  the same point — the card asks for a smaller change instead of offering Retry. */
  truncated?: boolean
  /** The USER is out of Nexow credits (a 402 from the credit gate). The exact opposite of
   *  aiUnavailable, and the reason the two are separate flags: this one is the user's to
   *  fix (top up, or switch to their own Anthropic key) and the card has to say so.
   *  Without it the turn fell through to the generic transport card, which blamed the
   *  user's connection for a billing state. */
  needCredits?: boolean
  /**
   * The turn ended without the model saying anything — the stream stopped before a
   * single word or line of code arrived.
   *
   * This is the failure that used to be invisible. The platform proxy answers 200 as
   * soon as it opens its stream, so an upstream outage seconds later reached the
   * browser as a clean, empty body — and an empty body was settled here as a normal,
   * successful turn. The result was a blank assistant bubble with a duration under it:
   * no message, no error, no Retry, no explanation. Nothing is charged for a turn that
   * produced nothing, so the card is always retryable.
   */
  emptyReply?: boolean
  /**
   * The user pressed Stop while this reply was streaming, and words had already
   * arrived.
   *
   * Stop used to delete the turn outright — the half-written answer AND the prompt
   * that asked for it. That is right for a turn that had said nothing (there is no
   * point stranding a blank bubble), and wrong the moment there is text on screen:
   * the user stopped it BECAUSE they had read enough, and the app then took the thing
   * they had just read away from them. A stopped turn is kept, marked, and retryable.
   */
  stopped?: boolean
  /** This user turn was sent BY THE APP, not typed — today that means the runtime
   *  auto-repair (the widget crashed right after a build and one automatic fix
   *  turn fired, see app/widgets/autoRepair.ts). The UI renders it as a system
   *  chip so the transcript stays honest about who said what, and versions built
   *  by such a turn are not themselves eligible for another auto-repair. */
  auto?: boolean
  /** This user turn was written by the Copilot (or Kwami, its voice) building or
   *  changing the widget for the user — the prompt it sent, kept and shown as such so
   *  the thread says who asked for what. */
  via?: 'copilot'
  /** Tokens spent on this assistant turn — absent on errors and on turns that
   *  predate usage accounting. Build turns also carry usage on the version. */
  usage?: TokenUsage
  /** Wall-clock the turn took, from send to settled (ms). Absent on turns that
   *  predate timing. Shown next to the token count so a slow build is legible. */
  durationMs?: number
  /**
   * How big the PROMPT was that produced this turn — the whole request as sent
   * (leading context block, the thread so far, this turn), in tokens.
   *
   * Durable on purpose, and distinct from `usage`: `usage` is what the turn SPENT
   * (every round, output included), which is a different quantity from what the next
   * request will have to carry. This is the only record of the latter, and keeping it
   * on the message is what lets the context meter survive a reload — the leading
   * context block is ~85% of a fresh turn and is far too expensive to rebuild just to
   * redraw a badge.
   */
  promptTokens?: number
  /** Set on the synthetic turn that replaced compacted history (see WidgetChatSummary). */
  summary?: WidgetChatSummary
}

/**
 * The replacement for a run of older turns that were folded into one summary.
 *
 * Rides on a `role: 'user'` message whose `content` IS the summary text, so every
 * generic reader of a thread (the publish sanitizer, a remixed copy, the library
 * preview) still sees something meaningful rather than a blank turn. The extra fields
 * are what the transcript card needs to explain itself; `useWidgetChat` re-tags the
 * content on the wire so the model reads it as a record rather than as a request.
 */
export interface WidgetChatSummary {
  /** How many messages it stands in for. */
  droppedMessages: number
  /** Estimated prompt size before and after the fold, for the card's "42k → 3k". */
  tokensBefore: number
  tokensAfter: number
  at: number
  /** True when the ceiling triggered it rather than the user. */
  auto?: boolean
}

export interface WidgetRecord {
  widgetId: string
  versions: WidgetVersion[]
  activeVersionId: string | null
  /**
   * WHAT this widget is, as opposed to where this copy lives (see ~/widgets/lineage).
   *
   * `widgetId` is re-minted on every copy/install, so it cannot answer "is this the
   * same widget?" across users or devices. `lineage.id` is minted once at inception
   * and preserved through every copy, install and add-from-community; a copy someone
   * else edits forks it, taking a new id that records the edge it came off.
   *
   * Absent on records created before lineage existed — ensureLineage() adopts those
   * in place the first time they are read, so the id is stable from then on.
   */
  lineage?: WidgetLineage
  /**
   * Commits that happened BEFORE this copy existed — the published history of the
   * widget it was installed/added from (see ~/widgets/history).
   *
   * They have no local code and never will: publishing carries commit metadata, not
   * every historical body. What they carry is who committed what, when, and where the
   * forks were — so an installed widget can show its whole past instead of appearing
   * to have been born complete on the installer's canvas.
   */
  ancestry?: PublicCommit[]
  /** The creator chat thread (persisted so it survives reloads + rides cloud sync).
   *  Absent on records that predate chat persistence / were never chatted with. */
  chat?: WidgetChatMessage[]
  /** AI-completed discovery metadata (search-before-create, marketplace cards).
   *  Absent on records that predate it; backfilled at publication time. */
  meta?: WidgetMeta
  /** Where this copy came from (marketplace install or feed-post import), carried on
   *  the LIVE record so archiving/snapshotting it into the library — and republishing
   *  from there — keeps the lineage instead of forking an uncredited one. */
  origin?: AssetOrigin
  /**
   * The composer text the user has typed but not yet sent.
   *
   * Persisted because it was the last thing in the widget creator that lived purely in
   * component memory: the draft was a local `ref('')` in PromptChat, so toggling to the
   * running-widget view (which unmounts the panel) or reloading threw away whatever the user
   * had written. "Persistence begins at the first chat input" has to include the input itself,
   * not just the turns that were sent.
   *
   * Lives on the HEAD, which is small and cheap to rewrite, and is cleared when the turn sends.
   */
  draft?: string
  /**
   * Venue ids this widget's runtime has actually requested data from.
   *
   * Persisted so the connections popover can name them before the widget re-issues a request,
   * and on a device that has never run it. It also records venues the widget needs but is NOT
   * connected to — which is what lets the popover's existing "Not connected → Connect" row fire
   * for an installed widget whose author had a connection the installer does not.
   */
  venues?: string[]
  /**
   * The publishable ctx.data calls this widget's runtime actually made, canonicalized
   * by app/widgets/dataSignature.ts.
   *
   * `venues` answers "which venue" — enough to offer a Connect row, not enough to
   * publish anything. This answers "which exact read", which is what a profile data
   * API freezes: the author can only publish calls that genuinely ran, so a
   * published endpoint is a replay rather than an open proxy onto their broker.
   *
   * Recorded on SUCCESS (not at resolve) — an allow-list should contain calls that
   * worked. Head-only and capped, like `venues`.
   */
  dataCalls?: WidgetDataCall[]
  /**
   * The widget's declared HTTP API (app/widgets/apiSpec.ts) — its controllers and
   * endpoints, as authored here or by the AI builder.
   *
   * Widget-level rather than per-version, like `dataCalls` and for the same
   * reason: the published API is a CONTRACT with whoever is calling it, and
   * moving the version rail's reading head must not silently change what a
   * stranger's URL returns. Publishing is what makes a spec live; editing it
   * here only changes the draft.
   */
  api?: WidgetApiSpec
  /**
   * The icon its owner chose (see ~/widgets/widgetIcon for the contract). Head-only and
   * written by the mobile app today; every head write here spreads the head it found, so
   * it survives them.
   */
  icon?: WidgetIconSpec
  /**
   * An icon the first build PICKED but nothing has drawn yet (~/widgets/iconChoice): a server
   * build can choose a symbol and a colour, but only a browser can render and upload it. The
   * next client to open the widget draws it, files it as `icon` and clears this. Never read as
   * the icon itself — `icon.url` must always be present for the phone.
   */
  iconPending?: WidgetIconPending
  /**
   * This widget's place in the public registry (~/widgets/repo): the repo this account owns
   * for its lineage, whether new commits sync to it, and — for a copy of someone else's
   * registered widget — the upstream its first change forks. Head-only and per copy.
   */
  repo?: WidgetRepoLink
  /**
   * Which backend deployment THIS copy talks to and what it was last seen doing — see
   * ~/widgets/apps/record. Head-only and per copy: not archived, not copied, because a
   * deployment belongs to an account rather than to the code.
   */
  app?: WidgetAppState
  /**
   * How this widget presents itself once installed as its own app — see
   * ~/widgets/pwa/identity. Head-only and per copy: a copy is a different app. Its presence
   * also means the record must outlive the canvas, because an installed icon points at it.
   */
  pwa?: WidgetPwaIdentity
  /**
   * The owner accepted the trade & risk warning for THIS widget: its orders go through
   * without the confirmation dialog, and its cloud agents may trade unattended (the server
   * reads this field before it lets a `trading` tool set run). Head-only and per copy, like
   * `app`: a copy, an install or a shared screen never inherits it. Absent = always ask.
   */
  autoTrade?: WidgetAutoTrade
  /**
   * The owner's model pick per declared agent (app.json `agents` key → model ref, see
   * ~/ai/models): it wins over the agent's `model` in the manifest. Head-only and per
   * copy, like `autoTrade`: the server reads it before each agent run.
   */
  agentModels?: Record<string, string>
}

/** See WidgetRecord.autoTrade. `at` is when the owner said yes. */
export interface WidgetAutoTrade {
  at: number
}

/** Discovery metadata: what a widget does, for humans and search. */
export interface WidgetMeta {
  description: string
  category: string
  tags: string[]
  /**
   * True once the AUTHOR chose `category` (at publish time) rather than the metadata model.
   * A later regeneration keeps it — see withKeptTitle.
   */
  categoryByAuthor?: boolean
  /**
   * The widget's NAME — the one canonical place for it on the record. The phone's rename,
   * the server's auto-title and 0156's share-accept all write it here, and the server reads
   * it first (titleFromHead). The canvas box keeps its own `Widget.title` for layout; a
   * rename writes both (setWidgetTitle).
   */
  title?: string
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
   * Published only on purpose: a screen or workspace payload is built from
   * `versions` alone, and a standalone widget carries this thread only when its
   * author ticks "publish the conversation" in the publish dialog (see
   * publishWidgetArtifact and docs/marketplace-payments.md § Publish scope).
   */
  chat?: WidgetChatMessage[]
  /** The widget's identity, preserved through archive → deploy so a library round
   *  trip never launders a widget into an anonymous new one (see ~/widgets/lineage). */
  lineage?: WidgetLineage
  /** Commits that predate this copy (see ~/widgets/history). */
  ancestry?: PublicCommit[]
  /**
   * The archived widget's declared API (see WidgetRecord.api), as a DRAFT.
   *
   * Widget-level state, so it belongs to the snapshot the same way `meta` does:
   * without it, closing a widget and redeploying it silently discarded the whole
   * spec its author had written — and an installed widget arrived with its API
   * tab empty, contradicting the payload that carried one.
   *
   * An entry NEVER serves: publishing is what makes a spec live, and it binds to
   * whoever publishes. Redeploying two copies of one entry yields two drafts, not
   * two live APIs.
   */
  api?: WidgetApiSpec
  /** The archived widget's chosen icon (see WidgetRecord.icon). */
  icon?: WidgetIconSpec
  /** Private instance that owns this archive. Equal code does not make two
   * widgets' tasks, drafts or settings interchangeable. Never published. */
  sourceWidgetId?: string
  /** Owner-only runtime data restored by the library resume path. Marketplace
   * artifacts deliberately carry code/configuration contracts only. */
  runtimeData?: WidgetRuntimeData
  /** An owned shared widget resumes its original session, without a private
   * data copy. Access is verified again before the source is placed. */
  dataSession?: WidgetDataArchiveBinding
  /** Closed instance: reopen its current source record when it still exists.
   * Manual saved templates continue to create independent copies. */
  resumeSource?: true
}

export interface WidgetRuntimeData {
  state: Record<string, unknown>
  items: Omit<WidgetDataItem, 'widgetId'>[]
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
  /** Automatic close backup only. Kept outside the publishable screen payload. */
  resumeSources?: ScreenResumeSource[]
}

export interface ScreenResumeSource {
  ref: string
  sourceWidgetId: string
  dataSession?: WidgetDataArchiveBinding
  runtimeData?: WidgetRuntimeData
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
// Durable per-widget key/value items (ctx.store): one row per (widget, key) so
// authored content (todos, notes) never rides the churny state blob. Cloud mode
// mirrors this as one 'widget-data' doc per key.
const WIDGET_DATA_STORE = 'widgetData'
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
// Platform notices (one per thing the platform told the account: badge unlocks,
// promos, tips, alerts, errors), keyed by their own id — see app/account/noticeDb.ts.
// Co-located with usage for the same reason: the account's own history travels with
// the rest of the local state through backup export/import.
const NOTICE_STORE = 'notices'
// Widget Attachments — declared (Connection|Bot|Agent) wiring with no glue code of its
// own, keyed by their own id and indexed by widgetId (see attachmentDb.ts). Co-located
// so cascade-deleting a widget's attachments happens against the same connection, same
// as links.
const ATTACHMENT_STORE = 'attachments'
// Per-minute widget runtime metrics (CPU/memory/network rollups for the Stats tab),
// keyed `${widgetId}:${minuteTs}` and indexed by widgetId (hydrate + cascade delete)
// and ts (the 7-day retention sweep) — see statsDb.ts. DEVICE-LOCAL IN BOTH MODES,
// like logs: observability, not account content.
const STATS_STORE = 'stats'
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
const db = getDb

const uid = newId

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
const _collab = widgetCollabId

/**
 * Delete a widget from a shared screen.
 *
 * The routing entry must survive until the tombstones have FLUSHED. Unregistering
 * first would send them to this account's own store, where they would either do
 * nothing or delete an unrelated record.
 */
async function _deleteCollabWidget(sessionId: string, widgetId: string): Promise<void> {
  await collab.deleteWidgetRecord(sessionId, widgetId)
  await flushCollabOutbox(sessionId)
  unregisterCollabWidget(widgetId)
}

export async function getWidgetRecord(widgetId: string): Promise<WidgetRecord | undefined> {
  if (_collab(widgetId)) return collab.getWidgetRecord(_collab(widgetId)!, widgetId)
  if (isCloudMode()) return cloud.getWidgetRecord(widgetId)
  return (await db()).get(STORE, widgetId)
}

/**
 * Every widget id this account has a record for.
 *
 * Needed because a widget's EXISTENCE on the canvas lives in the layout blob, one-directional:
 * a screen names its widget ids, but a record carries no screen. So if the layout push is lost
 * — a tab closed inside its debounce, a failed upsert, a lost concurrent write — while the
 * widget's own record DID land (and the server's build sweep can even create one), the record
 * becomes permanently unreachable: nothing renders it and no UI can surface it. Enumerating
 * records is what lets the app notice and recover them (see useWidgetLibrary.recoverOrphans).
 */
export async function getAllWidgetIds(): Promise<string[]> {
  if (isCloudMode()) return cloud.getAllWidgetIds()
  const keys = await (await db()).getAllKeys(STORE)
  return keys.map((k) => String(k))
}

/**
 * Every chosen icon, keyed like the thumbnails: a live widget's id or a library entry's
 * id, mapped to its picture (see ~/widgets/widgetIcon). Read when the panels load their
 * previews; an id absent here shows its captured preview as before.
 */
export async function getAllWidgetIcons(): Promise<Record<string, string>> {
  if (isCloudMode()) return cloud.getAllWidgetIcons()
  const database = await db()
  const icons: Record<string, string> = {}
  // A cursor rather than getAll: only the `icon` of each record is wanted, and getAll
  // would hold every widget's whole version history in memory at once to get it.
  for (let cursor = await database.transaction(STORE).store.openCursor(); cursor; cursor = await cursor.continue()) {
    const rec = cursor.value as WidgetRecord
    if (rec.icon) Object.assign(icons, collectWidgetIcons([{ id: rec.widgetId, icon: rec.icon }]))
  }
  const entries = (await database.getAll(LIBRARY_STORE)) as LibraryEntry[]
  return { ...icons, ...collectWidgetIcons(entries) }
}

/**
 * Every widget's undrawn icon choice (WidgetRecord.iconPending) — only for widgets with no
 * uploaded `icon`, which always wins. Raw: callers parse it (parseIconPending) like any other
 * replicated data.
 */
export async function getAllPendingIcons(): Promise<Record<string, unknown>> {
  if (isCloudMode()) return cloud.getAllPendingIcons()
  const database = await db()
  const out: Record<string, unknown> = {}
  for (let cursor = await database.transaction(STORE).store.openCursor(); cursor; cursor = await cursor.continue()) {
    const rec = cursor.value as WidgetRecord
    if (rec.iconPending && !rec.icon) out[rec.widgetId] = rec.iconPending
  }
  return out
}

/** The currently active version of a widget, or null if none generated yet. */
export async function getActiveVersion(widgetId: string): Promise<WidgetVersion | null> {
  if (_collab(widgetId)) return collab.getActiveVersion(_collab(widgetId)!, widgetId)
  if (isCloudMode()) return cloud.getActiveVersion(widgetId)
  const rec = await getWidgetRecord(widgetId)
  if (!rec || !rec.activeVersionId) return null
  return rec.versions.find((v) => v.id === rec.activeVersionId) ?? null
}

/** What a caller may assert about a version it is committing. `codeHash` is always
 *  derived here, never taken from the caller. */
export type AddVersionProvenance = Omit<WidgetVersionProvenance, 'codeHash'>

/** What a commit carries. `code` alone is the single-file form every existing caller uses;
 *  `files` supersedes it for a widget with a tree. Shared by all three storage drivers. */
export interface AddVersionInput {
  prompt: string
  code?: string
  files?: WidgetFile[]
  parentId?: string
  usage?: TokenUsage
  provenance?: AddVersionProvenance
}

/** Append a new version and make it active. Returns the created version. */
export async function addVersion(
  widgetId: string,
  input: AddVersionInput
): Promise<WidgetVersion> {
  if (_collab(widgetId)) return collab.addVersion(_collab(widgetId)!, widgetId, input)
  if (isCloudMode()) return cloud.addVersion(widgetId, input)
  const database = await db()
  // `files` is stored only when the widget actually has a tree, so a single-file widget's
  // record is unchanged from before repos — same keys, same bytes, same hash.
  const stored = commitFields(input)
  const version: WidgetVersion = {
    id: uid(),
    prompt: input.prompt,
    ...stored,
    createdAt: Date.now(),
    parentId: input.parentId,
    usage: input.usage,
    // Stamped at commit time and never rewritten. The hash is computed HERE rather than
    // trusted from the caller, so it always describes the code actually stored — and it
    // covers the WHOLE tree, while reproducing the old value exactly for one file.
    provenance: {
      origin: 'ai',
      ...input.provenance,
      codeHash: hashWidgetFiles(versionFiles(stored))
    }
  }
  // Single transaction: read the current record and write the appended one
  // atomically so a concurrent writer can't clobber the result.
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const lineage = resolveCommitLineage(existing, version, uid)
  const versions = existing ? [...existing.versions, version] : [version]
  // SPREAD the existing record rather than re-listing its fields. Enumerating them
  // by hand meant every field not on the list was silently dropped on each build —
  // `chat` was carried forward explicitly, but `meta` was not (and neither would any
  // provenance/attribution field added later). Spreading makes "keep what you don't
  // touch" the default instead of something each new field must opt into.
  const kept = existing ? pruneVersions(versions, version.id) : versions
  const record: WidgetRecord = existing
    ? {
        ...existing,
        widgetId,
        versions: kept,
        activeVersionId: version.id,
        lineage,
        // Pruning drops CODE, never the record of who committed it: the dropped
        // versions land in ancestry, so a contributor can't be erased from a widget
        // just because its holder kept iterating.
        ...(() => {
          const ancestry = ancestryAfterPrune(existing.ancestry, versions, kept)
          return ancestry.length ? { ancestry } : {}
        })()
      }
    : { widgetId, versions: [version], activeVersionId: version.id, lineage }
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
  if (_collab(widgetId)) return collab.updateVersionCode(_collab(widgetId)!, widgetId, versionId, code)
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
  if (_collab(widgetId)) return collab.setActiveVersion(_collab(widgetId)!, widgetId, versionId)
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
  if (_collab(widgetId)) return collab.setWidgetMeta(_collab(widgetId)!, widgetId, meta)
  if (isCloudMode()) return cloud.setWidgetMeta(widgetId, meta)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const record: WidgetRecord = existing
    ? { ...existing, meta: withKeptTitle(meta, existing.meta) }
    : { widgetId, versions: [], activeVersionId: null, meta }
  await tx.store.put(record)
  await tx.done
}

/** Name the widget on its record (`meta.title`) — see WidgetMeta.title. Empty clears it. */
export async function setWidgetTitle(widgetId: string, title: string): Promise<void> {
  const clean = title.trim().slice(0, 120)
  if (_collab(widgetId)) return collab.setWidgetTitle(_collab(widgetId)!, widgetId, clean)
  if (isCloudMode()) return cloud.setWidgetTitle(widgetId, clean)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (existing && (existing.meta?.title ?? '') !== clean) {
    await tx.store.put({ ...existing, meta: titledMeta(existing.meta, clean) })
  }
  await tx.done
}

/**
 * Bring an INHERITED commit's code onto this copy (fetched from the registry when someone
 * goes back to an older version): a local version that keeps the commit's identity, numbered
 * and attributed as it was. Not a commit — no lineage is resolved, nothing forks, the running
 * version does not change — and its ancestry entry is retired so the rail shows it once.
 * Returns the stored version (the existing one when this commit is already held).
 */
export async function addCheckedOutVersion(widgetId: string, version: WidgetVersion): Promise<WidgetVersion | null> {
  if (_collab(widgetId)) return null
  if (isCloudMode()) return cloud.addCheckedOutVersion(widgetId, version)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (!existing) {
    await tx.done
    return null
  }
  const commitId = commitIdOf(version)
  const held = existing.versions.find((v) => commitIdOf(v) === commitId)
  if (held) {
    await tx.done
    return held
  }
  const stored: WidgetVersion = { ...version, id: uid() }
  const parent = existing.versions.find((v) => commitIdOf(v) === version.provenance?.parentCommitId)
  if (parent) stored.parentId = parent.id
  else delete stored.parentId
  const versions = [...existing.versions, stored].sort((a, b) => a.createdAt - b.createdAt)
  const ancestry = (existing.ancestry ?? []).filter((c) => publicCommitIdOf(c) !== commitId)
  await tx.store.put({ ...existing, versions, ...(ancestry.length ? { ancestry } : { ancestry: undefined }) })
  await tx.done
  return stored
}

/** Record (or clear) this copy's place in the registry — see WidgetRecord.repo. Not on a
 *  shared screen: those widgets live in the owner's docs, and the registry is per account. */
export async function setWidgetRepo(widgetId: string, link: WidgetRepoLink | null): Promise<void> {
  if (_collab(widgetId)) return
  if (isCloudMode()) return cloud.setWidgetRepo(widgetId, link)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (existing) {
    const next = { ...existing, repo: link ?? undefined }
    if (!link) delete next.repo
    await tx.store.put(next)
  }
  await tx.done
}

/** Park (or clear, with null) an icon choice nothing has drawn yet — see WidgetRecord.iconPending. */
export async function setWidgetIconPending(widgetId: string, pending: WidgetIconPending | null): Promise<void> {
  if (_collab(widgetId)) return
  if (isCloudMode()) return cloud.setWidgetIconPending(widgetId, pending)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (existing) {
    const next = { ...existing, iconPending: pending ?? undefined }
    if (!pending) delete next.iconPending
    await tx.store.put(next)
  }
  await tx.done
}

/** Record the published listing / community post this live widget now corresponds
 *  to, so the header can link there and a later version can offer republish. */
export async function stampWidgetRecordOrigin(widgetId: string, origin: AssetOrigin): Promise<void> {
  if (_collab(widgetId)) return collab.stampWidgetRecordOrigin(_collab(widgetId)!, widgetId, origin)
  if (isCloudMode()) return cloud.stampWidgetRecordOrigin(widgetId, origin)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (!existing) {
    await tx.done
    return
  }
  existing.origin = origin
  await tx.store.put(existing)
  await tx.done
}

/** Replace the venue ids this widget's runtime has requested (see WidgetRecord.venues). */
export async function setWidgetVenues(widgetId: string, venues: string[]): Promise<void> {
  if (_collab(widgetId)) return collab.setWidgetVenues(_collab(widgetId)!, widgetId, venues)
  if (isCloudMode()) return cloud.setWidgetVenues(widgetId, venues)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const list = [...new Set(venues)].slice(0, 24)
  const record: WidgetRecord = existing
    ? { ...existing, venues: list.length ? list : undefined }
    : { widgetId, versions: [], activeVersionId: null, ...(list.length ? { venues: list } : {}) }
  await tx.store.put(record)
  await tx.done
}

/** Replace the widget's declared API spec (see WidgetRecord.api). Follows the
 *  dual-backend dispatch every writer here uses: a collab widget's state lives in
 *  the session, a cloud one in user_docs, and only the local case touches IDB. */
export async function setWidgetApiSpec(widgetId: string, spec: WidgetApiSpec | null): Promise<void> {
  if (_collab(widgetId)) return collab.setWidgetApiSpec(_collab(widgetId)!, widgetId, spec)
  if (isCloudMode()) return cloud.setWidgetApiSpec(widgetId, spec)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const next = spec && spec.controllers?.length ? spec : undefined
  const record: WidgetRecord = existing
    ? { ...existing, api: next }
    : { widgetId, versions: [], activeVersionId: null, ...(next ? { api: next } : {}) }
  await tx.store.put(record)
  await tx.done
}

/** Replace (or clear, with null) this copy's app state — see WidgetRecord.app. Same
 *  three-backend dispatch as setWidgetApiSpec. */
export async function setWidgetApp(widgetId: string, state: WidgetAppState | null): Promise<void> {
  if (_collab(widgetId)) return collab.setWidgetApp(_collab(widgetId)!, widgetId, state)
  if (isCloudMode()) return cloud.setWidgetApp(widgetId, state)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const next = normalizeWidgetAppState(state) ?? undefined
  const record: WidgetRecord = existing
    ? { ...existing, app: next }
    : { widgetId, versions: [], activeVersionId: null, ...(next ? { app: next } : {}) }
  await tx.store.put(record)
  await tx.done
}

/** Replace (or clear, with null) this widget's installed-app identity — see
 *  WidgetRecord.pwa. Not offered on a shared screen: those widgets are not in the owner's
 *  docs, which is the only place an installed app can read from. */
export async function setWidgetPwa(widgetId: string, identity: WidgetPwaIdentity | null): Promise<void> {
  if (_collab(widgetId)) return
  if (isCloudMode()) return cloud.setWidgetPwa(widgetId, identity)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (existing) await tx.store.put({ ...existing, pwa: identity ?? undefined })
  await tx.done
}

/** Grant (or revoke) this widget's auto-trade consent — see WidgetRecord.autoTrade. Never
 *  on a shared screen: a collaborator's widget always asks. */
export async function setWidgetAutoTrade(widgetId: string, on: boolean): Promise<void> {
  if (_collab(widgetId)) return
  if (isCloudMode()) return cloud.setWidgetAutoTrade(widgetId, on)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (existing) {
    const next: WidgetRecord = { ...existing, autoTrade: on ? { at: Date.now() } : undefined }
    if (!on) delete next.autoTrade
    await tx.store.put(next)
  }
  await tx.done
}

/** Replace the owner's per-agent model picks — see WidgetRecord.agentModels. */
export async function setWidgetAgentModels(widgetId: string, models: Record<string, string>): Promise<void> {
  if (_collab(widgetId)) return
  if (isCloudMode()) return cloud.setWidgetAgentModels(widgetId, models)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (existing) await tx.store.put({ ...existing, agentModels: Object.keys(models).length ? models : undefined })
  await tx.done
}

/** Replace (or clear, with null) the icon the owner chose — see WidgetRecord.icon. Same
 *  head field the phone writes, so both devices show the same picture. */
export async function setWidgetIcon(widgetId: string, icon: WidgetIconSpec | null): Promise<void> {
  if (_collab(widgetId)) return
  if (isCloudMode()) return cloud.setWidgetIcon(widgetId, icon)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (existing) await tx.store.put({ ...existing, icon: icon ?? undefined })
  await tx.done
}

/** Replace the recorded ctx.data calls (see WidgetRecord.dataCalls). */
export async function setWidgetDataCalls(widgetId: string, calls: WidgetDataCall[]): Promise<void> {
  if (_collab(widgetId)) return collab.setWidgetDataCalls(_collab(widgetId)!, widgetId, calls)
  if (isCloudMode()) return cloud.setWidgetDataCalls(widgetId, calls)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const list = calls.slice(0, MAX_WIDGET_DATA_CALLS)
  const record: WidgetRecord = existing
    ? { ...existing, dataCalls: list.length ? list : undefined }
    : { widgetId, versions: [], activeVersionId: null, ...(list.length ? { dataCalls: list } : {}) }
  await tx.store.put(record)
  await tx.done
}

/** Store (or clear) the unsent composer text. Debounced by the caller — see useWidgetDraft. */
export async function setWidgetDraft(widgetId: string, draft: string): Promise<void> {
  if (_collab(widgetId)) return collab.setWidgetDraft(_collab(widgetId)!, widgetId, draft)
  if (isCloudMode()) return cloud.setWidgetDraft(widgetId, draft)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const text = draft.slice(0, MAX_DRAFT_CHARS)
  const record: WidgetRecord = existing
    ? { ...existing, draft: text || undefined }
    : { widgetId, versions: [], activeVersionId: null, ...(text ? { draft: text } : {}) }
  await tx.store.put(record)
  await tx.done
}

/**
 * Persist the thread. `replace` matters only in cloud mode, where the thread is
 * per-message docs: false (default) merges — messages absent from `chat` but present
 * in the store survive (they may be turns another device added that this tab's stale
 * copy never saw) — while true prunes them (reset / edit / retry / Stop-retract, the
 * flows whose intent IS to remove messages). The IndexedDB driver rewrites the whole
 * record either way: it has real transactions and no concurrent writers.
 */
export async function setWidgetChat(widgetId: string, chat: WidgetChatMessage[], opts?: { replace?: boolean }): Promise<void> {
  if (_collab(widgetId)) return collab.setWidgetChat(_collab(widgetId)!, widgetId, chat, opts)
  if (isCloudMode()) return cloud.setWidgetChat(widgetId, chat, opts)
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

/**
 * The wire list (useLinks) is reactive state LOADED from the links store, and the two
 * calls below change that store as a side effect — a widget's removal cascades its wires
 * away, and an undo puts them back. Nothing told the list. So closing a wired widget left
 * its wire running (LinksHost kept the hidden runtime up) and the surviving partner
 * showing an off-screen-wire badge to "Unknown widget"; and undoing the close restored
 * wires that did not route until a reload. Ping this tab's reload handler and every
 * other tab's — the same signal a wire edit sends.
 */
function wiresChangedUnderneath(): void {
  emitStoreChangeLocally('links')
  broadcastStoreChange('links')
}

export async function deleteWidgetRecord(widgetId: string): Promise<void> {
  if (_collab(widgetId)) return _deleteCollabWidget(_collab(widgetId)!, widgetId)
  if (isCloudMode()) {
    await cloud.deleteWidgetRecord(widgetId)
    wiresChangedUnderneath()
    return
  }
  const database = await db()
  // One transaction across every store the widget touches, so a removal either
  // fully cascades or not at all. The link cascade uses the v6 endpoint indexes
  // instead of scanning the whole links store. Done inline (rather than importing
  // linkDb) to keep this the single DB-schema owner and avoid a module cycle.
  const tx = database.transaction(
    [STORE, LOG_STORE, STATE_STORE, WIDGET_DATA_STORE, LINK_STORE, THUMBNAIL_STORE, ATTACHMENT_STORE, STATS_STORE],
    'readwrite'
  )
  const record = (await tx.objectStore(STORE).get(widgetId)) as WidgetRecord | undefined
  await tx.objectStore(STORE).delete(widgetId)
  // Drop each version's logs so deleting a widget leaves nothing orphaned.
  if (record) for (const v of record.versions) await tx.objectStore(LOG_STORE).delete(v.id)
  // Drop the widget's persisted runtime state (keyed by widget id).
  await tx.objectStore(STATE_STORE).delete(widgetId)
  // Drop the widget's durable ctx.store items (via the widgetId index).
  const dataStore = tx.objectStore(WIDGET_DATA_STORE)
  for (const id of await dataStore.index('widgetId').getAllKeys(widgetId)) await dataStore.delete(id)
  // Drop the widget's rendered preview (keyed by widget id).
  await tx.objectStore(THUMBNAIL_STORE).delete(widgetId)
  const linkStore = tx.objectStore(LINK_STORE)
  const ids = new Set<IDBValidKey>([
    ...(await linkStore.index('sourceWidgetId').getAllKeys(widgetId)),
    ...(await linkStore.index('targetWidgetId').getAllKeys(widgetId))
  ])
  for (const id of ids) await linkStore.delete(id)
  // Drop the widget's attachments (via the widgetId index) — same cascade as links.
  const attachmentStore = tx.objectStore(ATTACHMENT_STORE)
  for (const id of await attachmentStore.index('widgetId').getAllKeys(widgetId)) {
    await attachmentStore.delete(id)
  }
  // Drop the widget's metrics rollups (via the widgetId index) — telemetry must
  // not outlive the widget it measured.
  const statsStore = tx.objectStore(STATS_STORE)
  for (const id of await statsStore.index('widgetId').getAllKeys(widgetId)) {
    await statsStore.delete(id)
  }
  await tx.done
  if (ids.size) wiresChangedUnderneath()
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
  attachments: unknown[]
  /** Optional for snapshots from before durable items were included. */
  data?: WidgetDataItem[]
  dataSession?: WidgetDataArchiveBinding
}

/** Snapshot code, runtime state, durable items, links and attachments. */
export async function snapshotWidgetForRecycle(widgetId: string, dataSession?: WidgetDataArchiveBinding): Promise<RecycledWidget | null> {
  if (isCloudMode()) return cloud.snapshotWidgetForRecycle(widgetId, dataSession)
  if (dataSession) throw new Error('Shared widget archives require the original cloud account.')
  const operation = beginWidgetDataOperation()
  try {
    const database = await db()
    operation.assert()
    const record = (await database.get(STORE, widgetId)) as WidgetRecord | undefined
    operation.assert()
    if (!record) return null
    const linkStore = database.transaction(LINK_STORE).objectStore(LINK_STORE)
    const ids = new Set<IDBValidKey>([
      ...(await linkStore.index('sourceWidgetId').getAllKeys(widgetId)),
      ...(await linkStore.index('targetWidgetId').getAllKeys(widgetId))
    ])
    operation.assert()
    const links = (await Promise.all([...ids].map((id) => database.get(LINK_STORE, id)))).filter(Boolean)
    operation.assert()
    const attachmentStore = database.transaction(ATTACHMENT_STORE).objectStore(ATTACHMENT_STORE)
    const attachmentIds = await attachmentStore.index('widgetId').getAllKeys(widgetId)
    operation.assert()
    const attachments = (
      await Promise.all(attachmentIds.map((id) => database.get(ATTACHMENT_STORE, id)))
    ).filter(Boolean)
    operation.assert()
    const state = await getWidgetState(widgetId)
    operation.assert()
    const data = await listWidgetData(widgetId)
    operation.assert()
    return { record, state, links, attachments, data }
  } finally { operation.dispose() }
}

/** Restore a recycled widget including durable authored items in one transaction. */
export async function restoreWidgetFromRecycle(snap: RecycledWidget): Promise<void> {
  const operation = beginWidgetDataOperation()
  try {
    if (isCloudMode()) await cloud.restoreWidgetFromRecycle(snap)
    else {
      const database = await db()
      operation.assert()
      const tx = database.transaction([STORE, STATE_STORE, WIDGET_DATA_STORE, LINK_STORE, ATTACHMENT_STORE], 'readwrite')
      try {
        await tx.objectStore(STORE).put(snap.record)
        operation.assert()
        if (snap.dataSession) throw new Error('Shared widget archives require the original cloud account.')
        await tx.objectStore(STATE_STORE).put({ widgetId: snap.record.widgetId, state: snap.state })
        operation.assert()
        for (const item of snap.data ?? []) {
          const widgetId = snap.record.widgetId
          await tx.objectStore(WIDGET_DATA_STORE).put({ ...item, widgetId, id: widgetDataRowId(widgetId, item.key) })
          operation.assert()
        }
        for (const l of snap.links) {
          await tx.objectStore(LINK_STORE).put(l)
          operation.assert()
        }
        for (const a of snap.attachments ?? []) {
          await tx.objectStore(ATTACHMENT_STORE).put(a)
          operation.assert()
        }
        await tx.done
      } catch (error) {
        try { tx.abort() } catch { /* A failed transaction may already be closed. */ }
        await tx.done.catch(() => {})
        throw error
      }
    }
    operation.assert()
    if (snap.links.length) wiresChangedUnderneath()
  } finally { operation.dispose() }
}

/**
 * Persisted logs for a single version (oldest first), or [] if none. Pass `limit`
 * to load only the most recent N entries (e.g. on widget load, to avoid hydrating
 * a huge backlog).
 *
 * DEVICE-LOCAL IN BOTH MODES. Logs are per-device observability, not account content, so
 * they are deliberately never replicated. But the cloud driver backed them with a plain
 * in-process Map, which meant that in cloud mode — the signed-in DEFAULT — the whole log
 * trail vanished on every reload, directly contradicting this module's own promise of
 * persistence. A runtime error a user wants to paste into the chat was gone the moment they
 * refreshed. So the log functions do NOT dispatch on storage mode: they always use
 * IndexedDB, which gives durability without adding replication churn.
 */
export async function getVersionLogs(versionId: string, limit?: number): Promise<WidgetLogEntry[]> {
  const rec: LogRecord | undefined = await (await db()).get(LOG_STORE, versionId)
  const entries = rec?.entries ?? []
  return limit && entries.length > limit ? entries.slice(entries.length - limit) : entries
}

/** Replace a version's persisted logs, keeping only the most recent MAX_LOGS. */
export async function saveVersionLogs(versionId: string, entries: WidgetLogEntry[]): Promise<void> {
  // Device-local in both modes — see getVersionLogs.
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
  // Device-local in both modes — see getVersionLogs.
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
  if (_collab(widgetId)) return collab.getWidgetState(_collab(widgetId)!, widgetId)
  if (isCloudMode()) return cloud.getWidgetState(widgetId)
  const rec: WidgetStateRecord | undefined = await (await db()).get(STATE_STORE, widgetId)
  return rec?.state ?? {}
}

/** Replace a widget's persisted runtime state. Callers fire-and-forget this, so a
 *  failed write is surfaced (toast + console) rather than left as an unhandled
 *  promise rejection. */
export async function setWidgetState(widgetId: string, state: Record<string, unknown>): Promise<void> {
  if (_collab(widgetId)) return collab.setWidgetState(_collab(widgetId)!, widgetId, state)
  if (isCloudMode()) return cloud.setWidgetState(widgetId, state)
  await safeIdbWrite((await db()).put(STATE_STORE, { widgetId, state }), 'widget state')
}

/** Forget a widget's persisted runtime state. */
export async function deleteWidgetState(widgetId: string): Promise<void> {
  if (_collab(widgetId)) return collab.deleteWidgetState(_collab(widgetId)!, widgetId)
  if (isCloudMode()) return cloud.deleteWidgetState(widgetId)
  await (await db()).delete(STATE_STORE, widgetId)
}

// ---------------------------------------------------------------------------
// Durable per-widget key/value items (ctx.store)
// ---------------------------------------------------------------------------

/** One ctx.store item. Unlike ctx.setState's single churny blob, every key is
 *  its own row/doc, so authored content survives concurrent edits per item. */
export interface WidgetDataItem {
  widgetId: string
  key: string
  value: unknown
  updatedAt: number
}

/** IDB row id — NUL join can't collide with either part. */
function widgetDataRowId(widgetId: string, key: string): string {
  return `${widgetId}\u0000${key}`
}

type WidgetDataRow = WidgetDataItem & { id: string }

function rowToItem(row: WidgetDataRow): WidgetDataItem {
  const { id: _id, ...item } = row
  return item
}

export async function listWidgetData(widgetId: string): Promise<WidgetDataItem[]> {
  if (_collab(widgetId)) return collab.listWidgetData(_collab(widgetId)!, widgetId)
  if (isCloudMode()) return cloud.listWidgetData(widgetId)
  const rows = (await (await db()).getAllFromIndex(WIDGET_DATA_STORE, 'widgetId', widgetId)) as WidgetDataRow[]
  return rows.map(rowToItem).sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0))
}

export async function getWidgetDataItem(widgetId: string, key: string): Promise<WidgetDataItem | null> {
  if (_collab(widgetId)) return collab.getWidgetDataItem(_collab(widgetId)!, widgetId, key)
  if (isCloudMode()) return cloud.getWidgetDataItem(widgetId, key)
  const row = (await (await db()).get(WIDGET_DATA_STORE, widgetDataRowId(widgetId, key))) as WidgetDataRow | undefined
  return row ? rowToItem(row) : null
}

export async function putWidgetDataItem(item: WidgetDataItem): Promise<void> {
  if (_collab(item.widgetId)) return collab.putWidgetDataItem(_collab(item.widgetId)!, item)
  if (isCloudMode()) return cloud.putWidgetDataItem(item)
  const row: WidgetDataRow = { ...item, id: widgetDataRowId(item.widgetId, item.key) }
  await safeIdbWrite((await db()).put(WIDGET_DATA_STORE, row), 'widget data')
}

export async function deleteWidgetDataItem(widgetId: string, key: string): Promise<void> {
  if (_collab(widgetId)) return collab.deleteWidgetDataItem(_collab(widgetId)!, widgetId, key)
  if (isCloudMode()) return cloud.deleteWidgetDataItem(widgetId, key)
  await (await db()).delete(WIDGET_DATA_STORE, widgetDataRowId(widgetId, key))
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
  /** The widget's identity and the commits that predate this copy. Archiving must
   *  preserve both, or deploying from the library would silently launder a widget
   *  into an anonymous new one. */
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
    ...(input.chat?.length ? { chat: plainWidgetChat(input.chat) } : {}),
    ...(input.lineage ? { lineage: input.lineage } : {}),
    ...(input.ancestry?.length ? { ancestry: input.ancestry } : {}),
    ...(input.api ? { api: input.api } : {}),
    ...(input.icon ? { icon: input.icon } : {}),
    ...(input.sourceWidgetId ? { sourceWidgetId: input.sourceWidgetId } : {}),
    ...(input.resumeSource ? { resumeSource: true as const } : {}),
    ...(input.dataSession ? { dataSession: JSON.parse(JSON.stringify(input.dataSession)) as WidgetDataArchiveBinding }
      : input.runtimeData ? { runtimeData: JSON.parse(JSON.stringify(input.runtimeData)) as WidgetRuntimeData } : {})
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

/** Record the category the author picked when publishing a saved widget (see
 *  WidgetMeta.categoryByAuthor). A missing entry is a no-op. */
export async function setLibraryEntryCategory(id: string, category: string): Promise<void> {
  if (isCloudMode()) return cloud.setLibraryEntryCategory(id, category)
  const database = await db()
  const tx = database.transaction(LIBRARY_STORE, 'readwrite')
  const entry = (await tx.store.get(id)) as LibraryEntry | undefined
  if (!entry) return
  entry.meta = withAuthorCategory(entry.meta, category)
  entry.updatedAt = Date.now()
  await tx.store.put(entry)
  await tx.done
}

/**
 * Fold a widget's history into an entry that already exists, instead of discarding it.
 *
 * The archive path dedupes by active code, because saving the same unchanged widget twice
 * should not pile up entries. But "the code matches" was being read as "there is nothing
 * here worth keeping", and the *conversation* was thrown away with the duplicate — after
 * which the widget's record (the only other copy) was deleted. Since an entry is written
 * after every build with no chat attached, the very next close of that widget always hit
 * the dedupe and always destroyed the thread.
 *
 * So a dedupe now MERGES. Additive by construction: the thread is unioned (see
 * mergeChatThreads), and identity/provenance fields are only filled in where the entry has
 * none — nothing already recorded on it is overwritten. `versions` is adopted only when the
 * incoming history is strictly longer, so an entry can gain the commits a copy carries
 * without a shorter copy truncating it.
 */
export async function mergeLibraryEntryHistory(id: string, patch: LibraryHistoryPatch): Promise<void> {
  if (isCloudMode()) return cloud.mergeLibraryEntryHistory(id, patch)
  const database = await db()
  const tx = database.transaction(LIBRARY_STORE, 'readwrite')
  const entry = (await tx.store.get(id)) as LibraryEntry | undefined
  if (!entry) return
  const merged = applyLibraryHistoryPatch(entry, patch)
  if (!merged) {
    await tx.done
    return
  }
  await tx.store.put(merged)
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
  if (_collab(id)) return collab.getThumbnail(_collab(id)!, id)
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
  if (_collab(id)) return collab.saveThumbnail(_collab(id)!, id, dataUrl)
  if (isCloudMode()) return cloud.saveThumbnail(id, dataUrl)
  await safeIdbWrite(
    (await db()).put(THUMBNAIL_STORE, { id, dataUrl, updatedAt: Date.now() } satisfies WidgetThumbnail),
    'widget preview'
  )
}

/** Copy one id's preview onto another (deploy / archive), if the source exists. */
export async function copyThumbnail(fromId: string, toId: string): Promise<void> {
  if (_collab(toId)) return collab.copyThumbnail(_collab(toId)!, fromId, toId)
  if (isCloudMode()) return cloud.copyThumbnail(fromId, toId)
  const src = await getThumbnail(fromId)
  if (src) await saveThumbnail(toId, src.dataUrl)
}

export async function deleteThumbnail(id: string): Promise<void> {
  if (_collab(id)) return collab.deleteThumbnail(_collab(id)!, id)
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
  /** Automatic close only; ref is the archived member's index string. */
  resumeSources?: ScreenResumeSource[]
}

export async function saveGroupToLibrary(input: {
  title: string
  layout: 'tabs' | 'mosaic' | 'group'
  members: GroupLibraryMember[]
  resumeSources?: ScreenResumeSource[]
}): Promise<GroupLibraryEntry> {
  if (isCloudMode()) return cloud.saveGroupToLibrary(input)
  const now = Date.now()
  const entry: GroupLibraryEntry = {
    id: uid(),
    title: input.title,
    layout: input.layout,
    members: input.members,
    createdAt: now,
    updatedAt: now,
    ...(input.resumeSources ? { resumeSources: JSON.parse(JSON.stringify(input.resumeSources)) as ScreenResumeSource[] } : {})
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
  resumeSources?: ScreenResumeSource[]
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
    ...(input.origin ? { origin: input.origin } : {}),
    ...(input.resumeSources ? { resumeSources: JSON.parse(JSON.stringify(input.resumeSources)) as ScreenResumeSource[] } : {})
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
  meta?: WidgetMeta,
  /** The SOURCE's lineage, carried onto the copy (see ~/widgets/lineage): a copy is
   *  the same widget somewhere else, so it keeps the widget's identity even though
   *  its widgetId and version ids are freshly minted. Callers that hold a source
   *  lineage pass copiedLineage(source, install); omitting it starts a new lineage,
   *  which is right only for a widget with no ancestry. */
  lineage?: WidgetLineage,
  /** Commits that predate this copy (see ~/widgets/history) — the part of the past
   *  that travels as metadata because its code does not. */
  ancestry?: PublicCommit[],
  /** Provenance to carry onto the copy (marketplace install / feed import / library
   *  deploy of a stamped entry) — see WidgetRecord.origin. */
  origin?: AssetOrigin,
  /** The source's declared API, carried onto the copy as a DRAFT — see
   *  WidgetRecord.api. Copied for the same reason `meta` is: it describes the code,
   *  and the code IS copied. It is not a live API and cannot become one here; the
   *  copy's holder publishes it under their own name, with their own connections,
   *  or never. */
  api?: WidgetApiSpec,
  /** The picture its owner chose: a copy of a widget still looks like that widget. Its
   *  installed-app identity (`pwa`) deliberately stays behind: a copy is a different app. */
  icon?: WidgetIconSpec
): Promise<void> {
  if (_collab(newWidgetId)) return collab.createWidgetRecord(_collab(newWidgetId)!, newWidgetId, versions, activeVersionId, meta, lineage, ancestry, origin, api)
  if (isCloudMode()) return cloud.createWidgetRecord(newWidgetId, versions, activeVersionId, meta, lineage, ancestry, origin, api, icon)
  // Cap the cloned history so a copy/deploy doesn't carry an unbounded chain — the
  // versions that fall out are demoted to ancestry rather than dropped, so a copy
  // cannot launder away the people who built what it copied.
  const sourceVersions = versions
  versions = pruneVersions(versions, activeVersionId)
  ancestry = ancestryAfterPrune(ancestry, sourceVersions, versions)
  // Ids are re-minted; the tree is rebuilt from commit ids where the old ids cannot say
  // (see ~/widgets/commit — published versions travel without `parentId`).
  const { versions: cloned, idMap } = cloneVersionsForCopy(versions, uid)
  // Built field-by-field ON PURPOSE (unlike addVersion, which spreads): a copy must
  // NOT inherit the source's conversation — the thread belongs to the widget it was
  // typed into. `meta` is carried because it describes the code, which IS copied.
  const record: WidgetRecord = {
    widgetId: newWidgetId,
    versions: cloned,
    activeVersionId: activeVersionId ? (idMap.get(activeVersionId) ?? null) : null,
    ...(meta ? { meta } : {}),
    // A copy with no source lineage is a widget with no ancestry to preserve, so it
    // starts one of its own — dating it from the oldest version it carries, which is
    // as close to "inception" as the record can honestly claim.
    lineage: lineage ?? newLineage(uid(), cloned[0]?.createdAt ?? Date.now(), {
      authorId: cloned[0]?.provenance?.authorId,
      authorUsername: cloned[0]?.provenance?.authorUsername
    }),
    ...(ancestry?.length ? { ancestry } : {}),
    ...(origin ? { origin } : {}),
    ...(api ? { api } : {}),
    ...(icon ? { icon } : {})
  }
  await (await db()).put(STORE, record)
}

// ---------------------------------------------------------------------------
// Backup export/import — a verbatim dump of every store, used by the
// export/import bundle (SCALABILITY_FINDINGS #27). Import is REPLACE semantics:
// the whole record graph is restored as-is, so widget/link/state ids stay
// consistent and cascade/link integrity is preserved without id remapping.
// ---------------------------------------------------------------------------

// STATS_STORE is deliberately absent: metrics are device telemetry, not content —
// a backup restored onto another machine should not carry this machine's CPU
// charts. Orphans a restore leaves behind age out via statsDb's 7-day sweep.
const ALL_STORES = [STORE, LOG_STORE, LIBRARY_STORE, LINK_STORE, STATE_STORE, WIDGET_DATA_STORE, GROUP_LIBRARY_STORE, USAGE_STORE, THUMBNAIL_STORE, SCREEN_LIBRARY_STORE, WORKSPACE_LIBRARY_STORE, NOTICE_STORE, ATTACHMENT_STORE] as const

export interface WidgetDbDump {
  widgets: WidgetRecord[]
  logs: LogRecord[]
  library: LibraryEntry[]
  links: unknown[]
  state: WidgetStateRecord[]
  /** ctx.store items. Optional so bundles exported before v10 import cleanly. */
  data?: WidgetDataItem[]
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
  /** Platform notices (typed in app/account/noticeDb.ts; opaque here like links).
   *  Optional so bundles exported before v11 import cleanly. */
  notices?: unknown[]
  /** Widget attachments — declared Connection/Bot/Agent wiring (typed in
   *  ./attachmentDb; opaque here like links). Optional so bundles exported before
   *  v12 import cleanly. Without these a restore silently drops every "this widget
   *  listens to bot X" row while keeping the rebuilt code that depends on it. */
  attachments?: unknown[]
}

export async function exportWidgetDb(): Promise<WidgetDbDump> {
  if (isCloudMode()) return cloud.exportWidgetDb()
  const database = await db()
  const [widgets, logs, library, links, state, dataRows, groups, usage, thumbnails, screenLibrary, workspaceLibrary, notices, attachments] = await Promise.all([
    database.getAll(STORE),
    database.getAll(LOG_STORE),
    database.getAll(LIBRARY_STORE),
    database.getAll(LINK_STORE),
    database.getAll(STATE_STORE),
    database.getAll(WIDGET_DATA_STORE),
    database.getAll(GROUP_LIBRARY_STORE),
    database.getAll(USAGE_STORE),
    database.getAll(THUMBNAIL_STORE),
    database.getAll(SCREEN_LIBRARY_STORE),
    database.getAll(WORKSPACE_LIBRARY_STORE),
    database.getAll(NOTICE_STORE),
    database.getAll(ATTACHMENT_STORE)
  ])
  return { widgets, logs, library, links, state, data: (dataRows as WidgetDataRow[]).map(rowToItem), groups, usage, thumbnails, screenLibrary, workspaceLibrary, notices, attachments }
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
    // Bundles carry plain items (cloud dumps have no row id) — re-derive it.
    ...put(WIDGET_DATA_STORE, (dump.data ?? [])
      .filter((d) => typeof d?.widgetId === 'string' && typeof d?.key === 'string')
      .map((d) => ({ ...d, id: widgetDataRowId(d.widgetId, d.key) }))),
    ...put(GROUP_LIBRARY_STORE, dump.groups),
    ...put(USAGE_STORE, dump.usage),
    ...put(THUMBNAIL_STORE, dump.thumbnails),
    ...put(SCREEN_LIBRARY_STORE, dump.screenLibrary),
    ...put(WORKSPACE_LIBRARY_STORE, dump.workspaceLibrary),
    ...put(NOTICE_STORE, dump.notices),
    ...put(ATTACHMENT_STORE, dump.attachments)
  ])
  await tx.done
}
