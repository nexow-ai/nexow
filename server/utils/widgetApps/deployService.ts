// Deploying a widget's backend — the one code path behind the deploy route, the
// sweep's re-drive of a stuck deployment, and the bots/agents migration.
//
// The deployments row is the lock: a deploy flips it to `deploying` with a lease
// before any engine work, so a second click (or a racing sweep) answers 409 instead
// of uploading twice; a Worker eviction mid-deploy leaves a row whose lease expires,
// and the sweep re-drives it through this same function. Everything the engine is
// handed is read server-side from user_docs — the client names a widget and a
// version, never a tree — and the row records exactly what went up (`version_id`,
// `tree_hash`, the manifest) so the Backend tab can say whether the running backend
// matches the editor.
//
// After the upload the backend is asked to `describe` itself and the manifest is
// linted against the handler names it actually exports: a declared route or job
// without a handler is a deploy FAILURE naming it, not a 500 at first call. Only
// then do the jobs rows exist, so a job can never be due for a backend that cannot
// run it.
//
// Takes `supabase` and `env` as parameters (no H3 event required) because the
// sweep runs it from a task.

import type { H3Event } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { AppearanceTier } from '~/billing/entitlements'
import { validateFiles, versionFiles, type WidgetFile } from '~/widgets/files'
import { hashWidgetFiles } from '~/widgets/db/codeHash'
import type { WidgetVersion } from '~/widgets/db'
import {
  agentJobName,
  formatManifestIssues,
  lintManifestAgainstExports,
  scheduleToMs,
  SLUG_MAX_CHARS,
  validateBackendFiles,
  type AppManifest,
  type BackendExports
} from '~/widgets/apps/manifest'
import { appManifestOf, backendFiles, isAppWidget } from '~/widgets/apps/tree'
import { AI_DEPLOYMENT_QUOTAS, DEPLOYMENT_QUOTAS, clampScheduleMs, widgetAppLimits } from '~/widgets/apps/plans'
import { scheduleJitterMs } from '~/widgets/apps/health'
import { readWidgetDoc } from '../widgetBuildJobs'
import { readAccountTier } from '../accountTier'
import { logDeploymentLifecycle } from '../widgetActivity'
import { decryptSecret } from '../secretBox'
import { widgetAppEngine, type EngineModule, type WidgetAppEngine } from './engine'
import { storedManifest } from './realtimePublish'
import { JOB_APPROVAL_PAUSE, applyRouteHolds, jobsNeedApproval, type HeldManifest } from './holds'
import { holdsQuotaSeat, isRetirableForDeploy, lineageHasLiveWidget, type OrphanCandidate } from './orphans'
import {
  appTable,
  engineDeployment,
  forgetDeployment,
  invokeDeployment,
  loadDeploymentFor,
  type DeploymentRow,
  type InvocationEnvelope,
  type JobRow
} from './deployments'

type Db = SupabaseClient<Database>

/** How long a deploy may hold the row. An upload plus a describe round trip is a few
 *  seconds; the lease is generous so a slow Cloudflare API never makes a live deploy
 *  look abandoned to the sweep (which would start a second one on top of it). */
export const DEPLOY_LEASE_MS = 90_000

/** `widget_app_secrets` — see migration 0166. */
export interface SecretRow {
  deployment_id: string
  name: string
  ciphertext: string
  iv: string
  key_fingerprint: string | null
}

/** `widget_app_members` — the app's own user list. */
export interface MemberRow {
  deployment_id: string
  user_id: string
  role: 'owner' | 'admin' | 'member'
  status: 'active' | 'pending' | 'banned'
  joined_at?: string
  updated_at?: string
}

export type DeployRefusal =
  | 'notFound'
  | 'noVersion'
  | 'notApp'
  | 'invalidTree'
  | 'invalidManifest'
  | 'noLineage'
  | 'quota'
  | 'aiQuota'
  | 'deployInProgress'
  | 'slugTaken'
  | 'deployFailed'

