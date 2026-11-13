import { normalizeWidgetCategory } from '~/codegen/metaContract'
import { stripApiConnections } from '~/widgets/apiPublish'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import type {
  PublishedChatMessage,
  WidgetArtifact,
  WidgetPublishScope
} from '~/types/profileFeed'
import type {
  WidgetChatMessage,
  WidgetMeta,
  WidgetVersion,
  WidgetVersionProvenance
} from '~/widgets/db'
import {
  ancestryForInstall,
  parsePublicHistory,
  publishableHistory,
  type PublicCommit
} from '~/widgets/history'
import { parseLineage, type WidgetLineage } from '~/widgets/lineage'
import { commitIdOf, isCommitId } from '~/widgets/commitId'
import { chatWithCommitIds } from '~/widgets/commit'
import { parseWidgetIcon, type WidgetIconSpec } from '~/widgets/widgetIcon'
import { demoDataForCode, type WidgetDemoData } from '~/widgets/demoData'
import { demoTreeKey } from '~/widgets/assets'
import { normalizeFiles, versionFiles, type WidgetFile } from '~/widgets/files'

/** The default answer, and the one every payload published before the question
 *  existed is read as: the runnable head, and nothing the author typed. */
export const DEFAULT_PUBLISH_SCOPE: WidgetPublishScope = { versions: 'latest', chat: false }

/** Most versions one publish may carry. Generous — a widget with forty commits is a
 *  real build history — but bounded, because the server caps it too and a payload
 *  that gets truncated server-side would install as something the author never saw. */
export const MAX_PUBLISHED_VERSIONS = 40

/** Most conversation turns one publish may carry. */
export const MAX_PUBLISHED_CHAT = 200

/** Longest single published turn. Enough for a full explanation; short of a novel. */
const MAX_CHAT_CHARS = 4000

/** Version count for display — sanitized feed payloads may carry `versionCount`
 *  without the full history array. */
export function artifactVersionCount(artifact: WidgetArtifact): number {
  if (typeof artifact.versionCount === 'number' && artifact.versionCount > 0) {
    return artifact.versionCount
  }
  return artifact.versions?.length ?? 0
}

/** Resolve the published widget code to run in the community preview sandbox. */
/** The version an artifact runs: the active one, or its only one. Null when neither
 *  exists or the code is blank — the runtime hosts mount nothing then. */
export function resolveActiveWidgetVersion(artifact: WidgetArtifact): WidgetVersion | null {
  const versions = artifact.versions ?? []
  const activeId = artifact.activeVersionId
  let active: WidgetVersion | undefined
  if (activeId) active = versions.find((v) => v.id === activeId)
  if (!active && versions.length === 1) active = versions[0]
  return active?.code?.trim() ? active : null
}

export function resolveActiveWidgetCode(artifact: WidgetArtifact): string | null {
  return resolveActiveWidgetVersion(artifact)?.code.trim() || null
}

/**
 * The `files` key a published version carries — only when it is a real tree. A
 * single-file version publishes byte-for-byte as it always did (no new key, same
 * hash), and a tree publishes normalised, so what an installer receives is what
 * `versionFiles()` would have produced locally.
 */
function publishedFiles(version: Pick<WidgetVersion, 'files'>): { files?: WidgetFile[] } {
  if (!version.files || version.files.length < 2) return {}
  const files = normalizeFiles(version.files)
  return files.length > 1 ? { files } : {}
}

/** Reduce a (sanitized) widget artifact to the input that saveToLibrary /
 *  deployWidgetArtifact expect: the runnable versions + active pointer only, with
 *  the feed-only `versionCount`/`kind` fields dropped. Shared by "Add to library"
 *  and "Add to canvas" so both import exactly the same shape. */
