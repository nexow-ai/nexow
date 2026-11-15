// The first-boot migration of an account's legacy automations — bots and agents — into
// app widgets (plan Part M3). Not opt-in: the Bots and Agents panels are gone in the
// same release, so whatever was running has to show up somewhere, and that somewhere
// is one "Automations" screen of converted widgets.
//
// EVERYTHING IS INJECTED. The runner touches six subsystems (the account's rows, the
// widget store, the canvas, the notice log, the toaster and the deploy route) and runs
// detached under the boot, where a mistake is a silent one. A deps object keeps the
// decision logic — what to convert, what counts as done, when the gate is written — a
// plain function a unit test can drive with fakes; the composable that assembles the
// real deps lives in app/composables/widgets/useAutomationsMigration.ts.
//
// IDEMPOTENT BY CONSTRUCTION. widgetId == the source row's id, so a second run finds
// the record and skips creation; placement skips widgets already on a screen; the
// server route is told about every unmarked row again and marks them itself. The gate
// (a `meta/apps-migrated` doc + a per-account localStorage hint, the migrateLegacy
// pattern) is written ONLY when every row came back `ok` (or `skipped:
// 'alreadyMigrated'` — marked by an earlier run or another device) — until then each boot
// retries, and a retry costs one round trip, never a duplicate widget.
//
// PRIVACY MODE converts whatever the device holds (the bots stash, the agents store)
// into LOCAL widget records through the same path — the store dispatches on mode —
// and writes a local-scope gate. Nothing is deployed: a backend needs the cloud.

import { rowToDoc } from '~/bots/source'
import type { BotVersion, BotVersionProvenance } from '~/bots/versions'
import type { TokenUsage } from '~/codegen/usage'
import { makeAgent, type Agent } from '~/agents/contract'
import type { AgentDeploySpec } from '~/agents/deployContract'
import type { WidgetChatMessage, WidgetMeta, WidgetRecord, WidgetVersion, WidgetVersionProvenance } from '~/widgets/db'
import { hashWidgetFiles } from '~/widgets/db/codeHash'
import { commitFields, normalizeFiles, type WidgetFile } from '~/widgets/files'
import { newLineage, type LineageActor, type WidgetLineage } from '~/widgets/lineage'
import type { PublicCommit } from '~/widgets/history'
import type { AssetOrigin } from '~/marketplace/assetTypes'
import type { NoticeInput } from '~/account/noticeEvent'
import type { AppNotice } from '~/utils/notify'
import { convertBotVersions, type BotMessageRow } from './versions'
import { CONVERTED_AGENT_PROMPT, fromAgent } from './fromAgent'

export const MIGRATE_ROUTE = '/api/widgets/apps/migrate'
/** localStorage hint key prefix: `nexow-apps-migrated:<uid>` in cloud mode, `:local` in privacy mode. */
export const APPS_MIGRATED_HINT_PREFIX = 'nexow-apps-migrated:'
export const LOCAL_MIGRATION_SCOPE = 'local'
/** Where a privacy-mode activation stashed the account's bot rows (privacyMode.ts
 *  BOTS_STASH_KEY). A persisted key, so it is pinned here rather than imported: the
 *  privacy module's bot half is being retired and this reader must outlive it. */
export const LEGACY_BOTS_STASH_KEY = 'nexow-bots-stash'
/** Where an agent's persistent memory lands in the converted tree, so privacy-mode
 *  conversions (which deploy nothing, hence seed no `memory` collection) keep it. */
export const LEGACY_AGENT_MEMORY_PATH = 'docs/legacy/agent-memory.md'
/** The i18n keys the runner reads (kept in one place so the parity test sees them). */
export const MIGRATION_I18N = {
  screenName: 'widget.app.migration.screenName',
  noticeTitle: 'widget.app.migration.noticeTitle',
  noticeBody: 'widget.app.migration.noticeBody',
  noticeBodyPending: 'widget.app.migration.noticeBodyPending',
  noticeBodyLocal: 'widget.app.migration.noticeBodyLocal',
  open: 'widget.app.migration.open'
} as const

// ── Source rows ─────────────────────────────────────────────────────────────────

/** A `bots` row as the migration reads it (the stash holds the same shape). */
export interface LegacyBotRow {
  id: string
  title: string
  schedule: string
  spec: unknown
  delivery: unknown
  db_sink?: unknown
  webhook_sink?: unknown
  enabled?: boolean
  created_at?: string
  migrated_to?: string | null
}

