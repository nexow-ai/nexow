// Deployments their owner can no longer reach.
//
// A deployment is keyed by (lineage, deployer), and the only door to it in the app is a
// widget carrying that lineage: its Backend tab, its strip, its Deploy button. Removing a
// widget does not take its backend down, and neither does a widget's lineage moving on (the
// automations migration re-minted lineages on a second run). Either way the row stays live:
// it keeps its address, so a successor's Deploy under the same name was refused ("undeploy
// that app", with no app left to undeploy from), and it keeps a seat in the plan quota.
//
// What is "unreachable" is decided on POSITIVE evidence only. The deployment's own widget
// head must be there and say so — tombstoned, or carrying another lineage now. A head that
// is merely absent (never uploaded, a privacy-mode account whose cloud copy was wiped)
// proves nothing; and a privacy pause is the owner's own. Installed copies (anyone's, from
// the marketplace, a bundle or a share) and public routes are not visible from the owner's
// account, but they only matter if they CALL the backend: one that served anything other
// than its own jobs in the last day is left alone. Any failed read answers "leave it",
// never "retire it".
//
// Removing a widget files it in the library, lineage and all, and adding it back reaches the
// same backend again. So the answer has two grades: `archived` (only a library entry still
// carries the lineage) and `gone` (nothing does). Retiring is the undeploy the Backend tab
// does: the row turns `removed`, and the reaper deletes it a day later, its data with it
// (every widget_app_* table cascades). That is why every caller also asks
// deploymentHoldsData, and leaves a backend that holds anything to its owner, who can
// undeploy it from Settings → Performance → Backends.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { appTable, type DeploymentRow } from './deployments'

type Db = SupabaseClient<Database>

/** How recently a call (anything but the backend's own jobs) keeps it up: installed copies
 *  and public routes in use call it. Usage is kept per UTC day, so this reads whole days. */
export const RECENT_USE_MS = 24 * 60 * 60 * 1000

export type OrphanCandidate = Pick<DeploymentRow, 'id' | 'deployer_id' | 'lineage_id' | 'widget_id' | 'status' | 'pause_reason' | 'updated_at'>

/** `archived`: only the library still carries the lineage. `gone`: nothing does. */
export type OrphanState = 'archived' | 'gone'

interface HeadRow {
  deleted: boolean
  updated_at: string
  head_lineage: string | null
}

/**
 * Whether nothing on the deployer's screens can reach this deployment any more, and if so
 * whether the library still could. Null means "leave it": reachable, or no positive evidence.
 *
 * `settledBefore` (ms epoch) asks for evidence at least that old: a widget removed a minute
 * ago may still be on its way back through Undo.
 */
export async function deploymentOrphanState(
  supabase: Db,
  row: OrphanCandidate,
  opts: { settledBefore?: number; now?: number } = {}
): Promise<OrphanState | null> {
  if (!row.widget_id || row.status === 'removed' || row.pause_reason === 'privacy') return null
  const head = await appTable<HeadRow>(supabase, 'user_docs')
    .select('deleted, updated_at, head_lineage:data->lineage->>id')
    .eq('user_id', row.deployer_id)
    .eq('collection', 'widget')
    .eq('doc_id', row.widget_id)
    .maybeSingle()
  const h = head.data as HeadRow | null
  if (head.error || !h) return null
  const moved = !h.deleted && !!h.head_lineage && h.head_lineage !== row.lineage_id
  if (!h.deleted && !moved) return null
  if (opts.settledBefore !== undefined) {
    // A tombstone dates the removal; a moved lineage is dated by the row, which every
    // deploy and settle touches, so a backend still in use never looks settled.
    const at = Date.parse(h.deleted ? h.updated_at : row.updated_at)
    if (!Number.isFinite(at) || at > opts.settledBefore) return null
  }

  const carrying = (collection: 'widget' | 'library') =>
    appTable<{ doc_id: string }>(supabase, 'user_docs')
      .select('doc_id')
      .eq('user_id', row.deployer_id)
      .eq('collection', collection)
      .eq('deleted', false)
      .eq('data->lineage->>id', row.lineage_id)
      .limit(1)
  const sinceDay = new Date((opts.now ?? Date.now()) - RECENT_USE_MS).toISOString().slice(0, 10)
  const [onScreen, inLibrary, called] = await Promise.all([
    carrying('widget'),
    carrying('library'),
    // A failed row serves nobody, so nobody can be relying on it.
    row.status === 'failed'
      ? Promise.resolve({ data: [], error: null })
      : appTable<{ day: string }>(supabase, 'widget_app_usage')
          .select('day')
          .eq('deployment_id', row.id)
          .neq('trigger', 'job')
          .gte('day', sinceDay)
          .gt('invocations', 0)
          .limit(1)
  ])
  if (onScreen.error || inLibrary.error || called.error) return null
  if (onScreen.data?.length || called.data?.length) return null
  return inLibrary.data?.length ? 'archived' : 'gone'
}

/** Whether a live widget of the deployer carries this lineage. A failed read answers true. */
export async function lineageHasLiveWidget(supabase: Db, deployerId: string, lineageId: string): Promise<boolean> {
  const { data, error } = await appTable<{ doc_id: string }>(supabase, 'user_docs')
    .select('doc_id')
    .eq('user_id', deployerId)
    .eq('collection', 'widget')
    .eq('deleted', false)
    .eq('data->lineage->>id', lineageId)
    .limit(1)
  return !!error || !!data?.length
}

/**
 * Whether taking this backend down would lose anything: data rows, members other than the
 * deployer (who is joined automatically), secrets the owner set, or payment records. A
 * failed read answers true.
 */
export async function deploymentHoldsData(supabase: Db, row: Pick<DeploymentRow, 'id' | 'deployer_id'>): Promise<boolean> {
  const any = (q: PromiseLike<{ data: unknown[] | null; error: unknown }>) =>
    Promise.resolve(q).then((r) => !!r.error || !!r.data?.length, () => true)
  const held = await Promise.all([
    any(appTable(supabase, 'widget_app_rows').select('deployment_id').eq('deployment_id', row.id).eq('deleted', false).limit(1)),
    any(appTable(supabase, 'widget_app_members').select('user_id').eq('deployment_id', row.id).neq('user_id', row.deployer_id).limit(1)),
    any(appTable(supabase, 'widget_app_secrets').select('name').eq('deployment_id', row.id).limit(1)),
    any(appTable(supabase, 'widget_app_payments').select('id').eq('deployment_id', row.id).limit(1))
  ])
  return held.some(Boolean)
}

/**
 * May a deploy take this row down to make room (its address, or a quota seat)? Only when no
 * screen reaches it, archived or gone, and it holds nothing. No grace period: the owner is
 * deploying something else under that name or into that seat right now.
 */
export async function isRetirableForDeploy(supabase: Db, row: OrphanCandidate): Promise<boolean> {
  if (!(await deploymentOrphanState(supabase, row))) return false
  return !(await deploymentHoldsData(supabase, row))
}

/** Whether a deployment takes a seat in the plan quota. A failed one runs nothing and
 *  answers no call, so it does not; it still holds its address until it is undeployed. */
export function holdsQuotaSeat(row: Pick<DeploymentRow, 'status'>): boolean {
  return row.status !== 'failed' && row.status !== 'removed'
}