export function libraryInputFromArtifact(artifact: WidgetArtifact): {
  title: string
  versions: WidgetVersion[]
  activeVersionId: string | null
  meta?: WidgetMeta
  lineage?: WidgetLineage
  ancestry?: PublicCommit[]
  chat?: WidgetChatMessage[]
  api?: WidgetApiSpec
  icon?: WidgetIconSpec
} {
  const description = artifact.description?.trim() ?? ''
  const tags = (artifact.tags ?? []).filter((t) => typeof t === 'string' && t.trim())
  // A category on its own is still worth keeping: it is what the publisher filed the
  // widget under, and the copy's next publish starts from it.
  const category = artifact.category?.trim()
  const meta: WidgetMeta | undefined = description || tags.length || category
    ? { description, category: normalizeWidgetCategory(category), tags }
    : undefined
  // The published history minus the commits arriving as real versions, so the one
  // runnable commit isn't listed twice — once as an ancestor, once as itself.
  const ancestry = ancestryForInstall(parsePublicHistory(artifact.history), artifact.versions ?? [])
  const chat = chatFromArtifact(artifact)
  return {
    title: artifact.title,
    versions: artifact.versions,
    activeVersionId: artifact.activeVersionId,
    ...(meta ? { meta } : {}),
    ...(artifact.lineage ? { lineage: parseLineage(artifact.lineage) } : {}),
    ...(ancestry.length ? { ancestry } : {}),
    ...(chat.length ? { chat } : {}),
    // The author's declared API arrives as the new holder's DRAFT: visible in the
    // Public API (Backend tab), publishable under their own username, live for nobody until they
    // say so. Stripped again on the way IN — not because the payload is trusted
    // (planApiPublish refuses a connection that is not the caller's own), but
    // because a draft pre-bound to a stranger's vault rows would greet its new
    // owner with "that connection is not one of yours" against ids they never
    // chose. Arriving unbound, the publish dialog asks them to pick instead.
    ...(artifact.api ? { api: stripApiConnections(artifact.api) } : {}),
    ...(parseWidgetIcon(artifact.icon) ? { icon: parseWidgetIcon(artifact.icon)! } : {})
  }
}

/**
 * The conversation an installed copy gets, when the author published one.
 *
 * Ids are minted here rather than carried: a message id is a local handle, and two
 * installs of the same widget on one device must not collide. Everything a live
 * thread computes for itself — pending flags, issues, actions, spend — is absent by
 * construction, because the wire shape never had it.
 */
export function chatFromArtifact(artifact: WidgetArtifact): WidgetChatMessage[] {
  const chat = Array.isArray(artifact.chat) ? artifact.chat : []
  const out: WidgetChatMessage[] = []
  for (const [index, message] of chat.entries()) {
    if (message?.role !== 'user' && message?.role !== 'assistant') continue
    const content = typeof message.content === 'string' ? message.content.trim() : ''
    if (!content) continue
    out.push({
      id: `pub-${index}-${Math.random().toString(36).slice(2, 10)}`,
      role: message.role,
      content,
      // The published `at` is when the turn was SENT, so it restores to `at`. It was
      // being written to `builtAt` — "when this turn's build landed" — which made every
      // imported turn look like a build and dated turns that had produced nothing.
      ...(typeof message.at === 'number' ? { at: message.at } : {}),
      ...(message.versionId ? { versionId: message.versionId, builtVersion: true } : {}),
      // The commit the turn built: what the install remaps `versionId` through (the
      // published version ids are the author's, re-minted on this copy).
      ...(isCommitId(message.commitId) ? { commitId: message.commitId, builtVersion: true } : {}),
      // Attribution survives the install: this is what lets a remixer's copy still show
      // the original creators beside their turns, linked to their profiles.
      ...(message.authorId || message.authorUsername
        ? {
            author: {
              ...(message.authorId ? { id: message.authorId } : {}),
              ...(message.authorUsername ? { username: message.authorUsername } : {}),
              ...(message.authorAvatarUrl ? { avatarUrl: message.authorAvatarUrl } : {})
            }
          }
        : {})
    })
    if (out.length >= MAX_PUBLISHED_CHAT) break
  }
  return out
}

/** Reduce a full library artifact to what a community post should carry: the
 *  active version's code only — prompts and spend stripped, the same projection
 *  sanitize_widget_artifact applies server-side on feed reads — plus the version
 *  count, the reviewed discovery metadata, and the widget's IDENTITY: its lineage
 *  and its public commit history.
 *
 *  Identity travels where the prompts do not. `lineage` + `history` are metadata
 *  (who, when, content hash, fork markers), so publishing them leaks nothing the
 *  author typed while making a shared widget traceable back to its inception by
 *  whoever ends up holding it — including the ATTRIBUTION on the one version that
 *  does travel, which used to be stripped along with the prompt and left an added
 *  widget looking authorless.
 *
 *  Returns null when there is no runnable active version (nothing to share). */