export type DeployWidgetAppResult =
  | { ok: true; deployment: DeploymentRow }
  | {
      ok: false
      reason: DeployRefusal
      /** The HTTP status a route should answer with. */
      status: number
      message: string
      issues?: string[]
      /** The row as left behind (status 'failed' with its error), when one exists. */
      deployment?: DeploymentRow
    }

export interface DeployWidgetAppInput {
  event?: H3Event
  supabase: Db
  /** The Cloudflare env bag when there is one; absent → the node engine. */
  env?: Record<string, unknown> | null
  userId: string
  widgetId: string
  /** Defaults to the widget's active version. */
  versionId?: string | null
  engine?: WidgetAppEngine
  now?: number
  /** Jitter source for new jobs' first slot (tests pin it). */
  rand?: () => number
  /** On a slug clash, deploy under `<slug>-2`, `-3`… instead of refusing. For deploys
   *  nobody is watching; a person gets the refusal and picks the name. */
  autoSlug?: boolean
  /** A deploy nobody pressed a button for: what would act with the owner's money or accounts
   *  waits for their yes (see holds.ts), and a tree already live is not uploaded again. */
  holdRisky?: boolean
}

const refuse = (
  reason: DeployRefusal,
  status: number,
  message: string,
  extra: { issues?: string[]; deployment?: DeploymentRow } = {}
): DeployWidgetAppResult => ({ ok: false, reason, status, message, ...extra })

/** How many names an automatic deploy tries: the slug, then `-2` up to `-5`. */
const AUTO_SLUG_ATTEMPTS = 5

/** The slug itself when `n` is 1, else the slug shortened to leave room for `-n` while
 *  staying inside SLUG_RE (which also refuses a trailing hyphen before the suffix's). */
export function suffixedSlug(slug: string, n: number): string {
  if (n <= 1) return slug
  const suffix = `-${n}`
  return slug.slice(0, SLUG_MAX_CHARS - suffix.length).replace(/-+$/, '') + suffix
}

/** The deployer's other rows, as much of each as the quota, the slug and orphans.ts read. */
type Neighbour = OrphanCandidate & Pick<DeploymentRow, 'slug' | 'manifest'>

/** How many of the deployer's rows one deploy will inspect for orphans before giving up on
 *  making room: each costs a handful of reads, and the sweep tidies the rest. */
const RETIRE_CHECKS = 10

/**
 * This widget's own backend, still filed under the lineage the widget had before its lineage
 * moved. Without this, a record re-created under a fresh lineage looked undeployed. Causes:
 *   - the automations migration minted a lineage on every re-creation until 2026-11-14;
 *   - a head written without its lineage gets a fresh one at its next commit.
 * The Deploy that followed was then refused on its own address, or put up a second backend
 * beside the first.
 *
 * The row is treated as this app when all three hold:
 *   - it belongs to this widget;
 *   - it answers to the address app.json asks for, or to the suffixed one an automatic deploy
 *     gave it;
 *   - no other widget of the deployer still carries its old lineage.
 * It then moves to the widget's lineage, keeping its id, data, jobs, secrets and public
 * address. A different slug in the same widget is a different app (a new conversation in an
 * emptied box): it gets its own row, and the old one is left to orphans.ts. Any failed read
 * or a racing deploy (the (lineage, deployer) key) answers null, and the normal path runs.
 */
async function adoptMovedDeployment(
  supabase: Db,
  deployerId: string,
  widgetId: string,
  lineageId: string,
  slug: string,
  nowIso: string
): Promise<DeploymentRow | null> {
  const names = Array.from({ length: AUTO_SLUG_ATTEMPTS }, (_, n) => suffixedSlug(slug, n + 1))
  const table = appTable<DeploymentRow>(supabase, 'widget_app_deployments')
  const { data, error } = await table.select('*').eq('deployer_id', deployerId).eq('widget_id', widgetId).neq('status', 'removed')
  if (error) return null
  const row = ((data ?? []) as DeploymentRow[]).find((r) => r.lineage_id !== lineageId && names.includes(r.slug))
  if (!row || (await lineageHasLiveWidget(supabase, deployerId, row.lineage_id))) return null
  const { data: moved, error: moveError } = await table
    .update({ lineage_id: lineageId, updated_at: nowIso })
    .eq('id', row.id)
    .eq('lineage_id', row.lineage_id)
    .select('*')
  const adopted = moveError ? undefined : (moved as DeploymentRow[] | null)?.[0]
  if (!adopted) return null
  forgetDeployment(adopted.id)
  console.info('[widget-apps] moved a backend to its widget\'s new lineage', adopted.id, row.lineage_id, '->', lineageId)
  return adopted
}