export interface LegacyBotVersionRow {
  id: string
  bot_id: string
  prompt: string
  code: string
  parent_id: string | null
  usage: unknown
  provenance: unknown
  created_at: string
}

/** A `bot_messages` row — the converter's shape plus the owning bot. */
export interface LegacyBotMessageRow extends BotMessageRow {
  bot_id: string
}

export interface LegacyAgentDeploymentRow {
  /** The agent id (agent_deployments is keyed by it). */
  id: string
  snapshot: unknown
  enabled: boolean
  pause_reason: string | null
  migrated_to?: string | null
}

export interface LegacyAgentMemory {
  text: string
  updatedAt: number
}

/** Where the rows come from. Cloud: Supabase + the doc cache; privacy: the device. */
export interface MigrationSource {
  /** Bots not yet marked `migrated_to`. */
  bots(): Promise<LegacyBotRow[]>
  botVersions(botIds: string[]): Promise<LegacyBotVersionRow[]>
  botMessages(botIds: string[]): Promise<LegacyBotMessageRow[]>
  agents(): Promise<Agent[]>
  /** Deployments not yet marked `migrated_to`. Always empty in privacy mode. */
  agentDeployments(): Promise<LegacyAgentDeploymentRow[]>
  agentMemory(agentId: string): Promise<LegacyAgentMemory | null>
}

// ── The server contract ─────────────────────────────────────────────────────────

export interface MigrateItem {
  kind: 'bot' | 'agent'
  id: string
  widgetId: string
  lineageId: string
}

export interface MigrateResult {
  id: string
  kind: 'bot' | 'agent'
  ok: boolean
  deployed: boolean
  reason?: string
  deploymentId?: string
  /** The row was already marked by an earlier run (or another device) — done, not failed. */
  skipped?: 'alreadyMigrated'
  warnings?: string[]
}

/** A row the server is finished with: marked now, or marked before. */
export function migrateResultDone(r: MigrateResult | undefined): boolean {
  return !!r && (r.ok || r.skipped === 'alreadyMigrated')
}

// ── Deps ────────────────────────────────────────────────────────────────────────

export interface MigrationWidgetDb {
  getWidgetRecord(widgetId: string): Promise<WidgetRecord | undefined>
  createWidgetRecord(
    widgetId: string,
    versions: WidgetVersion[],
    activeVersionId: string | null,
    meta?: WidgetMeta,
    lineage?: WidgetLineage,
    ancestry?: PublicCommit[],
    origin?: AssetOrigin
  ): Promise<void>
  setWidgetChat(widgetId: string, chat: WidgetChatMessage[]): Promise<void>
}

export interface MigrationDashboards {
  /** createScreenWithWidgets with `{ reuse: true }`: an existing screen of that name
   *  is reused, pre-created records are placed by id, already-placed ids skipped. */
  createScreenWithWidgets(
    name: string,
    widgets: { title: string; existingWidgetId: string }[],
    opts: { reuse: true }
  ): Promise<string | null>
  setActive(screenId: string): void
}

export interface MigrateAutomationsDeps {
  /** `isCloudMode()` at the time of the call. */
  cloud: boolean
  /** The signed-in account's id. The gate hint is keyed by it (cloud) or by 'local'. */
  uid: string | null
  /** Stamped as the lineage origin + the conversion version's author. */
  author?: LineageActor
  source: MigrationSource
  db: MigrationWidgetDb
  /** The `meta/apps-migrated` doc: read from the hydrated cache, written through the
   *  outbox. Both no-ops in privacy mode (the local gate is the hint alone). */
  cloudGate: { has(): boolean; write(at: number): void }
  storage: Pick<Storage, 'getItem' | 'setItem'> | null
  dashboards: MigrationDashboards
  notices: { record(input: NoticeInput): void }
  toast(notice: AppNotice): void
  /** `POST /api/widgets/apps/migrate`. Never called in privacy mode. */
  migrate(items: MigrateItem[]): Promise<{ results: MigrateResult[] }>
  /** Deliver these widgets' queued docs (head + versions) to the cloud. The records
   *  step (2) creates are still QUEUED writes when step (4) runs, and the route deploys
   *  from the widget doc in the cloud — without the drain a first boot's deploy answers
   *  "Widget not found" and the migration only completes on a later retry. Resolves
   *  false when some of them are still queued. */
  flush?(widgetIds: string[]): Promise<boolean>
  t(key: string, named?: Record<string, unknown>): string
  mintId(): string
  now(): number
  log?(message: string, err?: unknown): void
}

