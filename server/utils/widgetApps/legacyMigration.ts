// The server half of the bots/agents → widget apps migration (plan Part M3, step 4).
//
// By the time this runs the CLIENT has already converted the automation into a
// widget record (app.json + backend/index.js + frontend, versions re-rendered,
// chats carried) and written it to user_docs. What is left is everything the
// client cannot do because it needs the service role: deploy the backend under the
// deployer, carry the run history and health onto the deployment, move the cloud
// credentials the backend will read, seed the agent's memory, and mark the source
// row so the legacy sweeps stop ticking it.
//
// Idempotent by construction, because the client calls this on every boot until
// every row is marked: a source already carrying `migrated_to` is a no-op, a
// credential already in the vault is left alone, runs are only copied onto a
// deployment that has none, and the memory row is a plain upsert.
//
// Deploy failure is NOT a migration: the source keeps `migrated_to = null` (so the
// client offers it again next boot and the legacy sweep keeps the bot ticking in
// the meantime), the widget record stays where the client put it (the user can
// deploy from the Backend tab themselves), and the credentials copied into the
// vault stay — they are the same secret under a second name, not a leak. The one
// thing that must never happen is a bot that is paused as 'migrated' with nothing
// running in its place.
//
// Nitro auto-imports every export under server/utils by name; everything here is
// prefixed `legacy…` to stay unique across server/**.

import type { H3Event } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import { defaultConnectionLabel, type ConnectionEnv } from '~/connections/connectionTypes'
import { decryptSecret, keyFingerprint } from '../secretBox'
import { isMissingFingerprintColumn } from '../vaultRows'
import { deployWidgetApp, type DeployWidgetAppResult } from './deployService'
import {
  appTable,
  deploymentLimits,
  forgetDeployment,
  type DeploymentPauseReason,
  type DeploymentRow,
  type RunInsert
} from './deployments'
import { putAppRow } from './rows'

type Db = SupabaseClient<Database>

export type LegacyKind = 'bot' | 'agent'

export interface LegacyMigrateItem {
  kind: LegacyKind
  /** The bot id / agent id — also the widget id the client minted (widgetId = sourceId). */
  id: string
  widgetId: string
  lineageId: string
}

export interface LegacyMigrateResult {
  id: string
  kind: LegacyKind
  /** The source is now marked (or was already). False = retry next boot. */
  ok: boolean
  deployed: boolean
  deploymentId?: string
  /** Why `ok` is false, in the deploy service's words. */
  reason?: string
  skipped?: 'alreadyMigrated'
  /** Non-fatal: a referenced cloud connection that could not be moved. */
  warnings?: string[]
}