/** A 23505 on the deployer+slug index, as opposed to the (lineage, deployer) key. */
function isSlugConflict(error: { code?: string; message?: string; details?: string } | null | undefined): boolean {
  if (error?.code !== '23505') return false
  return /deployer_slug_live_idx|\(deployer_id, slug\)/.test(`${error.message ?? ''} ${error.details ?? ''}`)
}

function pickVersion(versions: WidgetVersion[], activeId: string | null, wanted: string | null | undefined): WidgetVersion | null {
  if (wanted) return versions.find((v) => v.id === wanted) ?? null
  if (activeId) {
    const active = versions.find((v) => v.id === activeId)
    if (active) return active
  }
  // No active pointer (a freshly imported record): the newest commit is what the
  // editor shows, so it is what "deploy" means.
  return versions.length ? versions[versions.length - 1]! : null
}

export function backendModulesOf(files: readonly WidgetFile[]): EngineModule[] {
  return backendFiles(files).map((f) => ({ path: f.path, code: f.code }))
}

/**
 * The declared secrets' values, decrypted for this upload only. A name declared in
 * the manifest but never set is simply absent (the prelude's `secrets.get` answers
 * undefined); a stored value whose name the manifest no longer declares is NOT
 * bound — the manifest is the allow-list, in both directions.
 */
export async function loadDeploymentSecrets(
  supabase: Db,
  deploymentId: string,
  manifest: AppManifest,
  event?: H3Event
): Promise<Record<string, string>> {
  const declared = new Set(manifest.secrets ?? [])
  if (!declared.size) return {}
  const { data, error } = await appTable<SecretRow>(supabase, 'widget_app_secrets')
    .select('name, ciphertext, iv')
    .eq('deployment_id', deploymentId)
  if (error) throw new Error(`secrets read failed: ${error.message}`)
  const out: Record<string, string> = {}
  for (const row of (data ?? []) as SecretRow[]) {
    if (!declared.has(row.name)) continue
    try {
      out[row.name] = await decryptSecret(row.ciphertext, row.iv, event)
    } catch {
      // Sealed under a different NUXT_SECRETS_KEY than this deployment holds. Say
      // which secret rather than letting WebCrypto's bare auth-tag error through.
      throw new Error(`secret ${row.name} could not be decrypted — set it again`)
    }
  }
  return out
}

/** The backend modules of the version a deployment row points at, re-read from
 *  user_docs (the row never stores code). */
export async function loadDeploymentModules(
  supabase: Db,
  deployment: Pick<DeploymentRow, 'deployer_id' | 'widget_id' | 'version_id'>
): Promise<EngineModule[]> {
  if (!deployment.widget_id) throw new Error('this deployment has no widget to read')
  const record = await readWidgetDoc(supabase, deployment.deployer_id, deployment.widget_id)
  if (!record) throw new Error('the deployed widget no longer exists')
  const version = pickVersion(record.versions, record.activeVersionId, deployment.version_id)
  if (!version) throw new Error('the deployed version no longer exists')
  return backendModulesOf(versionFiles(version))
}

function deployTags(row: Pick<DeploymentRow, 'deployer_id' | 'lineage_id'>, tier: AppearanceTier): string[] {
  return [`deployer:${row.deployer_id}`, `lineage:${row.lineage_id}`, `plan:${tier}`]
}

async function markFailed(supabase: Db, id: string, message: string, nowIso: string, event?: H3Event): Promise<DeploymentRow | undefined> {
  const { data } = await appTable<DeploymentRow>(supabase, 'widget_app_deployments')
    .update({ status: 'failed', status_error: message.slice(0, 2000), lease_until: null, updated_at: nowIso })
    .eq('id', id)
    .select('*')
  forgetDeployment(id)
  const failed = (data as DeploymentRow[] | null)?.[0]
  if (failed) logDeploymentLifecycle(failed, 'deploy', 'error', message, event)
  return failed
}