export interface MigrateAutomationsOutcome {
  /** The gate was already written — nothing was read. */
  skipped: boolean
  /** Rows seen this run (bots + agents), marked or not. */
  converted: number
  /** Records this run CREATED (a retry creates none). */
  created: number
  bots: number
  agents: number
  deployed: number
  failed: number
  screenId: string | null
  gateWritten: boolean
}

// ── Helpers ─────────────────────────────────────────────────────────────────────

export function migrationHintKey(scope: string): string {
  return `${APPS_MIGRATED_HINT_PREFIX}${scope}`
}

function readHint(storage: MigrateAutomationsDeps['storage'], key: string): boolean {
  try {
    return storage?.getItem(key) === '1'
  } catch {
    return false
  }
}

function writeHint(storage: MigrateAutomationsDeps['storage'], key: string): void {
  try {
    storage?.setItem(key, '1')
  } catch {
    /* blocked storage — the next boot reads the cloud marker instead */
  }
}

/** `bot_versions` row → BotVersion (the useBotVersions mapping, kept here because that
 *  composable leaves with the panel). */
export function botVersionFromRow(r: LegacyBotVersionRow): BotVersion {
  const p = (r.provenance && typeof r.provenance === 'object' ? r.provenance : {}) as Record<string, unknown>
  const origin = p.origin
  const provenance: BotVersionProvenance = {
    origin: origin === 'manual' || origin === 'amend' ? origin : 'ai',
    ...(typeof p.authorId === 'string' ? { authorId: p.authorId } : {}),
    ...(typeof p.authorUsername === 'string' ? { authorUsername: p.authorUsername } : {}),
    ...(typeof p.model === 'string' ? { model: p.model } : {}),
    ...(p.mode === 'platform' || p.mode === 'private' ? { mode: p.mode } : {}),
    ...(typeof p.codeHash === 'string' ? { codeHash: p.codeHash } : {})
  }
  const createdAt = new Date(r.created_at).getTime()
  return {
    id: r.id,
    prompt: r.prompt,
    code: r.code,
    createdAt: Number.isFinite(createdAt) ? createdAt : 0,
    ...(r.parent_id ? { parentId: r.parent_id } : {}),
    ...(r.usage && typeof r.usage === 'object' ? { usage: r.usage as TokenUsage } : {}),
    provenance
  }
}

function parseTime(iso: string | undefined, fallback: number): number {
  if (!iso) return fallback
  const t = new Date(iso).getTime()
  return Number.isFinite(t) ? t : fallback
}

/** The provenance stamp a converted widget carries (see AssetOrigin.source). */
export function migrationOrigin(kind: 'bot' | 'agent', legacyId: string, at: number, author?: LineageActor): AssetOrigin {
  const name = author?.authorUsername ?? ''
  return {
    kind: 'widget',
    authorId: author?.authorId ?? null,
    authorUsername: name,
    originAuthorUsername: name,
    installedAt: at,
    source: 'migration',
    legacyKind: kind,
    legacyId
  }
}

function migrationMeta(kind: 'bot' | 'agent', title: string): WidgetMeta {
  return {
    description: `Converted from the "${title}" ${kind}: its backend runs the same schedule, delivery and tools as a Nexow app.`,
    category: 'monitoring',
    tags: ['automation', kind, 'legacy']
  }
}

/** A deployment whose builder doc is gone still has everything the converter needs in
 *  its snapshot: a stand-in Agent carries the name so the legacy doc is honest. */
function agentFromSnapshot(id: string, spec: AgentDeploySpec, at: number): Agent {
  const agent = makeAgent(id, spec.name, 0, at)
  agent.spec.instructions = spec.instructions
  return agent
}

function isDeploySpec(v: unknown): v is AgentDeploySpec {
  const s = v as Partial<AgentDeploySpec> | null
  return !!s && typeof s === 'object' && typeof s.name === 'string' && typeof s.model === 'string' && !!s.tools && typeof s.cadence === 'string'
}

