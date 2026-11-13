// Parse what the registry returns. It is network data — every field is checked before it is
// believed, and a URL is only ever an https one (it renders in every reader's browser).

import { isCommitId } from '~/widgets/commitId'
import type { RepoBody, RepoChatTurn, RepoCheckout, RepoCommit, RepoTree, RepoVisibility, WidgetRepo, WidgetRepoLink } from './types'

type Obj = Record<string, unknown>

function obj(value: unknown): Obj | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : null
}
function str(value: unknown, max = 200): string | undefined {
  return typeof value === 'string' && value && value.length <= max ? value : undefined
}
function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
function https(value: unknown): string | undefined {
  const url = str(value, 1000)
  return url && /^https:\/\/[^\s<>"']+$/.test(url) ? url : undefined
}
function visibility(value: unknown): RepoVisibility {
  return value === 'source' || value === 'public' ? value : 'metadata'
}

export function parseRepo(raw: unknown): WidgetRepo | null {
  const r = obj(raw)
  const lineageId = str(r?.lineageId, 64)
  const rootLineageId = str(r?.rootLineageId, 64)
  if (!r || !lineageId || !rootLineageId) return null
  const icon = obj(r.icon)
  const iconUrl = https(icon?.url)
  return {
    lineageId,
    rootLineageId,
    ...(str(r.forkedFromLineageId, 64) ? { forkedFromLineageId: str(r.forkedFromLineageId, 64) } : {}),
    ...(isCommitId(r.forkedFromCommitId) ? { forkedFromCommitId: r.forkedFromCommitId } : {}),
    ...(r.forkVerified === true ? { forkVerified: true } : {}),
    ...(str(r.ownerId, 64) ? { ownerId: str(r.ownerId, 64) } : {}),
    ...(str(r.ownerUsername, 64) ? { ownerUsername: str(r.ownerUsername, 64) } : {}),
    ...(https(r.ownerAvatarUrl) ? { ownerAvatarUrl: https(r.ownerAvatarUrl) } : {}),
    title: str(r.title, 120) ?? '',
    ...(iconUrl ? { icon: { url: iconUrl, ...(str(icon?.kind, 16) ? { kind: str(icon?.kind, 16) } : {}) } } : {}),
    visibility: visibility(r.visibility),
    sync: r.sync === true,
    ...(r.hidden === true ? { hidden: true } : {}),
    ...(isCommitId(r.headCommitId) ? { headCommitId: r.headCommitId } : {}),
    commitCount: num(r.commitCount) ?? 0,
    forkCount: num(r.forkCount) ?? 0,
    cloneCount: num(r.cloneCount) ?? 0,
    ...(str(r.releaseAssetId, 64) ? { releaseAssetId: str(r.releaseAssetId, 64) } : {}),
    ...(num(r.originAt) !== undefined ? { originAt: num(r.originAt) } : {}),
    ...(num(r.registeredAt) !== undefined ? { registeredAt: num(r.registeredAt) } : {}),
    ...(num(r.lastCommitAt) !== undefined ? { lastCommitAt: num(r.lastCommitAt) } : {})
  }
}

export function parseCommit(raw: unknown): RepoCommit | null {
  const c = obj(raw)
  if (!c || !isCommitId(c.id) || !str(c.lineageId, 64)) return null
  const origin = c.origin === 'manual' || c.origin === 'import' || c.origin === 'amend' ? c.origin : 'ai'
  const n = num(c.n)
  return {
    id: c.id,
    lineageId: str(c.lineageId, 64)!,
    ...(str(c.parentLineageId, 64) ? { parentLineageId: str(c.parentLineageId, 64) } : {}),
    ...(isCommitId(c.parentId) ? { parentId: c.parentId } : {}),
    n: n !== undefined && Number.isInteger(n) && n >= 0 ? n : 0,
    ...(str(c.authorId, 64) ? { authorId: str(c.authorId, 64) } : {}),
    ...(str(c.authorUsername, 64) ? { authorUsername: str(c.authorUsername, 64) } : {}),
    ...(c.authorAsserted === true ? { authorAsserted: true } : {}),
    origin,
    ...(str(c.model, 64) ? { model: str(c.model, 64) } : {}),
    ...(str(c.codeHash, 64) ? { codeHash: str(c.codeHash, 64) } : {}),
    ...(c.fork === true ? { fork: true } : {}),
    createdAt: num(c.createdAt) ?? 0,
    ...(c.thumb === true ? { thumb: true } : {}),
    ...(c.hasBody === true ? { hasBody: true } : {})
  }
}

export function parseCommits(raw: unknown): RepoCommit[] {
  return Array.isArray(raw) ? raw.map(parseCommit).filter((c): c is RepoCommit => !!c) : []
}

export function parseTree(raw: unknown): RepoTree | null {
  const t = obj(raw)
  const rootLineageId = str(t?.rootLineageId, 64)
  if (!t || !rootLineageId) return null
  return {
    rootLineageId,
    chain: Array.isArray(t.chain) ? t.chain.filter((x): x is string => typeof x === 'string' && x.length <= 64) : [],
    repos: Array.isArray(t.repos) ? t.repos.map(parseRepo).filter((r): r is WidgetRepo => !!r) : [],
    more: t.more === true
  }
}

function parseBody(raw: unknown): RepoBody | null {
  const b = obj(raw)
  const code = typeof b?.code === 'string' ? b.code : null
  if (!b || code === null || !str(b.lineageId, 64)) return null
  const files = Array.isArray(b.files)
    ? b.files
        .map((f) => obj(f))
        .filter((f): f is Obj => !!f && typeof f.path === 'string' && typeof f.code === 'string')
        .map((f) => ({ path: f.path as string, code: f.code as string }))
    : undefined
  return {
    lineageId: str(b.lineageId, 64)!,
    code,
    ...(files?.length ? { files } : {}),
    ...(typeof b.prompt === 'string' ? { prompt: b.prompt.slice(0, 4000) } : {})
  }
}

function parseTurn(raw: unknown): RepoChatTurn | null {
  const t = obj(raw)
  if (!t || (t.role !== 'user' && t.role !== 'assistant') || typeof t.content !== 'string' || !str(t.id, 96)) return null
  return {
    id: str(t.id, 96)!,
    lineageId: str(t.lineageId, 64) ?? '',
    role: t.role,
    content: t.content.slice(0, 4000),
    at: num(t.at) ?? 0,
    ...(isCommitId(t.commitId) ? { commitId: t.commitId } : {}),
    ...(str(t.authorId, 64) ? { authorId: str(t.authorId, 64) } : {}),
    ...(str(t.authorUsername, 64) ? { authorUsername: str(t.authorUsername, 64) } : {}),
    ...(https(t.authorAvatarUrl) ? { authorAvatarUrl: https(t.authorAvatarUrl) } : {})
  }
}

export function parseCheckout(raw: unknown): RepoCheckout | null {
  const c = obj(raw)
  const repo = parseRepo(c?.repo)
  const commit = parseCommit(c?.commit)
  if (!c || !repo || !commit) return null
  const bodies: Record<string, RepoBody> = {}
  const rawBodies = obj(c.bodies)
  for (const [id, body] of Object.entries(rawBodies ?? {})) {
    const parsed = isCommitId(id) ? parseBody(body) : null
    if (parsed) bodies[id] = parsed
  }
  return {
    repo,
    commit,
    path: parseCommits(c.path),
    bodies,
    chat: Array.isArray(c.chat) ? c.chat.map(parseTurn).filter((t): t is RepoChatTurn => !!t) : []
  }
}

/** The head field, read off replicated data. */
export function parseRepoLink(raw: unknown): WidgetRepoLink | null {
  const r = obj(raw)
  if (!r) return null
  const upstream = obj(r.upstream)
  const upstreamId = str(upstream?.lineageId, 64)
  const link: WidgetRepoLink = {
    ...(str(r.lineageId, 64) ? { lineageId: str(r.lineageId, 64) } : {}),
    ...(r.visibility ? { visibility: visibility(r.visibility) } : {}),
    ...(typeof r.sync === 'boolean' ? { sync: r.sync } : {}),
    ...(upstreamId ? { upstream: { lineageId: upstreamId, visibility: visibility(upstream?.visibility) } } : {})
  }
  return link.lineageId || link.upstream ? link : null
}