export function feedWidgetArtifact(artifact: WidgetArtifact): WidgetArtifact | null {
  const versions = artifact.versions ?? []
  const active = (artifact.activeVersionId
    ? versions.find((v) => v.id === artifact.activeVersionId)
    : undefined) ?? (versions.length === 1 ? versions[0] : undefined)
  if (!active?.code?.trim()) return null
  const description = artifact.description?.trim() ?? ''
  const tags = (artifact.tags ?? []).filter((t) => typeof t === 'string' && t.trim()).slice(0, 8)
  const history = publishableHistory(artifact.history, versions)
  return {
    kind: 'widget',
    title: artifact.title,
    activeVersionId: active.id,
    versionCount: Math.max(versions.length, history.length),
    versions: [{
      id: active.id,
      prompt: '',
      code: active.code,
      ...publishedFiles(active),
      createdAt: active.createdAt,
      // Attribution and commit identity ride along; the prompt and the usage do not.
      provenance: publicProvenance({ origin: 'ai', ...active.provenance, commitId: commitIdOf(active) })
    }],
    connectors: (artifact.connectors ?? []).slice(0, 20),
    ...(artifact.thumbnail ? { thumbnail: artifact.thumbnail } : {}),
    ...(parseWidgetIcon(artifact.icon) ? { icon: parseWidgetIcon(artifact.icon)! } : {}),
    // Demo candles for the code being shared. PUBLIC MARKET DATA ONLY — the one
    // shape allowed to travel, recorded at a single call site (see the privacy
    // boundary in ~/widgets/demoData). It is what lets a reader without the
    // author's connectors see the widget alive instead of "Connect OANDA".
    ...(demoForVersions(active) ?? {}),
    ...(artifact.lineage ? { lineage: artifact.lineage } : {}),
    // The declared API travels as a DRAFT, stripped of the author's connection
    // ids — those name rows in their vault and mean nothing to anyone else. It
    // does NOT carry the API itself: an installed copy keeps this lineage and so
    // resolves the AUTHOR'S live endpoints, while publishing this draft under a
    // new holder's own username is a separate, explicit act.
    ...(artifact.api ? { api: stripApiConnections(artifact.api) } : {}),
    ...(history.length ? { history } : {}),
    ...(description ? { description } : {}),
    ...(artifact.category ? { category: normalizeWidgetCategory(artifact.category) } : {}),
    ...(tags.length ? { tags } : {})
  }
}

/** The `demo` key to spread into a published artifact, or nothing when this code
 *  never ran (or never fetched market history) in this session. Spread-shaped so
 *  a widget with no recording carries no `demo` key at all.
 *
 *  MUST STAY PAIRED WITH THE RECORDER. Recordings are stored under `hash(key)` where
 *  useWidgetBridge writes the key as `demoTreeKey(files)`; reading with anything else
 *  — the entry file's source, say — misses every entry and publishes no demo data, with
 *  no error anywhere. Change one side and you must change the other. */
function demoForVersions(version: WidgetVersion | undefined): { demo: WidgetDemoData } | null {
  if (!version) return null
  const demo = demoDataForCode(demoTreeKey(versionFiles(version)))
  return demo ? { demo } : null
}

/**
 * A build conversation reduced to what may travel: who said what, and which version
 * a turn produced.
 *
 * Everything else about a turn is either private or meaningless to a reader —
 * attachments (file names off the author's machine), token spend, reasoning traces,
 * lint diagnostics, retry bookkeeping, and the `pending` flags of a turn that was
 * still streaming. A turn that is still streaming is dropped outright: half a
 * sentence published forever is nobody's idea of a transcript.
 */
