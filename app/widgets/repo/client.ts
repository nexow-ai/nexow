// The widget registry's RPCs (migration 0193), typed and parsed.
//
// Deploys ship before migrations on the shared database (see the 0193 header), so every call
// tolerates the functions being missing: the first PGRST202 / 42883 switches the registry off
// for the session and every later call answers null without a request. Nothing in the app
// depends on the registry being there — it is a reading of what already exists locally.

import { liveUid, syncClient } from '~/sync/session'
import { parseCheckout, parseCommits, parseRepo, parseTree } from './parse'
import type { RepoCheckout, RepoCommit, RepoTree, RepoVisibility, WidgetRepo } from './types'
import type { PushCommit, PushTurn } from './plan'

let unavailable = false

/** PostgREST's "that function / table is not here" family — the migration is not applied. */
export function isSchemaMissing(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'PGRST202' || code === 'PGRST205' || code === '42883' || code === '42P01'
}

/** False once a call has shown the registry is not deployed on this backend. */
export function registryAvailable(): boolean {
  return !unavailable
}

/** Test seam. */
export function resetRegistryAvailability(): void {
  unavailable = false
}

export class RepoError extends Error {
  constructor(readonly code: string | undefined, message: string) {
    super(message)
    this.name = 'RepoError'
  }
}

async function rpc(fn: string, args: Record<string, unknown>, opts: { auth?: boolean } = {}): Promise<unknown | null> {
  if (unavailable) return null
  const client = syncClient()
  if (!client) return null
  if (opts.auth && !(await liveUid())) return null
  const { data, error } = await client.rpc(fn as never, args as never)
  if (error) {
    if (isSchemaMissing(error)) {
      unavailable = true
      return null
    }
    throw new RepoError((error as { code?: string }).code, (error as { message?: string }).message ?? fn)
  }
  return data
}

export async function registerRepo(input: {
  lineageId: string
  visibility: RepoVisibility
  sync: boolean
  title?: string
  icon?: unknown
  originAt?: number
  forkedFromLineageId?: string
  forkedFromCommitId?: string
}): Promise<WidgetRepo | null> {
  const data = await rpc('widget_repo_register', {
    p_lineage_id: input.lineageId,
    p_visibility: input.visibility,
    p_sync: input.sync,
    p_title: input.title ?? null,
    p_icon: input.icon ?? null,
    p_origin_at_ms: input.originAt ?? null,
    p_forked_from_lineage_id: input.forkedFromLineageId ?? null,
    p_forked_from_commit_id: input.forkedFromCommitId ?? null
  }, { auth: true })
  return data === null ? null : parseRepo(data)
}

export async function pushCommits(lineageId: string, commits: PushCommit[]): Promise<string[] | null> {
  if (!commits.length) return []
  const data = await rpc('widget_repo_push', { p_lineage_id: lineageId, p_commits: commits }, { auth: true })
  if (data === null) return null
  const accepted = (data as { accepted?: unknown }).accepted
  return Array.isArray(accepted) ? accepted.filter((x): x is string => typeof x === 'string') : []
}

export async function pushChat(lineageId: string, turns: PushTurn[]): Promise<number | null> {
  if (!turns.length) return 0
  const data = await rpc('widget_repo_push_chat', { p_lineage_id: lineageId, p_turns: turns.slice(0, 200) }, { auth: true })
  return data === null ? null : Number((data as { accepted?: unknown }).accepted ?? 0)
}

export async function markThumb(lineageId: string, commitId: string): Promise<boolean> {
  return (await rpc('widget_repo_set_thumb', { p_lineage_id: lineageId, p_commit_id: commitId }, { auth: true })) === true
}

export async function hideFork(lineageId: string, hidden = true): Promise<boolean> {
  return (await rpc('widget_repo_hide_fork', { p_lineage_id: lineageId, p_hidden: hidden }, { auth: true })) === true
}

export async function fetchTree(lineageId: string, opts: { limit?: number; before?: number } = {}): Promise<RepoTree | null> {
  const data = await rpc('widget_repo_tree', {
    p_lineage_id: lineageId,
    p_limit: opts.limit ?? 100,
    p_before: opts.before ? new Date(opts.before).toISOString() : null
  })
  return data === null ? null : parseTree(data)
}

export async function fetchCommits(lineageId: string, opts: { beforeN?: number; limit?: number } = {}): Promise<RepoCommit[] | null> {
  const data = await rpc('widget_repo_commits', {
    p_lineage_id: lineageId,
    p_before_n: opts.beforeN ?? null,
    p_limit: opts.limit ?? 200
  })
  return data === null ? null : parseCommits(data)
}

export async function checkout(
  lineageId: string,
  commitId: string,
  opts: { bodies?: number; withPath?: boolean } = {}
): Promise<RepoCheckout | null> {
  const data = await rpc('widget_repo_checkout', {
    p_lineage_id: lineageId,
    p_commit_id: commitId,
    p_bodies: opts.bodies ?? 10,
    p_with_path: opts.withPath ?? true
  })
  return data === null ? null : parseCheckout(data)
}
