// A server build's commit, pushed to the widget's public repo (migration 0193).
//
// A connected client pushes its own commits (app/widgets/repo/sync); a build the server
// finishes with nobody watching would otherwise reach the repo only when the owner next
// opens the widget. Same plan, same rules — the commit is the job owner's, filed through the
// service-role-only `widget_repo_push_as`. Best effort and never throws: the registry is a
// reading of the build, never a condition of it, and on a database without 0193 it is a
// silent no-op.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { WidgetRecord, WidgetVersion } from '../../app/widgets/db'
import { planRepoPush, type PushCommit } from '../../app/widgets/repo/plan'
import { parseRepoLink } from '../../app/widgets/repo/parse'

type Db = SupabaseClient<Database>

export interface BuiltCommitPush {
  lineageId: string
  commits: PushCommit[]
}

/** What to push for a version a build just committed, or null when the widget has no live
 *  repo of its owner's (never published, sync off, or this commit forked it). */
export function repoPushFor(
  head: Pick<WidgetRecord, 'repo' | 'lineage' | 'activeVersionId'>,
  version: WidgetVersion | null,
  userId: string
): BuiltCommitPush | null {
  if (!version) return null
  const link = parseRepoLink(head.repo)
  const lineageId = head.lineage?.id
  if (!link?.lineageId || !link.sync || link.lineageId !== lineageId) return null
  const plan = planRepoPush({
    record: { versions: [version], activeVersionId: version.id, lineage: head.lineage, chat: [] },
    lineageId,
    me: userId,
    visibility: link.visibility ?? 'metadata',
    pushed: new Set()
  })
  const commits = plan.batches.flat()
  return commits.length ? { lineageId, commits } : null
}

export async function pushBuiltCommit(db: Db, userId: string, push: BuiltCommitPush | null): Promise<void> {
  if (!push) return
  try {
    const { error } = await db.rpc('widget_repo_push_as' as never, {
      p_user: userId,
      p_lineage_id: push.lineageId,
      p_commits: push.commits
    } as never)
    if (error && !['PGRST202', 'PGRST205', '42883', '42P01'].includes((error as { code?: string }).code ?? '')) {
      console.warn('[widget-build] repo push skipped', (error as { message?: string }).message)
    }
  } catch (err) {
    console.warn('[widget-build] repo push skipped', err instanceof Error ? err.message : err)
  }
}