export function publishableChat(chat: readonly WidgetChatMessage[] | undefined): PublishedChatMessage[] {
  if (!chat?.length) return []
  const out: PublishedChatMessage[] = []
  for (const message of chat) {
    if (message.pending) continue
    const content = (message.content ?? '').trim()
    if (!content) continue
    if (message.role !== 'user' && message.role !== 'assistant') continue
    out.push({
      role: message.role,
      content: content.slice(0, MAX_CHAT_CHARS),
      // `at` is the send time. `builtAt` is only set on turns that produced a version,
      // so reading it alone dated a handful of turns and left the rest of the
      // transcript undated — and the server sanitizer, which has read `at` since 0102,
      // found nothing to read at all.
      ...(typeof message.at === 'number'
        ? { at: message.at }
        : typeof message.builtAt === 'number' ? { at: message.builtAt } : {}),
      ...(message.versionId ? { versionId: message.versionId } : {}),
      ...(isCommitId(message.commitId) ? { commitId: message.commitId } : {}),
      // WHO. Without this a remixed thread credits everyone's words to whoever
      // published it last — see PublishedChatMessage.
      ...(message.author?.id ? { authorId: message.author.id } : {}),
      ...(message.author?.username ? { authorUsername: message.author.username } : {}),
      ...(message.author?.avatarUrl ? { authorAvatarUrl: message.author.avatarUrl } : {})
    })
    if (out.length >= MAX_PUBLISHED_CHAT) break
  }
  return out
}

/**
 * The widget payload a publish actually sends, given what the author chose.
 *
 * This is the AUTHOR-SIDE half of the publish boundary, and it is deliberately not
 * the only one: sanitize_widget_artifact re-applies the same rules server-side over
 * whatever arrives. Two halves because they answer different questions — the server
 * one is a guarantee to READERS about what a payload can contain, this one is a
 * promise to the AUTHOR that what they didn't tick never left the device in the
 * first place. Sending everything and trusting the server to forget it is not the
 * same promise.
 *
 * The two switches are independent and both default off:
 *
 *   versions 'all'  every version's CODE, oldest first — the build history as an
 *                   installable rail rather than a single head
 *   chat true       the conversation, and with it the prompt on each version. They
 *                   are one disclosure: the prompt IS what the author typed, so
 *                   publishing the transcript while blanking the prompts would be a
 *                   distinction without a difference.
 *
 * Returns null when there is no runnable active version — a draft has nothing to
 * publish, whatever else it carries.
 */
