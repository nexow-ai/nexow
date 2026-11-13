// Keep a widget's repo in the registry in step with what is committed on this device.
//
//   - a widget its owner published open-source has a LIVE repo (`repo.sync`): every commit
//     is pushed after it lands — code and, for a public repo, the turns that built it;
//   - a copy of someone else's registered widget forks on its first change, and that fork
//     is filed in the tree straight away as a `metadata` repo (who, from which version,
//     when, its numbers and pictures — not its code or chat, which stay with the forker
//     until they publish it);
//   - commits made elsewhere (the phone, a server build, another device) are pushed the
//     next time the widget is opened here (`reconcile`).
//
// Everything is best effort: the registry is a public reading of local history, never a
// condition of it. Nothing runs in privacy mode, signed out, or for a widget on a shared
// screen (those live in someone else's account).

import { getWidgetRecord, setWidgetRepo, type WidgetChatMessage, type WidgetRecord, type WidgetVersion } from '~/widgets/db'
import { collectAssetPointers } from '~/widgets/assets'
import { publishAssetCopies } from '~/widgets/assetStore'
import { isCloudMode } from '~/sync/mode'
import { liveUid } from '~/sync/session'
import { widgetCollabId } from '~/sync/collabRouting'
import type { WidgetLineage } from '~/widgets/lineage'
import type { WidgetIconSpec } from '~/widgets/widgetIcon'
import { planRepoPush } from './plan'
import { fetchTree, pushChat, pushCommits, registerRepo, registryAvailable } from './client'
import { parseRepoLink } from './parse'
import type { RepoVisibility, WidgetRepo, WidgetRepoLink } from './types'

const DEBOUNCE_MS = 2000
const PUSHED_KEY = 'nexow-repo-pushed:'
const MAX_PUSHED = 5000

const timers = new Map<string, ReturnType<typeof setTimeout>>()
const inFlight = new Map<string, Promise<void>>()
/** Upstream lineages already asked about this session: registered or not. */
const knownUpstream = new Map<string, Promise<RepoVisibility | null>>()

// ---- what this device has already pushed (an optimization: the server skips duplicates) --

