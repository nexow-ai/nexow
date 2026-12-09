// The widget store's record shapes: versions, chat, library entries and the rest.

import type { WidgetTurnEvent } from '~/codegen/turnEvents'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import type { WidgetAppState } from '~/widgets/apps/record'
import type { WidgetIconSpec } from '~/widgets/widgetIcon'
import type { WidgetPwaIdentity } from '~/widgets/pwa/identity'
import type { WidgetFile } from '~/widgets/files'
import type { TokenUsage } from '~/codegen/usage'
import type { AssetOrigin, ScreenPayload } from '~/marketplace/assetTypes'
import type { WidgetLineage } from '~/widgets/lineage'
import type { PublicCommit } from '~/widgets/history'
import type { WidgetIconPending } from '~/widgets/iconChoice'
import type { WidgetRepoLink } from '~/widgets/repo/types'
import type { WidgetDataCall } from '~/widgets/dataSignature'
import type { WidgetDataArchiveBinding } from '~/widgets/dataCollab/archiveBinding'
import type { WidgetDataItem } from './state'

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
  /**
   * ORGANISATION — what the owner decided about this entry, never what a build did.
   *
   * A widget's library card is LIVING: each build refreshes the same entry in place
   * (see useWidgetLibrary.snapshotToLibrary), so the card follows the widget. These
   * fields survive that refresh untouched, and they are what the cleanup of old
   * automatic copies reads as "keep this".
   *
   * `pinned` marks a version the owner saved on purpose ("Guardar esta versión"):
   * an independent, frozen copy no build refreshes and no cleanup touches.
   */
  favorite?: true
  /** Folder ids (useLibraryFolders), Gmail-label style: one entry may sit in several. */
  folderIds?: string[]
  pinned?: true
}

/** The organisation fields of a LibraryEntry, written without touching its history. */
export interface LibraryEntryOrganisation {
  favorite?: boolean
  folderIds?: string[]
  pinned?: boolean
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