/**
 * Reconcile `widget_app_jobs` with the manifest: declared jobs are upserted (an
 * existing job keeps its `next_run_at`, a new one gets a jittered first slot so a
 * fleet deployed in one sitting does not stampede one sweep), undeclared jobs are
 * deleted. A redeploy re-enables jobs the sweep auto-paused: the author just shipped
 * a fix, and leaving the job disabled would make the fix look like it did nothing.
 */
export async function syncDeploymentJobs(
  supabase: Db,
  deployment: Pick<DeploymentRow, 'id' | 'manifest'>,
  tier: AppearanceTier,
  now: number,
  rand: () => number = Math.random,
  opts: { holdRisky?: boolean } = {}
): Promise<void> {
  const jobs = appTable<JobRow>(supabase, 'widget_app_jobs')
  const { data: existingRows, error } = await jobs.select('name, next_run_at, enabled, pause_reason').eq('deployment_id', deployment.id)
  if (error) throw new Error(`jobs read failed: ${error.message}`)
  const existing = new Map<string, string | null>()
  const standing = new Map<string, Pick<JobRow, 'enabled' | 'pause_reason'>>()
  for (const r of (existingRows ?? []) as Pick<JobRow, 'name' | 'next_run_at' | 'enabled' | 'pause_reason'>[]) {
    existing.set(r.name, r.next_run_at)
    standing.set(r.name, r)
  }
  // An automatic deploy never starts a held job, and never restarts one the owner stopped; a
  // job they approved stays approved. A person pressing Deploy is their yes to all of it.
  const hold = !!opts.holdRisky && jobsNeedApproval(deployment.manifest)

  // A scheduled agent is a job row too (`agent:<key>`); the sweep hands it to the host's
  // agent runner instead of the backend (jobRunner.ts).
  const declared: [string, { schedule: string }][] = [
    ...Object.entries(deployment.manifest.jobs ?? {}),
    ...Object.entries(deployment.manifest.agents ?? {})
      .filter(([, a]) => !!a.schedule)
      .map(([key, a]): [string, { schedule: string }] => [agentJobName(key), { schedule: a.schedule! }])
  ]
  const rows: Partial<JobRow>[] = []
  for (const [name, spec] of declared) {
    const requested = scheduleToMs(spec.schedule)
    if (requested === null) continue // validateManifest refused this already
    const interval = clampScheduleMs(requested, tier)
    const nextRunAt = existing.has(name)
      ? existing.get(name) ?? new Date(now + scheduleJitterMs(interval, rand)).toISOString()
      : new Date(now + scheduleJitterMs(interval, rand)).toISOString()
    rows.push({
      deployment_id: deployment.id,
      name,
      schedule: spec.schedule,
      interval_ms: interval,
      enabled: hold ? standing.get(name)?.enabled ?? false : true,
      pause_reason: hold ? (standing.has(name) ? standing.get(name)!.pause_reason ?? null : JOB_APPROVAL_PAUSE) : null,
      consecutive_failures: 0,
      next_run_at: nextRunAt
    })
  }
  if (rows.length) {
    const { error: upsertError } = await jobs.upsert(rows, { onConflict: 'deployment_id,name' })
    if (upsertError) throw new Error(`jobs upsert failed: ${upsertError.message}`)
  }
  const declaredNames = new Set(declared.map(([name]) => name))
  const stale = [...existing.keys()].filter((name) => !declaredNames.has(name))
  if (stale.length) {
    const { error: deleteError } = await jobs.delete().eq('deployment_id', deployment.id).in('name', stale)
    if (deleteError) throw new Error(`jobs prune failed: ${deleteError.message}`)
  }
}