function readPushed(lineageId: string): Set<string> {
  try {
    const raw = globalThis.localStorage?.getItem(PUSHED_KEY + lineageId)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

function rememberPushed(lineageId: string, ids: readonly string[]): void {
  if (!ids.length) return
  try {
    const next = [...readPushed(lineageId), ...ids]
    globalThis.localStorage?.setItem(PUSHED_KEY + lineageId, JSON.stringify([...new Set(next)].slice(-MAX_PUSHED)))
  } catch {
    // A full or blocked storage only costs a re-push the server skips.
  }
}

// ---- entry points -------------------------------------------------------------------------

/** A commit just landed on this widget: sync its repo shortly (coalescing a burst). */
export function notifyRepoCommitted(widgetId: string): void {
  if (!import.meta.client || !isCloudMode() || !registryAvailable()) return
  const pending = timers.get(widgetId)
  if (pending) clearTimeout(pending)
  timers.set(widgetId, setTimeout(() => {
    timers.delete(widgetId)
    void syncWidgetRepo(widgetId).catch((err) => console.warn('[repo] sync skipped', err))
  }, DEBOUNCE_MS))
}

/** The widget was opened here: catch up on commits made anywhere else. */
export function reconcileWidgetRepo(widgetId: string): void {
  if (!import.meta.client || !isCloudMode() || !registryAvailable()) return
  void syncWidgetRepo(widgetId).catch((err) => console.warn('[repo] reconcile skipped', err))
}

/** One sync at a time per widget; a second call while one runs waits for it. */
export function syncWidgetRepo(widgetId: string): Promise<void> {
  const running = inFlight.get(widgetId)
  if (running) return running
  const run = doSync(widgetId).finally(() => inFlight.delete(widgetId))
  inFlight.set(widgetId, run)
  return run
}

async function doSync(widgetId: string): Promise<void> {
  if (!isCloudMode() || !registryAvailable() || widgetCollabId(widgetId)) return
  const record = await getWidgetRecord(widgetId)
  if (!record?.lineage || !record.versions.length) return
  const link = parseRepoLink(record.repo)
  const owned = link?.lineageId && link.lineageId === record.lineage.id ? link : null
  if (owned) {
    if (!owned.sync) return
    const me = await liveUid()
    if (!me) return
    await pushRecord(record, owned.lineageId!, owned.visibility ?? 'metadata', me)
    return
  }
  if (await maybeAdoptOwnRepo(widgetId, record, link)) return
  await maybeRegisterFork(widgetId, record, link)
}

/** Lineages already looked up this session, for adoption: the repo when it is this
 *  account's, else null. */
const knownOwn = new Map<string, Promise<WidgetRepo | null>>()

/**
 * A widget its owner published BEFORE this device knew about the registry: the release
 * ingest (0193/0194) filed a repo for it, but the local record was never told, so its
 * history never reached the tree — 32 published widgets had repos with no versions at all.
 *
 * Adopted the first time the owner opens it: the record learns its repo, and the version
 * HISTORY goes up — who, when, which number, which commit each was built on. Never code
 * and never turns: what the release disclosed is already filed, and the owner chose that
 * shape; commit metadata travels under every publish shape (0097), so this discloses
 * nothing a listing did not. Sync stays as the repo says (off for an ingested repo).
 */
async function maybeAdoptOwnRepo(widgetId: string, record: WidgetRecord, link: WidgetRepoLink | null): Promise<boolean> {
  const lineage = record.lineage!
  // Only something this account published: the stamp a publish leaves on the record.
  const origin = record.origin as { authorId?: string | null } | undefined
  if (!origin) return false
  const me = await liveUid()
  if (!me || (origin.authorId && origin.authorId !== me)) return false
  let known = knownOwn.get(lineage.id)
  if (!known) {
    known = fetchTree(lineage.id, { limit: 1 })
      .then((tree) => {
        const repo = tree?.repos.find((r) => r.lineageId === lineage.id)
        return repo && repo.ownerId === me ? repo : null
      })
      .catch(() => null)
    knownOwn.set(lineage.id, known)
  }
  const repo = await known
  if (!repo) return false
  await setWidgetRepo(widgetId, {
    lineageId: repo.lineageId,
    visibility: repo.visibility,
    sync: repo.sync,
    ...(link?.upstream ? { upstream: link.upstream } : {})
  })
  await pushRecord(record, repo.lineageId, 'metadata', me)
  return true
}

/**
 * The record forked (its lineage is new and records the edge it came off) from a widget the
 * registry knows: file the fork, metadata only, and push its commits' metadata.
 */
async function maybeRegisterFork(widgetId: string, record: WidgetRecord, link: WidgetRepoLink | null): Promise<void> {
  const lineage = record.lineage!
  const fork = lineage.forkedFrom
  if (!fork) return
  const me = await liveUid()
  if (!me || fork.authorId !== me) return
  const upstreamVisibility = link?.upstream?.lineageId === fork.lineageId
    ? link.upstream.visibility
    : await upstreamRegistered(fork.lineageId)
  if (!upstreamVisibility) return
  const repo = await registerRepo({
    lineageId: lineage.id,
    visibility: 'metadata',
    sync: true,
    title: titleOf(record),
    icon: record.icon,
    originAt: lineage.createdAt,
    forkedFromLineageId: fork.lineageId,
    forkedFromCommitId: fork.atCommitId
  })
  if (!repo) return
  await setWidgetRepo(widgetId, {
    lineageId: repo.lineageId,
    visibility: repo.visibility,
    sync: repo.sync,
    upstream: { lineageId: fork.lineageId, visibility: upstreamVisibility }
  })
  await pushRecord(record, repo.lineageId, repo.visibility, me)
}

function upstreamRegistered(lineageId: string): Promise<RepoVisibility | null> {
  let known = knownUpstream.get(lineageId)
  if (!known) {
    known = fetchTree(lineageId, { limit: 1 })
      .then((tree) => tree?.repos.find((r) => r.lineageId === lineageId)?.visibility ?? null)
      .catch(() => null)
    knownUpstream.set(lineageId, known)
  }
  return known
}

async function pushRecord(
  record: Pick<WidgetRecord, 'versions' | 'activeVersionId' | 'lineage' | 'chat'>,
  lineageId: string,
  visibility: RepoVisibility,
  me: string,
  withBody?: (versionId: string) => boolean,
  /** Ignore what this device already pushed: the repo just started publishing code, so
   *  commits filed as metadata go up again to carry their bodies (0195). */
  fresh = false
): Promise<void> {
  const pushed = fresh ? new Set<string>() : readPushed(lineageId)
  const plan = planRepoPush({ record, lineageId, me, visibility, pushed, withBody })
  for (const batch of plan.batches) {
    // Commits that carry their CODE make it public; the files that code shows go with it.
    const withCode = batch.filter((c) => c.files?.length)
    if (withCode.length) await publishAssetCopies(collectAssetPointers(withCode)).catch(() => 0)
    const accepted = await pushCommits(lineageId, batch)
    if (accepted === null) return
    // Accepted or skipped (already there, or not this person's to file): either way done.
    rememberPushed(lineageId, batch.map((c) => c.id))
  }
  if (plan.turns.length) {
    const sent = await pushChat(lineageId, plan.turns)
    if (sent !== null) rememberPushed(lineageId, plan.turns.map((t) => `turn:${t.id}`))
  }
}

function titleOf(record: WidgetRecord): string | undefined {
  const title = record.meta?.title?.trim()
  return title || undefined
}

/**
 * The owner published this widget: open its repo at the published visibility and push its
 * whole local history (the release ingest has already filed what the payload carried; this
 * adds everything the payload did not — every older version, the full conversation).
 */
export async function publishWidgetRepo(input: {
  widgetId?: string
  lineage: WidgetLineage
  versions: WidgetVersion[]
  activeVersionId: string | null
  chat?: WidgetChatMessage[]
  visibility: RepoVisibility
  sync: boolean
  /** The author published every version's code (scope.versions = 'all'). Otherwise only
   *  the head's code opens now; older commits go up as metadata. */
  allVersions?: boolean
  title?: string
  icon?: WidgetIconSpec
}): Promise<void> {
  if (!isCloudMode() || !registryAvailable()) return
  if (input.widgetId && widgetCollabId(input.widgetId)) return
  const me = await liveUid()
  if (!me) return
  const fork = input.lineage.forkedFrom
  const repo = await registerRepo({
    lineageId: input.lineage.id,
    visibility: input.visibility,
    sync: input.sync,
    title: input.title,
    icon: input.icon,
    originAt: input.lineage.createdAt,
    ...(fork ? { forkedFromLineageId: fork.lineageId, forkedFromCommitId: fork.atCommitId } : {})
  })
  if (!repo) return
  if (input.widgetId) {
    const record = await getWidgetRecord(input.widgetId)
    if (record?.lineage?.id === repo.lineageId) {
      const previous = parseRepoLink(record.repo)
      await setWidgetRepo(input.widgetId, {
        lineageId: repo.lineageId,
        visibility: repo.visibility,
        sync: repo.sync,
        ...(previous?.upstream ? { upstream: previous.upstream } : {})
      })
    }
  }
  await pushRecord(
    { versions: input.versions, activeVersionId: input.activeVersionId, lineage: input.lineage, chat: input.chat },
    repo.lineageId,
    repo.visibility,
    me,
    input.allVersions ? undefined : (versionId) => versionId === input.activeVersionId
  )
}

/**
 * The repo a publish opens: the conversation published → `public`; code only → `source`;
 * compiled or sold → `metadata` (the server enforces the paywall half too). A compiled or
 * sold widget does not sync: its owner chose one release, not a live history.
 */
export function repoForPublish(scope: { chat?: boolean; compiled?: boolean } | null | undefined, priced = false): {
  visibility: RepoVisibility
  sync: boolean
} {
  if (!scope || scope.compiled || priced) return { visibility: 'metadata', sync: false }
  return { visibility: scope.chat ? 'public' : 'source', sync: true }
}

/** The owner turned live sync on or off (or lowered visibility) from the builder. */
export async function updateWidgetRepo(
  widgetId: string,
  patch: { sync?: boolean; visibility?: RepoVisibility }
): Promise<WidgetRepoLink | null> {
  const record = await getWidgetRecord(widgetId)
  const link = parseRepoLink(record?.repo)
  if (!record?.lineage || !link?.lineageId || link.lineageId !== record.lineage.id) return null
  const repo = await registerRepo({
    lineageId: link.lineageId,
    visibility: patch.visibility ?? link.visibility ?? 'metadata',
    sync: patch.sync ?? link.sync ?? false
  })
  if (!repo) return null
  const next: WidgetRepoLink = { ...link, visibility: repo.visibility, sync: repo.sync }
  await setWidgetRepo(widgetId, next)
  if (repo.sync) notifyRepoCommitted(widgetId)
  return next
}

/**
 * The owner opens their repo's code (a fork they now publish, or a widget whose earlier
 * history they now share): raise its visibility and push every commit again WITH its code —
 * the registry attaches bodies to commits it already holds (0195), never replacing one.
 */
export async function openWidgetRepo(
  widgetId: string,
  visibility: Exclude<RepoVisibility, 'metadata'>
): Promise<WidgetRepoLink | null> {
  const next = await updateWidgetRepo(widgetId, { visibility, sync: true })
  if (!next?.lineageId || next.visibility === 'metadata') return next
  const record = await getWidgetRecord(widgetId)
  const me = await liveUid()
  if (record && me) await pushRecord(record, next.lineageId, next.visibility ?? visibility, me, undefined, true)
  return next
}

/** The repo this account owns for a local widget, when it has one. */
export async function ownedRepoLink(widgetId: string): Promise<WidgetRepoLink | null> {
  const record = await getWidgetRecord(widgetId)
  const link = parseRepoLink(record?.repo)
  return link?.lineageId && record?.lineage?.id === link.lineageId ? link : null
}