/** Most items one call may carry — a fleet bigger than this migrates over two boots. */
export const LEGACY_MIGRATE_MAX_ITEMS = 50
/** The legacy panels showed the last 50 runs; that is what the Logs tab inherits. */
export const LEGACY_RUNS_COPIED = 50
/** widget_app_runs.logs is bounded at the source (deployments.ts); mirror it here. */
const LOGS_MAX_LINES = 200
const ID_MAX = 200

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Validate the request body's `items`, or throw the 400 the route should answer. */
export function parseLegacyMigrateItems(raw: unknown): LegacyMigrateItem[] {
  if (!Array.isArray(raw)) throw createError({ statusCode: 400, statusMessage: 'items must be an array' })
  if (raw.length > LEGACY_MIGRATE_MAX_ITEMS) {
    throw createError({ statusCode: 400, statusMessage: `items may hold at most ${LEGACY_MIGRATE_MAX_ITEMS} entries` })
  }
  const out: LegacyMigrateItem[] = []
  const seen = new Set<string>()
  for (const [index, item] of raw.entries()) {
    if (!isPlainObject(item)) throw createError({ statusCode: 400, statusMessage: `items[${index}] must be an object` })
    const kind = item.kind
    if (kind !== 'bot' && kind !== 'agent') {
      throw createError({ statusCode: 400, statusMessage: `items[${index}].kind must be 'bot' or 'agent'` })
    }
    const str = (field: 'id' | 'widgetId' | 'lineageId'): string => {
      const v = item[field]
      const value = typeof v === 'string' ? v.trim() : ''
      if (!value || value.length > ID_MAX) throw createError({ statusCode: 400, statusMessage: `items[${index}].${field} is required` })
      return value
    }
    const parsed: LegacyMigrateItem = { kind, id: str('id'), widgetId: str('widgetId'), lineageId: str('lineageId') }
    // The same source twice in one call would race itself on the deployment lock.
    const key = `${parsed.kind}:${parsed.id}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(parsed)
  }
  return out
}

// ── cloud connections → the vault ─────────────────────────────────────────────

/** The vault name the Connections panel reads a connection's credentials under
 *  (app/sync/vault.ts `connectionSecretName`). */
const connectionSecretNameOf = (connectionId: string) => `connection:${connectionId}`

/** bot_connections stored 'practice'/'live'/null; the Connection model says 'demo'/'live'/null. */
function connectionEnvOf(environment: string | null): ConnectionEnv {
  if (environment === 'live') return 'live'
  if (environment === 'practice' || environment === 'demo') return 'demo'
  return null
}

/**
 * Move ONE bot_connections row into the user's vault + Connections panel.
 *
 * The ciphertext is copied verbatim: both tables are sealed with `encryptSecret`
 * under the same NUXT_SECRETS_KEY, so no plaintext is ever materialised here — the
 * only decrypt is a probe to decide what `key_fingerprint` to stamp (bot_connections
 * never carried one). The `connection` doc is what makes the credential VISIBLE:
 * it is the metadata half the Connections panel lists (credentials stripped, with
 * the `hasCredentials` flag the cloud driver uses to tell "keyless" from "vault
 * unreachable"). A doc the user already has — or already deleted — is respected.
 *
 * Returns a warning string when nothing could be moved, undefined when done.
 */
export async function legacyConnectionToVault(
  supabase: Db,
  userId: string,
  connectionId: string,
  event?: H3Event
): Promise<string | undefined> {
  const { data: conn } = await supabase
    .from('bot_connections')
    .select('id, provider_id, label, environment, account_id, secret_ciphertext, secret_iv, created_at')
    .eq('id', connectionId)
    .eq('user_id', userId)
    .maybeSingle()
  if (!conn) return `cloud connection ${connectionId} not found — reconnect it in Connections`

  const { data: existingDoc } = await supabase
    .from('user_docs')
    .select('deleted')
    .eq('user_id', userId)
    .eq('collection', 'connection')
    .eq('doc_id', connectionId)
    .maybeSingle()
  // A tombstone means the user removed this connection after an earlier migration
  // pass: re-creating it would resurrect something they deleted on purpose.
  if (existingDoc?.deleted) return undefined

  const name = connectionSecretNameOf(connectionId)
  const { data: existingSecret } = await supabase
    .from('user_secrets')
    .select('name')
    .eq('user_id', userId)
    .eq('name', name)
    .maybeSingle()
  if (!existingSecret) {
    // Stamp which key sealed the row ONLY when this server can prove it is the
    // current one; a row sealed elsewhere keeps an unknown (null) fingerprint
    // rather than a wrong one that would misdirect the vault's diagnosis.
    let key_fingerprint: string | null = null
    try {
      await decryptSecret(conn.secret_ciphertext, conn.secret_iv, event)
      key_fingerprint = (await keyFingerprint(event)) || null
    } catch {
      key_fingerprint = null
    }
    const base = {
      user_id: userId,
      name,
      ciphertext: conn.secret_ciphertext,
      iv: conn.secret_iv,
      key_version: 1,
      updated_at: new Date().toISOString()
    }
    const upsert = (row: Record<string, unknown>) =>
      supabase.from('user_secrets').upsert(row as never, { onConflict: 'user_id,name' })
    let { error } = await upsert({ ...base, key_fingerprint })
    // Same deploy-order tolerance as /api/vault/set: the fingerprint column is a
    // hand-applied migration and the secret is the part that matters.
    if (isMissingFingerprintColumn(error)) ({ error } = await upsert(base))
    if (error) return `cloud connection ${connectionId}: vault write failed (${error.message})`
  }

  if (!existingDoc) {
    const environment = connectionEnvOf(conn.environment)
    const doc = {
      id: connectionId,
      venueId: conn.provider_id,
      label: conn.label || defaultConnectionLabel(conn.provider_id, environment),
      environment,
      // A database connection (no practice/live split) only ever reads/writes data;
      // a broker credential is what the legacy account processors traded through.
      scope: environment === null ? 'data' : 'both',
      accounts: conn.account_id ? [{ id: conn.account_id }] : [],
      ...(conn.account_id ? { defaultAccountId: conn.account_id } : {}),
      status: 'active',
      connectedAt: Date.parse(conn.created_at) || Date.now(),
      // Pre-migration docs never carry this flag, but the cloud driver reads it.
      cloud: true,
      hasCredentials: true
    }
    const { error } = await supabase.from('user_docs').upsert(
      {
        user_id: userId,
        collection: 'connection',
        doc_id: connectionId,
        data: doc as unknown as Json,
        deleted: false,
        origin: 'server:migration'
      },
      { onConflict: 'user_id,collection,doc_id' }
    )
    if (error) return `cloud connection ${connectionId}: connection doc write failed (${error.message})`
  }
  return undefined
}

/** The bot_connections ids a bot's config references: the account source (Tier-2
 *  account processors) and the db delivery sink. Candles/wallet sources are keyless. */
export function legacyBotConnectionIds(row: { spec: Json; db_sink: Json | null }): string[] {
  const ids = new Set<string>()
  const spec = isPlainObject(row.spec) ? row.spec : {}
  const source = isPlainObject(spec.source) ? spec.source : {}
  if (typeof source.connectionId === 'string' && source.connectionId) ids.add(source.connectionId)
  for (const sink of [row.db_sink, spec.dbSink]) {
    if (isPlainObject(sink) && typeof sink.connectionId === 'string' && sink.connectionId) ids.add(sink.connectionId)
  }
  return [...ids]
}

/** The bot_connections ids an agent snapshot's tools reference (query_database /
 *  unattended trading go through the same owner connections). */
export function legacyAgentConnectionIds(snapshot: Json): string[] {
  const ids = new Set<string>()
  const spec = isPlainObject(snapshot) ? snapshot : {}
  const tools = isPlainObject(spec.tools) ? spec.tools : {}
  for (const key of ['dbConnectionId', 'brokerConnectionId']) {
    const v = tools[key]
    if (typeof v === 'string' && v) ids.add(v)
  }
  return [...ids]
}

// ── runs + health ─────────────────────────────────────────────────────────────

type LogLine = RunInsert['logs'][number]

/** bot_runs.logs is already `[{level, message, time}]` (botRuntime.RunLog); be
 *  defensive anyway — it is jsonb the panels trusted, not a typed column. */
function legacyLogLines(raw: Json, fallbackTime: number): LogLine[] {
  if (!Array.isArray(raw)) return []
  const out: LogLine[] = []
  for (const item of raw) {
    if (out.length >= LOGS_MAX_LINES) break
    if (!isPlainObject(item)) continue
    const time = Number(item.time)
    out.push({
      level: typeof item.level === 'string' ? item.level : 'log',
      message: typeof item.message === 'string' ? item.message : String(item.message ?? ''),
      time: Number.isFinite(time) ? time : fallbackTime
    })
  }
  return out
}

/** widget_app_runs only knows ok/error/timeout. A bot's 'skipped' run (nothing to
 *  do this slot) is not a failure. */
const runStatusOfLegacy = (status: string): RunInsert['status'] => (status === 'error' ? 'error' : 'ok')

interface LegacyRunSource {
  started_at: string
  finished_at: string | null
  status: string
  duration_ms: number | null
  logs?: Json
  error: string | null
  summary?: string | null
  events?: Json
  usage?: Json | null
  model?: string | null
}

function legacyRunToInsert(deployment: DeploymentRow, name: string, run: LegacyRunSource): RunInsert & Record<string, unknown> {
  const started = Date.parse(run.started_at)
  const finishedAt = run.finished_at ?? run.started_at
  const duration = run.duration_ms ?? Math.max(0, Date.parse(finishedAt) - started)
  return {
    deployment_id: deployment.id,
    deployer_id: deployment.deployer_id,
    trigger: 'job',
    name,
    status: runStatusOfLegacy(run.status),
    started_at: run.started_at,
    finished_at: finishedAt,
    duration_ms: Number.isFinite(duration) ? duration : 0,
    wa_calls: 0,
    logs: legacyLogLines(run.logs ?? [], Number.isFinite(started) ? started : Date.now()),
    error: run.error ?? null,
    caller_id: null,
    // The AI columns (agent runs); null on a bot, exactly as a job run writes them.
    summary: run.summary ?? null,
    events: run.events ?? null,
    usage: run.usage ?? null,
    model: run.model ?? null
  }
}

/** Copy the last LEGACY_RUNS_COPIED runs onto a deployment that has none yet. */
async function legacyCopyRuns(supabase: Db, deployment: DeploymentRow, name: string, runs: LegacyRunSource[]): Promise<void> {
  if (!runs.length) return
  const { data: existing } = await appTable<RunInsert>(supabase, 'widget_app_runs')
    .select('deployment_id')
    .eq('deployment_id', deployment.id)
    .limit(1)
  // A second pass (deploy succeeded, the mark failed) must not double the history.
  if ((existing as unknown[] | null)?.length) return
  const rows = runs.slice(0, LEGACY_RUNS_COPIED).map((r) => legacyRunToInsert(deployment, name, r))
  const { error } = await appTable<RunInsert>(supabase, 'widget_app_runs').insert(rows)
  if (error) throw new Error(`runs copy failed: ${error.message}`)
}

const DEPLOYMENT_PAUSE_REASONS: ReadonlySet<string> = new Set<DeploymentPauseReason>(['user', 'failing', 'credits', 'plan', 'privacy'])

interface LegacyHealth {
  consecutive_failures: number
  last_run_at: string | null
  last_ok_at: string | null
  last_status: string | null
  last_error: string | null
  enabled: boolean
  pause_reason: string | null
}

/** Health columns → the deployment row; a source the user (or its own failure
 *  streak) had paused comes over paused, with the same reason, instead of silently
 *  starting to run again under a new name. */
async function legacyCarryHealth(supabase: Db, deployment: DeploymentRow, health: LegacyHealth, nowIso: string): Promise<void> {
  const patch: Partial<DeploymentRow> = {
    consecutive_failures: health.consecutive_failures,
    last_run_at: health.last_run_at,
    last_ok_at: health.last_ok_at,
    last_status: health.last_status,
    last_error: health.last_error,
    updated_at: nowIso
  }
  if (!health.enabled) {
    patch.status = 'paused'
    patch.pause_reason = (health.pause_reason && DEPLOYMENT_PAUSE_REASONS.has(health.pause_reason) ? health.pause_reason : 'user') as DeploymentPauseReason
  }
  const { error } = await appTable<DeploymentRow>(supabase, 'widget_app_deployments').update(patch).eq('id', deployment.id)
  if (error) throw new Error(`health copy failed: ${error.message}`)
}

// ── the per-item runner ───────────────────────────────────────────────────────

export interface LegacyMigrateInput {
  supabase: Db
  env?: Record<string, unknown> | null
  event?: H3Event
  userId: string
  item: LegacyMigrateItem
  /** Injectable for tests; defaults to the real deploy service. */
  deploy?: (i: Parameters<typeof deployWidgetApp>[0]) => Promise<DeployWidgetAppResult>
  now?: number
}

function deployFailure(item: LegacyMigrateItem, result: Extract<DeployWidgetAppResult, { ok: false }>, warnings: string[]): LegacyMigrateResult {
  return {
    id: item.id,
    kind: item.kind,
    ok: false,
    deployed: false,
    reason: `${result.reason}: ${result.message}`,
    ...(result.deployment ? { deploymentId: result.deployment.id } : {}),
    ...(warnings.length ? { warnings } : {})
  }
}

/**
 * Migrate one bot or agent. Never throws for anything about the SOURCE (not
 * yours, already done, backend refused) — those are results; it throws on a
 * database error, which the route turns into a 500 for that call.
 */
export async function legacyMigrateAutomation(i: LegacyMigrateInput): Promise<LegacyMigrateResult> {
  const { supabase, userId, item } = i
  const deploy = i.deploy ?? deployWidgetApp
  const nowIso = new Date(i.now ?? Date.now()).toISOString()
  const warnings: string[] = []
  const done = (patch: Partial<LegacyMigrateResult>): LegacyMigrateResult => ({
    id: item.id,
    kind: item.kind,
    ok: true,
    deployed: false,
    ...patch,
    ...(warnings.length ? { warnings } : {})
  })

  if (item.kind === 'bot') {
    const { data: bot, error } = await supabase.from('bots').select('*').eq('id', item.id).eq('user_id', userId).maybeSingle()
    if (error) throw new Error(`bot read failed: ${error.message}`)
    // Another account's bot is simply not found: the id is a guessable handle.
    if (!bot) return { id: item.id, kind: 'bot', ok: false, deployed: false, reason: 'notFound' }
    if (bot.migrated_to) return done({ skipped: 'alreadyMigrated' })

    for (const connectionId of legacyBotConnectionIds(bot)) {
      const warning = await legacyConnectionToVault(supabase, userId, connectionId, i.event)
      if (warning) warnings.push(warning)
    }

    const deployed = await deploy({ event: i.event, supabase, env: i.env ?? null, userId, widgetId: item.widgetId, now: i.now })
    if (!deployed.ok) return deployFailure(item, deployed, warnings)
    const deployment = deployed.deployment

    const { data: runs } = await supabase
      .from('bot_runs')
      .select('started_at, finished_at, status, duration_ms, logs, error')
      .eq('bot_id', bot.id)
      .eq('user_id', userId)
      .order('started_at', { ascending: false })
      .limit(LEGACY_RUNS_COPIED)
    await legacyCopyRuns(supabase, deployment, 'tick', (runs ?? []) as LegacyRunSource[])
    await legacyCarryHealth(supabase, deployment, bot, nowIso)

    const { error: markError } = await supabase
      .from('bots')
      .update({ migrated_to: item.widgetId, enabled: false, pause_reason: 'migrated', lease_until: null, paused_at: nowIso })
      .eq('id', bot.id)
      .eq('user_id', userId)
    if (markError) throw new Error(`bot mark failed: ${markError.message}`)
    forgetDeployment(deployment.id)
    return done({ deployed: true, deploymentId: deployment.id })
  }

  // ---- agent ------------------------------------------------------------------
  const { data: row, error } = await supabase
    .from('agent_deployments')
    .select('*')
    .eq('id', item.id)
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw new Error(`agent deployment read failed: ${error.message}`)
  if (row?.migrated_to) return done({ skipped: 'alreadyMigrated' })
  if (!row) {
    // Never deployed: the agent only exists as the caller's `agent` doc. That doc
    // is the ownership check — a stranger's agent id reads as nothing at all.
    const { data: agentDoc } = await supabase
      .from('user_docs')
      .select('deleted')
      .eq('user_id', userId)
      .eq('collection', 'agent')
      .eq('doc_id', item.id)
      .maybeSingle()
    if (!agentDoc || agentDoc.deleted) return { id: item.id, kind: 'agent', ok: false, deployed: false, reason: 'notFound' }
    // An agent that was never deployed never ran on its own. Deploying it here would
    // start a scheduled job that spends the user's credits on something they never
    // switched on, so the converted widget is left undeployed — the owner deploys it
    // from the Backend tab like any new app. Nothing to mark: there is no source row.
    return done({ deployed: false })
  }

  if (row) {
    for (const connectionId of legacyAgentConnectionIds(row.snapshot)) {
      const warning = await legacyConnectionToVault(supabase, userId, connectionId, i.event)
      if (warning) warnings.push(warning)
    }
  }

  const deployed = await deploy({ event: i.event, supabase, env: i.env ?? null, userId, widgetId: item.widgetId, now: i.now })
  if (!deployed.ok) return deployFailure(item, deployed, warnings)
  const deployment = deployed.deployment

  const { data: runs } = await supabase
    .from('agent_runs')
    .select('started_at, finished_at, status, duration_ms, error, summary, events, usage, model')
    .eq('agent_id', item.id)
    .eq('user_id', userId)
    .order('started_at', { ascending: false })
    .limit(LEGACY_RUNS_COPIED)
  await legacyCopyRuns(supabase, deployment, 'run', (runs ?? []) as LegacyRunSource[])

  if (row) {
    await legacyCarryHealth(
      supabase,
      deployment,
      {
        // agent_deployments never tracked a streak or a last-ok stamp.
        consecutive_failures: 0,
        last_run_at: row.last_run_at,
        last_ok_at: row.last_status === 'ok' ? row.last_run_at : null,
        last_status: row.last_status,
        last_error: row.last_error,
        enabled: row.enabled,
        pause_reason: row.pause_reason
      },
      nowIso
    )
  }

  // The memory doc → collection `memory`, id `main` (what the converted backend's
  // ctx.ai.agent({ memory }) reads). Nothing to seed when the agent never wrote one.
  const { data: memoryDoc } = await supabase
    .from('user_docs')
    .select('data, deleted')
    .eq('user_id', userId)
    .eq('collection', 'agent-memory')
    .eq('doc_id', item.id)
    .maybeSingle()
  const memoryText = memoryDoc && !memoryDoc.deleted ? (memoryDoc.data as { text?: unknown } | null)?.text : undefined
  if (typeof memoryText === 'string' && memoryText) {
    const updatedAtRaw = (memoryDoc!.data as { updatedAt?: unknown }).updatedAt
    await putAppRow(supabase, {
      deploymentId: deployment.id,
      collection: 'memory',
      id: 'main',
      data: { text: memoryText, updatedAt: typeof updatedAtRaw === 'number' ? updatedAtRaw : Date.now() },
      createdBy: userId,
      rowCap: deploymentLimits(deployment).rows
    })
  }

  if (row) {
    const { error: markError } = await supabase
      .from('agent_deployments')
      .update({ migrated_to: item.widgetId, enabled: false, pause_reason: 'migrated', lease_until: null, manual_requested: false })
      .eq('id', row.id)
      .eq('user_id', userId)
    if (markError) throw new Error(`agent mark failed: ${markError.message}`)
  }
  forgetDeployment(deployment.id)
  return done({ deployed: true, deploymentId: deployment.id })
}