/**
 * Upload (or re-upload) the deployer's backend and activate it.
 *
 * Never throws for anything the author did: an invalid tree, a missing handler, a
 * failed upload all come back `ok: false` with a reason and — once a row exists —
 * the row left in `failed` with the message. It DOES throw on a database error,
 * which the route turns into a 500 and the sweep logs.
 */
export async function deployWidgetApp(i: DeployWidgetAppInput): Promise<DeployWidgetAppResult> {
  const now = i.now ?? Date.now()
  const nowIso = new Date(now).toISOString()
  const rand = i.rand ?? Math.random

  // ---- 1. The tree, read server-side. ----------------------------------------
  const record = await readWidgetDoc(i.supabase, i.userId, i.widgetId)
  if (!record) return refuse('notFound', 404, 'Widget not found')
  const version = pickVersion(record.versions, record.activeVersionId, i.versionId)
  if (!version) return refuse('noVersion', 404, 'This widget has no version to deploy')
  const files = versionFiles(version)
  if (!isAppWidget(files)) {
    return refuse('notApp', 400, 'This widget has no backend — add an app.json and a backend/index.js to deploy it')
  }
  const treeIssue = validateFiles(files) ?? validateBackendFiles(files)
  if (treeIssue) return refuse('invalidTree', 400, treeIssue)
  const manifestResult = appManifestOf(files)
  if (!manifestResult || !manifestResult.ok) {
    const issues = manifestResult ? manifestResult.issues.map((x) => (x.at ? `${x.at}: ${x.message}` : x.message)) : ['app.json is missing']
    return refuse('invalidManifest', 400, manifestResult ? formatManifestIssues(manifestResult.issues) : 'app.json is missing', { issues })
  }
  const manifest = manifestResult.manifest
  const lineageId = record.lineage?.id
  if (!lineageId) return refuse('noLineage', 400, 'This widget has no lineage id yet — save it once and try again')

  // ---- 2. Plan + the row as the lock. ---------------------------------------
  const tier = await readAccountTier(i.supabase, i.userId)
  const existing = (await loadDeploymentFor(i.supabase, lineageId, i.userId))
    ?? (await adoptMovedDeployment(i.supabase, i.userId, i.widgetId, lineageId, manifest.slug, nowIso))
  if (existing && existing.status === 'deploying' && existing.lease_until && Date.parse(existing.lease_until) > now) {
    return refuse('deployInProgress', 409, 'This app is already being deployed — try again in a moment', { deployment: existing })
  }

  const deployments = appTable<DeploymentRow>(i.supabase, 'widget_app_deployments')
  // What is live is already this tree (a build re-run, a commit that only touched the
  // frontend's copy of nothing): point the row at the new version and stop.
  const treeHash = hashWidgetFiles(files)
  if (i.holdRisky && existing?.status === 'active' && existing.tree_hash === treeHash) {
    const { data: same } = await deployments.update({ version_id: version.id, updated_at: nowIso }).eq('id', existing.id).select('*')
    forgetDeployment(existing.id)
    return { ok: true, deployment: (same as DeploymentRow[] | null)?.[0] ?? existing }
  }
  const { data: mine, error: mineError } = await deployments
    .select('id, deployer_id, slug, manifest, status, lineage_id, widget_id, pause_reason, updated_at')
    .eq('deployer_id', i.userId)
    .neq('status', 'removed')
  if (mineError) throw new Error(`deployments read failed: ${mineError.message}`)
  // An update of the author's own row for this lineage never counts against itself.
  let others = ((mine ?? []) as Neighbour[]).filter((r) => r.id !== existing?.id)
  const isAi = (r: Neighbour) => !!r.manifest?.permissions?.ai
  const wantsAi = !!manifest.permissions?.ai
  const seated = () => others.filter(holdsQuotaSeat)
  const overQuota = () => seated().length >= DEPLOYMENT_QUOTAS[tier]
  const overAiQuota = () => wantsAi && seated().filter(isAi).length >= AI_DEPLOYMENT_QUOTAS[tier]

  const suffixed = Array.from({ length: AUTO_SLUG_ATTEMPTS }, (_, n) => suffixedSlug(manifest.slug, n + 1))
  // A row an automatic deploy put under `<slug>-2` keeps that address. Without this, the
  // owner's Redeploy asked for the bare slug and was refused as taken, and a later automatic
  // deploy moved a live URL back to the bare slug the moment it came free.
  const kept = existing?.slug && existing.slug !== manifest.slug && suffixed.includes(existing.slug) ? [existing.slug] : []

  // Making room. A row whose widget is on none of the deployer's screens any more (removed,
  // or its lineage moved on) and that holds no data is taken down when it stands in this
  // deploy's way: the address asked for, or the last seat of the plan. It is the Backend
  // tab's undeploy, so the reaper retries a failed script DELETE. See orphans.ts.
  const retire = async (r: Neighbour): Promise<void> => {
    try {
      const done = await undeployWidgetApp({ event: i.event, supabase: i.supabase, env: i.env, userId: i.userId, lineageId: r.lineage_id, engine: i.engine, now })
      if (!done.ok) return
      others = others.filter((o) => o.id !== r.id)
      console.info('[widget-apps] retired an unreachable backend to make room', r.id, r.slug)
    } catch (err) {
      console.warn('[widget-apps] could not retire an unreachable backend', r.id, err instanceof Error ? err.message : err)
    }
  }
  const holder = kept.length ? undefined : others.find((r) => r.slug === manifest.slug)
  if (holder && (await isRetirableForDeploy(i.supabase, holder))) await retire(holder)
  if (overQuota() || overAiQuota()) {
    // Over the AI cap, only an AI app's seat helps (and it frees a plain seat too).
    const pool = overAiQuota() ? seated().filter(isAi) : seated()
    for (const r of pool.slice(0, RETIRE_CHECKS)) {
      if (!overQuota() && !overAiQuota()) break
      if (await isRetirableForDeploy(i.supabase, r)) await retire(r)
    }
  }

  if (overQuota()) {
    return refuse('quota', 403, `Your plan allows ${DEPLOYMENT_QUOTAS[tier]} deployed apps — undeploy one or upgrade`)
  }
  if (overAiQuota()) {
    return refuse('aiQuota', 403, `Your plan allows ${AI_DEPLOYMENT_QUOTAS[tier]} apps with AI — remove permissions.ai or upgrade`)
  }

  // A slug is one URL per deployer: `others` is exactly the set the partial unique index
  // covers, so a clash is answered here and the index only ever catches a racing deploy.
  const slugTaken = async () => {
    const owner = others.find((r) => r.slug === manifest.slug)
    const named = owner?.manifest?.name ? ` ("${owner.manifest.name}")` : ''
    const message = `The address "${manifest.slug}" is already used by another app you deployed${named}. Change "slug" in app.json, or undeploy that app (Settings → Performance → Backends lists every one).`
    // A row the sweep is re-driving has to end somewhere: no write here means its attempts
    // never climb, so it would be retried on every sweep with nobody told why.
    const stuck = existing?.status === 'deploying' ? await markFailed(i.supabase, existing.id, message, nowIso, i.event) : undefined
    return refuse('slugTaken', 409, message, stuck ? { deployment: stuck } : {})
  }
  const taken = new Set(others.map((r) => r.slug))
  const slugs = [...new Set([...kept, ...(i.autoSlug ? suffixed : [manifest.slug])])].filter((slug) => !taken.has(slug))

  // The id is minted here so `script_name` (a generated column, `w-<id>`) is known
  // before the upload without a round trip.
  const id = existing?.id ?? crypto.randomUUID()
  let row: DeploymentRow | undefined
  for (const slug of slugs) {
    const patch: Partial<DeploymentRow> = {
      widget_id: i.widgetId,
      slug,
      // The stored slug and the one the backend reads as ctx.app.slug stay one value.
      manifest: storedManifest({ ...(i.holdRisky ? applyRouteHolds(manifest, existing?.manifest as HeldManifest | undefined) : manifest), slug }),
      version_id: version.id,
      tree_hash: treeHash,
      status: 'deploying',
      status_error: null,
      plan_key: tier,
      limits: widgetAppLimits(tier),
      lease_until: new Date(now + DEPLOY_LEASE_MS).toISOString(),
      attempts: (existing?.attempts ?? 0) + 1,
      updated_at: nowIso
    }
    // An update is conditioned on the status we read, so two deploys racing past the
    // lease check above cannot both win: the second UPDATE matches zero rows.
    const { data, error } = existing
      ? await deployments.update(patch).eq('id', existing.id).eq('status', existing.status).select('*')
      : await deployments
          .insert({
            id,
            lineage_id: lineageId,
            deployer_id: i.userId,
            enabled: true,
            pause_reason: null,
            consecutive_failures: 0,
            created_at: nowIso,
            ...patch
          })
          .select('*')
    if (isSlugConflict(error)) continue
    // Any other 23505 is the (lineage_id, deployer_id) key: another deploy inserted
    // between our read and this write. Same answer as a live lease.
    if (!existing && (error as { code?: string } | null)?.code === '23505') {
      return refuse('deployInProgress', 409, 'This app is already being deployed — try again in a moment')
    }
    if (error) throw new Error(`deployment ${existing ? 'update' : 'insert'} failed: ${error.message}`)
    row = (data as DeploymentRow[] | null)?.[0]
    if (!row) return refuse('deployInProgress', 409, 'This app is already being deployed — try again in a moment')
    break
  }
  if (!row) return slugTaken()
  forgetDeployment(row.id)

  // ---- 3. Upload. -------------------------------------------------------------
  // Acquired inside a guard: an engine that is off or not configured on this
  // deployment throws, and the claimed row must say why instead of sitting in
  // `deploying` until its lease runs out.
  let engine: WidgetAppEngine
  try {
    engine = i.engine ?? widgetAppEngine(i.env ?? null)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return refuse('deployFailed', 503, message, { deployment: await markFailed(i.supabase, row.id, message, nowIso, i.event) })
  }
  let secrets: Record<string, string>
  try {
    secrets = await loadDeploymentSecrets(i.supabase, row.id, manifest, i.event)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return refuse('deployFailed', 422, message, { deployment: await markFailed(i.supabase, row.id, message, nowIso, i.event) })
  }
  const uploaded = await engine.deploy({
    deployment: engineDeployment(row),
    modules: backendModulesOf(files),
    secrets,
    tags: deployTags(row, tier)
  })
  if (!uploaded.ok) {
    return refuse('deployFailed', 422, uploaded.error, { deployment: await markFailed(i.supabase, row.id, uploaded.error, nowIso, i.event) })
  }

  // ---- 4. Describe + lint: every declared handler must exist. ---------------
  // Guarded for the same reason as the engine above: invokeDeployment throws when the
  // server has no signing key, and the row would sit in `deploying` until its lease ran out.
  let envelope: InvocationEnvelope
  try {
    ;({ envelope } = await invokeDeployment({
      supabase: i.supabase,
      env: i.env ?? null,
      deployment: row,
      kind: 'describe',
      name: 'describe',
      trigger: 'test',
      caller: { id: i.userId, role: 'owner' },
      engine
    }))
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return refuse('deployFailed', 503, message, { deployment: await markFailed(i.supabase, row.id, message, nowIso, i.event) })
  }
  if (!envelope.ok) {
    const message = `the backend failed to load: ${envelope.error?.message ?? 'unknown error'}`
    return refuse('deployFailed', 422, message, { deployment: await markFailed(i.supabase, row.id, message, nowIso, i.event) })
  }
  const exportsSeen = (envelope.result ?? {}) as Partial<BackendExports>
  const lint = lintManifestAgainstExports(manifest, {
    api: exportsSeen.api ?? [],
    jobs: exportsSeen.jobs ?? [],
    events: exportsSeen.events ?? [],
    tools: exportsSeen.tools ?? []
  })
  if (lint.length) {
    const message = lint.join('\n')
    return refuse('deployFailed', 422, message, { issues: lint, deployment: await markFailed(i.supabase, row.id, message, nowIso, i.event) })
  }

  // ---- 5. Jobs, membership, activation. ---------------------------------------
  await syncDeploymentJobs(i.supabase, row, tier, now, rand, { holdRisky: i.holdRisky })
  const { error: memberError } = await appTable<MemberRow>(i.supabase, 'widget_app_members').upsert(
    { deployment_id: row.id, user_id: i.userId, role: 'owner', status: 'active', updated_at: nowIso },
    { onConflict: 'deployment_id,user_id' }
  )
  if (memberError) throw new Error(`owner membership failed: ${memberError.message}`)

  const { data: activated, error: activateError } = await deployments
    .update({
      status: 'active',
      status_error: null,
      pause_reason: null,
      enabled: true,
      consecutive_failures: 0,
      attempts: 0,
      lease_until: null,
      deployed_at: nowIso,
      updated_at: nowIso
    })
    .eq('id', row.id)
    .select('*')
  if (activateError) throw new Error(`deployment activation failed: ${activateError.message}`)
  forgetDeployment(row.id)
  const deployment = (activated as DeploymentRow[] | null)?.[0] ?? { ...row, status: 'active' as const, deployed_at: nowIso, lease_until: null, attempts: 0 }
  logDeploymentLifecycle(deployment, 'deploy', 'ok', null, i.event, {
    jobs: Object.keys(deployment.manifest.jobs ?? {}).length,
    routes: Object.keys(deployment.manifest.api ?? {}).length,
    held: !!i.holdRisky
  })
  return { ok: true, deployment }
}