export function publishWidgetArtifact(
  // `chat` is replaced rather than intersected: what goes IN is the live thread off
  // the local record, what comes OUT is the published projection of it, and the two
  // are different shapes wearing the same name.
  artifact: Omit<WidgetArtifact, 'chat'> & { chat?: readonly WidgetChatMessage[] },
  scope: WidgetPublishScope = DEFAULT_PUBLISH_SCOPE
): WidgetArtifact | null {
  const versions = artifact.versions ?? []
  const active = (artifact.activeVersionId
    ? versions.find((v) => v.id === artifact.activeVersionId)
    : undefined) ?? (versions.length === 1 ? versions[0] : undefined)
  if (!active?.code?.trim()) return null

  // COMPILED collapses the other two switches rather than sitting beside them: a
  // finished program has exactly one version and no words, so honouring a stray
  // `versions: 'all'` alongside it would publish the source rail the author just said
  // not to. Normalised here (not only in the dialog) so no caller can assemble an
  // inconsistent scope, and so the value echoed into the payload is the one enforced.
  const effective: WidgetPublishScope = scope.compiled
    ? { versions: 'latest', chat: false, compiled: true }
    : { versions: scope.versions, chat: scope.chat }

  // Oldest first, and always ending on the head: an installer reading the rail
  // top-to-bottom should be reading the widget being built. When the history is
  // longer than the cap it is the OLDEST that go — the recent past is the part that
  // explains the code someone is about to run.
  const runnable = effective.versions === 'all'
    ? versions.filter((v) => v.code?.trim()).slice(-MAX_PUBLISHED_VERSIONS)
    : [active]
  // A capped history that dropped the active version would install with no head.
  if (!runnable.some((v) => v.id === active.id)) runnable.push(active)

  const description = artifact.description?.trim() ?? ''
  const tags = (artifact.tags ?? []).filter((t) => typeof t === 'string' && t.trim()).slice(0, 8)
  // A compiled widget still carries its LINEAGE and its commit record. Those are
  // metadata — who committed what, when, of which code hash — and they are what keeps
  // the asset traceable and its royalty chain honest. Withholding the source is not the
  // same as withholding the credit, and only the first was asked for.
  const history = publishableHistory(artifact.history, runnable)
  // Each turn names its commit, not just the author's local version id, so the copy an
  // installer gets can link the transcript to its own re-minted versions.
  const chat = effective.chat ? publishableChat(chatWithCommitIds(artifact.chat ?? [], versions)) : []
  const icon = parseWidgetIcon(artifact.icon)

  return {
    kind: 'widget',
    title: artifact.title,
    activeVersionId: active.id,
    versionCount: Math.max(versions.length, history.length),
    scope: effective,
    versions: runnable.map((version) => ({
      id: version.id,
      // The prompt travels only with the conversation, and for the same reason.
      prompt: effective.chat ? (version.prompt ?? '') : '',
      code: version.code,
      // The tree travels with the head, or an installer runs index.js with its imports
      // pointing at files that never left the author's machine.
      ...publishedFiles(version),
      createdAt: version.createdAt,
      // Attribution and commit identity ride along; the usage does not. The commit id is
      // written out explicitly (derived when the version predates the stamp) so a reader
      // never has to re-derive it from a body it may not hold.
      provenance: publicProvenance({ origin: 'ai', ...version.provenance, commitId: commitIdOf(version) })
    })),
    connectors: (artifact.connectors ?? []).slice(0, 20),
    ...(artifact.thumbnail ? { thumbnail: artifact.thumbnail } : {}),
    ...(icon ? { icon } : {}),
    // Public market candles only (see feedWidgetArtifact and the privacy boundary
    // in ~/widgets/demoData). Attached even for a COMPILED publish: withholding
    // the source is not the same as withholding a working preview, and OHLCV for
    // a public symbol discloses nothing about the author.
    ...(demoForVersions(active) ?? {}),
    ...(chat.length ? { chat } : {}),
    ...(artifact.lineage ? { lineage: artifact.lineage } : {}),
    // The declared API travels as a DRAFT, stripped of the author's connection
    // ids — those name rows in their vault and mean nothing to anyone else. It
    // does NOT carry the API itself: an installed copy keeps this lineage and so
    // resolves the AUTHOR'S live endpoints, while publishing this draft under a
    // new holder's own username is a separate, explicit act.
    //
    // Withheld entirely by a COMPILED publish, gated here exactly as `chat` is:
    // an endpoint list is authored design, and it says what the widget does in
    // enough detail to reimplement it. sanitize_widget_api (0149) enforces the
    // same rule server-side — this is the convenience half, so the dialog's
    // preview shows what will actually leave.
    ...(artifact.api && !effective.compiled ? { api: stripApiConnections(artifact.api) } : {}),
    ...(history.length ? { history } : {}),
    ...(description ? { description } : {}),
    ...(artifact.category ? { category: normalizeWidgetCategory(artifact.category) } : {}),
    ...(tags.length ? { tags } : {})
  }
}

/** A version stamp reduced to what may be published: who made it, of what kind, from
 *  which code. `mode` is dropped — whether the author used their own key or platform
 *  credits is their business, not the installer's. */
function publicProvenance(p: WidgetVersionProvenance): WidgetVersionProvenance {
  return {
    origin: p.origin,
    ...(p.authorId ? { authorId: p.authorId } : {}),
    ...(p.authorUsername ? { authorUsername: p.authorUsername } : {}),
    ...(p.codeHash ? { codeHash: p.codeHash } : {}),
    ...(p.model ? { model: p.model } : {}),
    ...(p.fork ? { fork: true } : {}),
    ...(p.upstream ? { upstream: p.upstream } : {}),
    // The commit's place in the version tree (0192 lets these through).
    ...(isCommitId(p.commitId) ? { commitId: p.commitId } : {}),
    ...(isCommitId(p.parentCommitId) ? { parentCommitId: p.parentCommitId } : {}),
    ...(p.lineageId ? { lineageId: p.lineageId } : {}),
    ...(typeof p.n === 'number' && Number.isInteger(p.n) && p.n >= 0 ? { n: p.n } : {})
  }
}

/** Parse a widget artifact jsonb payload (feed or import RPC). */
export function parseWidgetArtifact(value: unknown): WidgetArtifact | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const a = value as Record<string, unknown>
  if (a.kind !== 'widget' || typeof a.title !== 'string' || !Array.isArray(a.versions)) return null
  return value as WidgetArtifact
}