function versionKey(v: WidgetVersion): string {
  return `${v.createdAt}|${v.prompt}|${v.provenance?.codeHash ?? ''}`
}

/**
 * createWidgetRecord re-mints every version id (a copy's logs must never collide with
 * its source's), so the chat's `versionId` links — minted by the converter — have to be
 * re-pointed at the ids the store actually kept. By position when nothing was pruned;
 * by (createdAt, prompt, hash) otherwise. A message whose version did not survive
 * loses the link, not the message.
 */
export async function relinkChat(
  db: Pick<MigrationWidgetDb, 'getWidgetRecord'>,
  widgetId: string,
  converted: readonly WidgetVersion[],
  chat: readonly WidgetChatMessage[]
): Promise<WidgetChatMessage[]> {
  if (!chat.some((m) => m.versionId)) return [...chat]
  const stored = (await db.getWidgetRecord(widgetId))?.versions ?? []
  const map = new Map<string, string>()
  if (stored.length === converted.length) {
    converted.forEach((v, i) => map.set(v.id, stored[i]!.id))
  } else {
    const byKey = new Map(stored.map((v) => [versionKey(v), v.id]))
    for (const v of converted) {
      const id = byKey.get(versionKey(v))
      if (id) map.set(v.id, id)
    }
  }
  return chat.map((m) => {
    if (!m.versionId) return m
    const next = map.get(m.versionId)
    if (next) return { ...m, versionId: next }
    const { versionId: _dropped, builtVersion: _b, builtAt: _a, ...rest } = m
    return rest
  })
}

// ── The runner ──────────────────────────────────────────────────────────────────

interface Prepared {
  item: MigrateItem
  title: string
  created: boolean
}

/**
 * Convert the account's unmigrated bots and agents into app widgets, place them on the
 * Automations screen, deploy them (cloud) and write the gate once every row is marked.
 * Never throws: a failure is logged and the next boot retries.
 */
export async function migrateAutomationsIfNeeded(deps: MigrateAutomationsDeps): Promise<MigrateAutomationsOutcome> {
  const log = deps.log ?? ((m: string, e?: unknown) => console.warn(`[nexow] ${m}`, e ?? ''))
  const none: MigrateAutomationsOutcome = {
    skipped: false, converted: 0, created: 0, bots: 0, agents: 0, deployed: 0, failed: 0, screenId: null, gateWritten: false
  }
  try {
    return await run(deps, none)
  } catch (err) {
    log('automations migration failed — it will retry on the next start', err)
    return none
  }
}