/**
 * Re-upload a deployment's script with its current modules and secrets. Bindings
 * are immutable after upload, so changing a secret means uploading again — the
 * modules come back from user_docs, the values from the secrets table.
 */
export async function redeployBindings(i: {
  event?: H3Event
  supabase: Db
  env?: Record<string, unknown> | null
  deployment: DeploymentRow
  engine?: WidgetAppEngine
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const engine = i.engine ?? widgetAppEngine(i.env ?? null)
  try {
    const [modules, secrets] = await Promise.all([
      loadDeploymentModules(i.supabase, i.deployment),
      loadDeploymentSecrets(i.supabase, i.deployment.id, i.deployment.manifest, i.event)
    ])
    const tier = (i.deployment.plan_key === 'supporter' || i.deployment.plan_key === 'sponsor' ? i.deployment.plan_key : 'free') as AppearanceTier
    const result = await engine.deploy({ deployment: engineDeployment(i.deployment), modules, secrets, tags: deployTags(i.deployment, tier) })
    if (result.ok) forgetDeployment(i.deployment.id)
    return result
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export type UndeployResult = { ok: true } | { ok: false; reason: 'notDeployed' }

/**
 * Take a deployment down. The row is kept as `removed` for a day (the reaper in
 * the sweep deletes it and retries the script DELETE if this one failed), so a
 * Cloudflare API hiccup here never leaves an orphan script nobody knows about.
 */
export async function undeployWidgetApp(i: {
  event?: H3Event
  supabase: Db
  env?: Record<string, unknown> | null
  userId: string
  lineageId: string
  engine?: WidgetAppEngine
  now?: number
}): Promise<UndeployResult> {
  const row = await loadDeploymentFor(i.supabase, i.lineageId, i.userId)
  if (!row || row.status === 'removed') return { ok: false, reason: 'notDeployed' }
  const nowIso = new Date(i.now ?? Date.now()).toISOString()
  const engine = i.engine ?? widgetAppEngine(i.env ?? null)
  try {
    await engine.remove(engineDeployment(row))
  } catch (err) {
    console.warn('[widget-apps] script removal failed, the reaper will retry', row.id, err instanceof Error ? err.message : err)
  }
  const { error } = await appTable<DeploymentRow>(i.supabase, 'widget_app_deployments')
    .update({ status: 'removed', pause_reason: null, lease_until: null, updated_at: nowIso })
    .eq('id', row.id)
  if (error) throw new Error(`undeploy failed: ${error.message}`)
  await appTable<JobRow>(i.supabase, 'widget_app_jobs').delete().eq('deployment_id', row.id)
  forgetDeployment(row.id)
  logDeploymentLifecycle(row, 'undeploy', 'ok', null, i.event)
  return { ok: true }
}