async function run(deps: MigrateAutomationsDeps, none: MigrateAutomationsOutcome): Promise<MigrateAutomationsOutcome> {
  const scope = deps.cloud ? deps.uid : LOCAL_MIGRATION_SCOPE
  if (!scope) return { ...none, skipped: true }
  const hintKey = migrationHintKey(scope)
  if (readHint(deps.storage, hintKey)) return { ...none, skipped: true }
  if (deps.cloud && deps.cloudGate.has()) {
    writeHint(deps.storage, hintKey)
    return { ...none, skipped: true }
  }

  const at = deps.now()
  const writeGate = () => {
    if (deps.cloud) deps.cloudGate.write(at)
    writeHint(deps.storage, hintKey)
  }

  // (1) The rows.
  const [bots, agentDocs, deployments] = await Promise.all([
    deps.source.bots(),
    deps.source.agents(),
    deps.source.agentDeployments()
  ])
  const botRows = bots.filter((b) => b && typeof b.id === 'string' && b.id && !b.migrated_to)
  const deploymentById = new Map<string, LegacyAgentDeploymentRow>()
  for (const d of deployments) if (d && typeof d.id === 'string' && !d.migrated_to) deploymentById.set(d.id, d)
  const agentById = new Map<string, Agent>()
  for (const a of agentDocs) if (a && typeof a.id === 'string' && a.id) agentById.set(a.id, a)
  // Every agent doc, plus every unmarked deployment whose doc is gone.
  const agentIds = [...new Set([...agentById.keys(), ...deploymentById.keys()])]

  if (!botRows.length && !agentIds.length) {
    writeGate()
    return { ...none, gateWritten: true }
  }

  const botIds = botRows.map((b) => b.id)
  const [versionRows, messageRows] = botIds.length
    ? await Promise.all([deps.source.botVersions(botIds), deps.source.botMessages(botIds)])
    : [[], []]
  const versionsByBot = new Map<string, LegacyBotVersionRow[]>()
  for (const v of versionRows) (versionsByBot.get(v.bot_id) ?? versionsByBot.set(v.bot_id, []).get(v.bot_id)!).push(v)
  const messagesByBot = new Map<string, LegacyBotMessageRow[]>()
  for (const m of messageRows) {
    if (!m.bot_id) continue
    ;(messagesByBot.get(m.bot_id) ?? messagesByBot.set(m.bot_id, []).get(m.bot_id)!).push(m)
  }

  // (2) Convert + create. The widget id IS the source id.
  const prepared: Prepared[] = []
  for (const row of botRows) {
    try {
      prepared.push(await prepareBot(deps, row, versionsByBot.get(row.id) ?? [], messagesByBot.get(row.id) ?? [], at))
    } catch (err) {
      deps.log?.(`bot ${row.id} could not be converted`, err)
    }
  }
  for (const id of agentIds) {
    try {
      const p = await prepareAgent(deps, id, agentById.get(id) ?? null, deploymentById.get(id) ?? null, at)
      if (p) prepared.push(p)
    } catch (err) {
      deps.log?.(`agent ${id} could not be converted`, err)
    }
  }
  const created = prepared.filter((p) => p.created).length
  const botsSeen = prepared.filter((p) => p.item.kind === 'bot').length
  const agentsSeen = prepared.filter((p) => p.item.kind === 'agent').length

  // (3) One screen for all of them.
  let screenId: string | null = null
  if (prepared.length) {
    screenId = await deps.dashboards.createScreenWithWidgets(
      deps.t(MIGRATION_I18N.screenName),
      prepared.map((p) => ({ title: p.title, existingWidgetId: p.item.widgetId })),
      { reuse: true }
    )
  }

  // (4) Deploy + mark, server-side. Every unmarked row goes, created now or not.
  let deployed = 0
  let failed = 0
  let allOk = !deps.cloud
  if (deps.cloud && prepared.length) {
    if (deps.flush) {
      // A drain that fails is not fatal: rows whose doc did reach the cloud still
      // migrate, and the rest come back `ok: false` and retry next boot.
      const drained = await deps.flush(prepared.map((p) => p.item.widgetId)).catch((err: unknown) => {
        deps.log?.('outbox drain before the migrate call failed', err)
        return false
      })
      if (!drained) deps.log?.('some converted widgets have not reached the cloud yet — those rows will retry next boot')
    }
    try {
      const { results } = await deps.migrate(prepared.map((p) => p.item))
      const byId = new Map(results.map((r) => [`${r.kind}:${r.id}`, r]))
      for (const p of prepared) {
        const r = byId.get(`${p.item.kind}:${p.item.id}`)
        if (migrateResultDone(r)) {
          if (r!.deployed && r!.skipped !== 'alreadyMigrated') deployed++
          if (r!.warnings?.length) deps.log?.(`${p.item.kind} ${p.item.id} migrated with warnings`, r!.warnings)
        } else {
          failed++
          deps.log?.(`${p.item.kind} ${p.item.id} was not migrated server-side`, r?.reason ?? 'no result')
        }
      }
      allOk = failed === 0
    } catch (err) {
      failed = prepared.length
      allOk = false
      deps.log?.('automations migrate route failed', err)
    }
  }
  // Rows that failed to convert client-side are not in `prepared` — the gate must wait
  // for them too, or they would never be looked at again.
  const unconverted = botRows.length + agentIds.length - prepared.length
  if (unconverted > 0) allOk = false

  // (5) The gate — only when nothing is left to retry.
  if (allOk) writeGate()

  // (6) Tell the user, once per thing that actually happened.
  if (created > 0 || deployed > 0) {
    const title = deps.t(MIGRATION_I18N.noticeTitle, { bots: botsSeen, agents: agentsSeen })
    const description = deps.cloud
      ? [deps.t(MIGRATION_I18N.noticeBody), failed ? deps.t(MIGRATION_I18N.noticeBodyPending, { failed }) : ''].filter(Boolean).join(' ')
      : deps.t(MIGRATION_I18N.noticeBodyLocal)
    deps.notices.record({
      kind: 'system',
      source: 'app',
      level: 'info',
      title,
      description,
      meta: { bots: botsSeen, agents: agentsSeen, deployed, failed, ...(screenId ? { screenId } : {}) }
    })
    deps.toast({
      level: 'info',
      kind: 'system',
      source: 'app',
      title,
      description,
      // Recorded above with its meta; the sink must not log it a second time.
      record: false,
      duration: 0,
      force: true,
      ...(screenId
        ? { actions: [{ label: deps.t(MIGRATION_I18N.open), onClick: () => deps.dashboards.setActive(screenId!) }] }
        : {})
    })
  }

  return {
    skipped: false,
    converted: prepared.length,
    created,
    bots: botsSeen,
    agents: agentsSeen,
    deployed,
    failed,
    screenId,
    gateWritten: allOk
  }
}

/**
 * A converted automation's lineage is its legacy source's id (a uuid, like any minted one), the
 * same rule as its widget id. Minting one each time meant every re-creation of the record (a
 * boot whose cache missed it, a record the orphan sweep had filed into the library) started a
 * new lineage, and so lost the deployment keyed by the old one. The run retries on every boot
 * until each row deploys, so that happened again and again (one bot went through three).
 */
export function legacyLineageId(sourceId: string): string {
  return sourceId
}

async function prepareBot(
  deps: MigrateAutomationsDeps,
  row: LegacyBotRow,
  versionRows: LegacyBotVersionRow[],
  messageRows: LegacyBotMessageRow[],
  at: number
): Promise<Prepared> {
  const widgetId = row.id
  const existing = await deps.db.getWidgetRecord(widgetId)
  const current = rowToDoc({
    title: typeof row.title === 'string' ? row.title : 'Untitled bot',
    schedule: typeof row.schedule === 'string' ? row.schedule : '15m',
    delivery: row.delivery,
    spec: row.spec,
    db_sink: row.db_sink,
    webhook_sink: row.webhook_sink
  })
  const title = current.title.trim() || 'Untitled bot'
  if (existing) {
    return { item: { kind: 'bot', id: row.id, widgetId, lineageId: existing.lineage?.id ?? legacyLineageId(row.id) }, title, created: false }
  }
  const history = convertBotVersions({
    botId: row.id,
    versions: versionRows.map(botVersionFromRow),
    messages: messageRows,
    enabled: row.enabled === true,
    author: deps.author,
    mintId: deps.mintId,
    current
  })
  const lineage = newLineage(legacyLineageId(row.id), parseTime(row.created_at, history.versions[0]?.createdAt ?? at), deps.author)
  await deps.db.createWidgetRecord(
    widgetId,
    history.versions,
    history.activeVersionId,
    migrationMeta('bot', title),
    lineage,
    undefined,
    migrationOrigin('bot', row.id, at, deps.author)
  )
  if (history.chat.length) {
    await deps.db.setWidgetChat(widgetId, await relinkChat(deps.db, widgetId, history.versions, history.chat))
  }
  return { item: { kind: 'bot', id: row.id, widgetId, lineageId: lineage.id }, title, created: true }
}

async function prepareAgent(
  deps: MigrateAutomationsDeps,
  agentId: string,
  doc: Agent | null,
  deployment: LegacyAgentDeploymentRow | null,
  at: number
): Promise<Prepared | null> {
  const widgetId = agentId
  const snapshot = deployment && isDeploySpec(deployment.snapshot) ? deployment.snapshot : null
  const agent = doc ?? (snapshot ? agentFromSnapshot(agentId, snapshot, at) : null)
  // A deployment row with neither a doc nor a readable snapshot has nothing to convert.
  if (!agent) return null
  const existing = await deps.db.getWidgetRecord(widgetId)
  const title = agent.name.trim() || 'Agent'
  if (existing) {
    return { item: { kind: 'agent', id: agentId, widgetId, lineageId: existing.lineage?.id ?? legacyLineageId(agentId) }, title, created: false }
  }
  const converted = fromAgent({
    agentId,
    agent,
    deploy: snapshot,
    ...(deployment ? { deployment: { enabled: deployment.enabled, pauseReason: deployment.pause_reason ?? null } } : {})
  })
  let files: WidgetFile[] = converted.files
  const memory = await deps.source.agentMemory(agentId)
  if (memory?.text?.trim()) {
    files = normalizeFiles([
      ...files,
      { path: LEGACY_AGENT_MEMORY_PATH, code: `${memory.text.trim()}\n` }
    ])
  }
  const provenance: WidgetVersionProvenance = { origin: 'import', codeHash: hashWidgetFiles(files) }
  if (deps.author?.authorId) provenance.authorId = deps.author.authorId
  if (deps.author?.authorUsername) provenance.authorUsername = deps.author.authorUsername
  const version: WidgetVersion = {
    id: deps.mintId(),
    prompt: CONVERTED_AGENT_PROMPT,
    ...commitFields({ files }),
    createdAt: at,
    provenance
  }
  const lineage = newLineage(legacyLineageId(agentId), agent.createdAt || at, deps.author)
  await deps.db.createWidgetRecord(
    widgetId,
    [version],
    version.id,
    migrationMeta('agent', converted.title),
    lineage,
    undefined,
    migrationOrigin('agent', agentId, at, deps.author)
  )
  return { item: { kind: 'agent', id: agentId, widgetId, lineageId: lineage.id }, title: converted.title, created: true }
}

// ── Sources ─────────────────────────────────────────────────────────────────────

/** The slice of the PostgREST builder the cloud source uses; the real client is cast
 *  to it (its generics are not worth carrying into a leaf module). */
export interface MigrationQuery<T> extends PromiseLike<{ data: T[] | null; error: { message: string } | null }> {
  select(columns: string): MigrationQuery<T>
  eq(column: string, value: string): MigrationQuery<T>
  is(column: string, value: null): MigrationQuery<T>
  in(column: string, values: string[]): MigrationQuery<T>
  order(column: string, opts: { ascending: boolean }): MigrationQuery<T>
}

export interface MigrationClient {
  from<T = Record<string, unknown>>(table: string): MigrationQuery<T>
}

async function rows<T>(q: MigrationQuery<T>, what: string): Promise<T[]> {
  const { data, error } = await q
  if (error) throw new Error(`Could not read ${what}: ${error.message}`)
  return data ?? []
}

/** The cloud rows: the account's unmarked bots (+ history + chat) and agent
 *  deployments from Supabase, the agent docs + memory from the hydrated doc cache. */
export function cloudMigrationSource(
  client: MigrationClient,
  uid: string,
  agents: { listAgents(): Promise<Agent[]>; getAgentMemory(id: string): Promise<LegacyAgentMemory | null> }
): MigrationSource {
  return {
    bots: () => rows(client.from<LegacyBotRow>('bots').select('*').eq('user_id', uid).is('migrated_to', null), 'your bots'),
    botVersions: (ids) =>
      rows(client.from<LegacyBotVersionRow>('bot_versions').select('*').in('bot_id', ids).order('created_at', { ascending: true }), 'bot history'),
    botMessages: (ids) =>
      rows(client.from<LegacyBotMessageRow>('bot_messages').select('*').in('bot_id', ids).order('created_at', { ascending: true }), 'bot chats'),
    agents: () => agents.listAgents(),
    agentDeployments: () =>
      rows(
        client.from<LegacyAgentDeploymentRow>('agent_deployments').select('id, snapshot, enabled, pause_reason, migrated_to').eq('user_id', uid).is('migrated_to', null),
        'agent deployments'
      ),
    agentMemory: (id) => agents.getAgentMemory(id)
  }
}

/** The bots a privacy-mode activation stashed on this device (`nexow-bots-stash`:
 *  raw `bots` rows). Their history and chat were never stashed. */
export function readStashedBots(storage: Pick<Storage, 'getItem'> | null, key: string): LegacyBotRow[] {
  let raw: string | null = null
  try {
    raw = storage?.getItem(key) ?? null
  } catch {
    return []
  }
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((r): r is LegacyBotRow => !!r && typeof r === 'object' && typeof (r as LegacyBotRow).id === 'string')
  } catch {
    return []
  }
}

/** The device's rows in privacy mode: the bots stash + the local agents store. */
export function localMigrationSource(
  storage: Pick<Storage, 'getItem'> | null,
  stashKey: string,
  agents: { listAgents(): Promise<Agent[]>; getAgentMemory(id: string): Promise<LegacyAgentMemory | null> }
): MigrationSource {
  return {
    bots: async () => readStashedBots(storage, stashKey),
    botVersions: async () => [],
    botMessages: async () => [],
    agents: () => agents.listAgents(),
    agentDeployments: async () => [],
    agentMemory: (id) => agents.getAgentMemory(id)
  }
}
