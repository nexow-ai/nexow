// @vitest-environment node
//
// The first-boot automations migration, driven through fakes: the gate (zero rows →
// written, partial failure → withheld, re-run → nothing re-created and only the
// unmarked rows re-sent), widgetId == source id, the chat re-pointed at the ids the
// store kept, one Automations screen for everything, the privacy path local-only.

import { describe, it, expect, vi } from 'vitest'
import {
  APPS_MIGRATED_HINT_PREFIX,
  LEGACY_AGENT_MEMORY_PATH,
  LOCAL_MIGRATION_SCOPE,
  MIGRATION_I18N,
  botVersionFromRow,
  cloudMigrationSource,
  migrateAutomationsIfNeeded,
  migrationHintKey,
  readStashedBots,
  relinkChat,
  type LegacyAgentDeploymentRow,
  type LegacyBotMessageRow,
  type LegacyBotRow,
  type LegacyBotVersionRow,
  type MigrateAutomationsDeps,
  type MigrateItem,
  type MigrateResult,
  type MigrationQuery,
  type MigrationSource
} from '~/widgets/apps/convert/migrateAutomations'
import { CONVERTED_PROMPT } from '~/widgets/apps/convert/versions'
import { CONVERTED_AGENT_PROMPT } from '~/widgets/apps/convert/fromAgent'
import { serializeBotDoc } from '~/bots/source'
import { makeAgent, type Agent } from '~/agents/contract'
import { buildDeploySpec } from '~/agents/deployContract'
import type { WidgetChatMessage, WidgetRecord, WidgetVersion } from '~/widgets/db'
import { MANIFEST_PATH, versionFiles } from '~/widgets/files'
import { parseManifest } from '~/widgets/apps/manifest'
import { docFor } from './harness'

/** The validated manifest a tree's app.json holds (throws on an invalid one). */
function manifestFrom(text: string) {
  const parsed = parseManifest(text)
  if (!parsed.ok) throw new Error(`invalid app.json: ${JSON.stringify(parsed.issues)}`)
  return parsed.manifest
}

const BOT_A = '6f1d2c3b-4a5e-4f60-9b71-82c93d4e5f60'
const BOT_B = '7a2e3d4c-5b6f-4071-8c82-93da4e5f6071'
const AGENT_A = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const UID = 'user-1'

// ── Fakes ─────────────────────────────────────────────────────────────────────

/** An in-memory widget store that re-mints version ids the way the real one does. */
function fakeDb() {
  const records = new Map<string, WidgetRecord>()
  let n = 0
  const createWidgetRecord = vi.fn(async (widgetId: string, versions: WidgetVersion[], active: string | null, meta?, lineage?, _ancestry?, origin?) => {
    const idMap = new Map(versions.map((v) => [v.id, `stored-${++n}`]))
    records.set(widgetId, {
      widgetId,
      versions: versions.map((v) => ({ ...v, id: idMap.get(v.id)!, parentId: v.parentId ? idMap.get(v.parentId) : undefined })),
      activeVersionId: active ? (idMap.get(active) ?? null) : null,
      ...(meta ? { meta } : {}),
      ...(lineage ? { lineage } : {}),
      ...(origin ? { origin } : {})
    })
  })
  const setWidgetChat = vi.fn(async (widgetId: string, chat: WidgetChatMessage[]) => {
    const rec = records.get(widgetId)
    if (rec) rec.chat = chat
  })
  const getWidgetRecord = vi.fn(async (widgetId: string) => records.get(widgetId))
  return { records, createWidgetRecord, setWidgetChat, getWidgetRecord }
}

function fakeStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed))
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v) }
  }
}

function fakeDashboards() {
  const screens: { id: string; name: string; widgetIds: string[] }[] = []
  const createScreenWithWidgets = vi.fn(async (name: string, widgets: { title: string; existingWidgetId: string }[], _opts: { reuse: true }) => {
    let screen = screens.find((s) => s.name === name)
    if (!screen) {
      screen = { id: `screen-${screens.length + 1}`, name, widgetIds: [] }
      screens.push(screen)
    }
    for (const w of widgets) if (!screen.widgetIds.includes(w.existingWidgetId)) screen.widgetIds.push(w.existingWidgetId)
    return screen.id
  })
  return { screens, createScreenWithWidgets, setActive: vi.fn() }
}

function botRow(id: string, over: Partial<LegacyBotRow> = {}): LegacyBotRow {
  const doc = docFor('threshold', { title: `Bot ${id.slice(0, 4)}` })
  return {
    id,
    title: doc.title,
    schedule: doc.schedule,
    spec: doc.spec,
    delivery: doc.delivery,
    db_sink: null,
    webhook_sink: null,
    enabled: true,
    created_at: '2026-01-01T00:00:00.000Z',
    migrated_to: null,
    ...over
  }
}

function botVersionRow(botId: string, id: string, createdAt: string, parent: string | null = null): LegacyBotVersionRow {
  return {
    id,
    bot_id: botId,
    prompt: `commit ${id}`,
    code: serializeBotDoc(docFor('threshold', { schedule: id.endsWith('1') ? '5m' : '1h' })),
    parent_id: parent,
    usage: null,
    provenance: { origin: 'ai', authorId: 'u1', authorUsername: 'alex', model: 'claude-sonnet-5', mode: 'platform' },
    created_at: createdAt
  }
}

function agentDoc(id = AGENT_A): Agent {
  const a = makeAgent(id, 'Scout', 1, 1000)
  a.spec.instructions = 'Watch BTC.'
  a.spec.harness.triggers = { enabled: true, cadence: '1h' }
  return a
}

interface SourceRows {
  bots?: LegacyBotRow[]
  versions?: LegacyBotVersionRow[]
  messages?: LegacyBotMessageRow[]
  agents?: Agent[]
  deployments?: LegacyAgentDeploymentRow[]
  memory?: Record<string, string>
}

function fakeSource(rows: SourceRows): MigrationSource & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    bots: async () => { calls.push('bots'); return (rows.bots ?? []).filter((b) => !b.migrated_to) },
    botVersions: async (ids) => { calls.push('versions'); return (rows.versions ?? []).filter((v) => ids.includes(v.bot_id)) },
    botMessages: async (ids) => { calls.push('messages'); return (rows.messages ?? []).filter((m) => ids.includes(m.bot_id)) },
    agents: async () => { calls.push('agents'); return rows.agents ?? [] },
    agentDeployments: async () => { calls.push('deployments'); return (rows.deployments ?? []).filter((d) => !d.migrated_to) },
    agentMemory: async (id) => { calls.push(`memory:${id}`); const text = rows.memory?.[id]; return text ? { text, updatedAt: 1 } : null }
  }
}

function deps(over: Partial<MigrateAutomationsDeps> & { rows?: SourceRows; results?: (items: MigrateItem[]) => MigrateResult[] } = {}) {
  const { rows, results, ...rest } = over
  const db = fakeDb()
  const storage = fakeStorage()
  const dashboards = fakeDashboards()
  const source = fakeSource(rows ?? {})
  let n = 0
  const cloudGate = { has: vi.fn(() => false), write: vi.fn((_at: number) => {}) }
  const migrate = vi.fn(async (items: MigrateItem[]) => ({
    results: results ? results(items) : items.map((i) => ({ id: i.id, kind: i.kind, ok: true, deployed: true, deploymentId: `dep-${i.id}` }))
  }))
  const d: MigrateAutomationsDeps = {
    cloud: true,
    uid: UID,
    author: { authorId: UID, authorUsername: 'alex' },
    source,
    db,
    cloudGate,
    storage,
    dashboards,
    notices: { record: vi.fn() },
    toast: vi.fn(),
    migrate,
    t: (key, named) => (named ? `${key}:${JSON.stringify(named)}` : key),
    mintId: () => `mint-${++n}`,
    now: () => 1_700_000_000_000,
    log: vi.fn(),
    ...rest
  }
  return { d, db, storage, dashboards, source, cloudGate, migrate }
}

const manifestOf = (rec: WidgetRecord) => {
  const active = rec.versions.find((v) => v.id === rec.activeVersionId)!
  return manifestFrom(versionFiles(active).find((f) => f.path === MANIFEST_PATH)!.code)
}

// ── Cases ─────────────────────────────────────────────────────────────────────

describe('migrateAutomationsIfNeeded — the gate', () => {
  it('zero rows: writes the gate (doc + hint), calls no server, tells nobody', async () => {
    const { d, cloudGate, storage, migrate, db } = deps()
    const out = await migrateAutomationsIfNeeded(d)
    expect(out).toMatchObject({ skipped: false, converted: 0, created: 0, gateWritten: true })
    expect(cloudGate.write).toHaveBeenCalledWith(1_700_000_000_000)
    expect(storage.map.get(migrationHintKey(UID))).toBe('1')
    expect(migrate).not.toHaveBeenCalled()
    expect(db.createWidgetRecord).not.toHaveBeenCalled()
    expect(d.notices.record).not.toHaveBeenCalled()
    expect(d.toast).not.toHaveBeenCalled()
  })

  it('skips on the per-account hint without reading anything', async () => {
    const { d, source } = deps({ storage: fakeStorage({ [`${APPS_MIGRATED_HINT_PREFIX}${UID}`]: '1' }) })
    expect((await migrateAutomationsIfNeeded(d)).skipped).toBe(true)
    expect(source.calls).toEqual([])
  })

  it('skips on the cloud marker and remembers it in the hint', async () => {
    const { d, source, storage, cloudGate } = deps()
    cloudGate.has.mockReturnValue(true)
    expect((await migrateAutomationsIfNeeded(d)).skipped).toBe(true)
    expect(source.calls).toEqual([])
    expect(storage.map.get(migrationHintKey(UID))).toBe('1')
    expect(cloudGate.write).not.toHaveBeenCalled()
  })

  it('never throws: a source that fails is logged and leaves the gate alone', async () => {
    const { d, cloudGate } = deps()
    d.source.bots = async () => { throw new Error('offline') }
    const out = await migrateAutomationsIfNeeded(d)
    expect(out).toMatchObject({ skipped: false, converted: 0, gateWritten: false })
    expect(d.log).toHaveBeenCalled()
    expect(cloudGate.write).not.toHaveBeenCalled()
  })
})

describe('migrateAutomationsIfNeeded — cloud', () => {
  const rows = (): SourceRows => ({
    bots: [botRow(BOT_A), botRow(BOT_B, { enabled: false })],
    versions: [
      botVersionRow(BOT_A, 'va1', '2026-01-01T00:00:01.000Z'),
      botVersionRow(BOT_A, 'va2', '2026-01-01T00:00:02.000Z', 'va1')
    ],
    messages: [
      { id: 'm1', bot_id: BOT_A, role: 'user', content: 'make it hourly', created_at: '2026-01-01T00:00:01.500Z', version_id: null },
      { id: 'm2', bot_id: BOT_A, role: 'assistant', content: 'done', created_at: '2026-01-01T00:00:02.500Z', version_id: 'va2' }
    ],
    agents: [agentDoc()],
    deployments: [{ id: AGENT_A, snapshot: buildDeploySpec(agentDoc()), enabled: true, pause_reason: null, migrated_to: null }],
    memory: { [AGENT_A]: 'BTC was quiet yesterday.' }
  })

  it('two bots + one agent: records under the source ids, chat relinked, one screen, one server call, gate written', async () => {
    const { d, db, dashboards, migrate, cloudGate, storage } = deps({ rows: rows() })
    const out = await migrateAutomationsIfNeeded(d)
    expect(out).toMatchObject({ converted: 3, created: 3, bots: 2, agents: 1, deployed: 3, failed: 0, gateWritten: true, screenId: 'screen-1' })

    // widgetId == source id, every record stamped as a migration of its row.
    expect([...db.records.keys()].sort()).toEqual([BOT_A, BOT_B, AGENT_A].sort())
    const a = db.records.get(BOT_A)!
    expect(a.origin).toMatchObject({ kind: 'widget', source: 'migration', legacyKind: 'bot', legacyId: BOT_A, authorUsername: 'alex' })
    expect(a.lineage).toMatchObject({ createdAt: Date.parse('2026-01-01T00:00:00.000Z'), originAuthorId: UID, originAuthorUsername: 'alex' })
    // The lineage is the source id too, never a fresh mint: see the re-creation test below.
    expect(a.lineage!.id).toBe(BOT_A)
    expect(db.records.get(AGENT_A)!.lineage!.id).toBe(AGENT_A)
    // The whole history travelled: two commits + the conversion, which is active.
    expect(a.versions).toHaveLength(3)
    expect(a.versions[2]!.prompt).toBe(CONVERTED_PROMPT)
    expect(a.activeVersionId).toBe(a.versions[2]!.id)
    expect(manifestOf(a).legacy).toMatchObject({ kind: 'bot', id: BOT_A, enabled: true })
    expect(manifestOf(db.records.get(BOT_B)!).legacy).toMatchObject({ enabled: false })
    // The chat is there and its version link points at the id the store KEPT, not the
    // converter's pre-mint id.
    expect(a.chat?.map((m) => m.id)).toEqual(['m1', 'm2'])
    expect(a.chat![1]!.versionId).toBe(a.versions[1]!.id)
    expect(a.chat![1]!.builtVersion).toBe(true)
    // A bot with no history has only the conversion version, and no chat write.
    expect(db.records.get(BOT_B)!.versions).toHaveLength(1)
    expect(db.setWidgetChat).toHaveBeenCalledTimes(1)

    // The agent: one 'import' version carrying the deployment's snapshot + its memory.
    const ag = db.records.get(AGENT_A)!
    expect(ag.versions).toHaveLength(1)
    expect(ag.versions[0]!.prompt).toBe(CONVERTED_AGENT_PROMPT)
    expect(ag.versions[0]!.provenance).toMatchObject({ origin: 'import', authorId: UID, authorUsername: 'alex' })
    expect(manifestOf(ag).legacy).toMatchObject({ kind: 'agent', id: AGENT_A, enabled: true })
    expect(versionFiles(ag.versions[0]!).find((f) => f.path === LEGACY_AGENT_MEMORY_PATH)?.code).toBe('BTC was quiet yesterday.\n')
    expect(ag.origin).toMatchObject({ source: 'migration', legacyKind: 'agent', legacyId: AGENT_A })

    // ONE screen, named through i18n, holding all three by their existing ids.
    expect(dashboards.createScreenWithWidgets).toHaveBeenCalledTimes(1)
    const [name, items, opts] = dashboards.createScreenWithWidgets.mock.calls[0]!
    expect(name).toBe(MIGRATION_I18N.screenName)
    expect(opts).toEqual({ reuse: true })
    expect(items.map((i) => i.existingWidgetId).sort()).toEqual([BOT_A, BOT_B, AGENT_A].sort())
    expect(items.find((i) => i.existingWidgetId === AGENT_A)!.title).toBe('Scout')
    expect(dashboards.screens).toHaveLength(1)
    expect(dashboards.screens[0]!.widgetIds).toHaveLength(3)

    // ONE server call carrying every row with its widget + lineage ids.
    expect(migrate).toHaveBeenCalledTimes(1)
    const sent = migrate.mock.calls[0]![0]
    expect(sent).toHaveLength(3)
    for (const item of sent) {
      expect(item.widgetId).toBe(item.id)
      expect(item.lineageId).toBe(db.records.get(item.id)!.lineage!.id)
    }
    expect(sent.map((i) => i.kind).sort()).toEqual(['agent', 'bot', 'bot'])

    // Every row ok → the gate, both halves.
    expect(cloudGate.write).toHaveBeenCalledTimes(1)
    expect(storage.map.get(migrationHintKey(UID))).toBe('1')

    // One notice card + one toast with the "open" action.
    expect(d.notices.record).toHaveBeenCalledTimes(1)
    const notice = vi.mocked(d.notices.record).mock.calls[0]![0]
    expect(notice).toMatchObject({ kind: 'system', source: 'app', title: `${MIGRATION_I18N.noticeTitle}:{"bots":2,"agents":1}` })
    expect(notice.description).toBe(MIGRATION_I18N.noticeBody)
    expect(d.toast).toHaveBeenCalledTimes(1)
    const toast = vi.mocked(d.toast).mock.calls[0]![0]
    expect(toast.record).toBe(false)
    expect(toast.actions?.[0]?.label).toBe(MIGRATION_I18N.open)
    toast.actions![0]!.onClick()
    expect(dashboards.setActive).toHaveBeenCalledWith('screen-1')
  })

  it('drains the outbox BEFORE the migrate call — the route deploys from the cloud copy of the record', async () => {
    const order: string[] = []
    const { d, db, migrate } = deps({ rows: rows() })
    // The drain must see every record step (2) created — count them at drain time.
    d.flush = vi.fn(async (ids: string[]) => { order.push(`flush:${vi.mocked(db.createWidgetRecord).mock.calls.length}:${[...ids].sort().join(',')}`); return true })
    migrate.mockImplementation(async (items: MigrateItem[]) => {
      order.push('migrate')
      return { results: items.map((i) => ({ id: i.id, kind: i.kind, ok: true, deployed: true })) }
    })
    const out = await migrateAutomationsIfNeeded(d)
    expect(order).toEqual([`flush:3:${[BOT_A, BOT_B, AGENT_A].sort().join(',')}`, 'migrate'])
    expect(out.gateWritten).toBe(true)
  })

  it('a drain that fails or leaves writes behind still calls the route (its results decide the gate)', async () => {
    const { d, migrate } = deps({ rows: rows() })
    d.flush = vi.fn(async () => { throw new Error('offline') })
    const out = await migrateAutomationsIfNeeded(d)
    expect(migrate).toHaveBeenCalledTimes(1)
    expect(out.gateWritten).toBe(true)
    expect(d.log).toHaveBeenCalledWith('outbox drain before the migrate call failed', expect.any(Error))

    const second = deps({ rows: rows() })
    second.d.flush = vi.fn(async () => false)
    await migrateAutomationsIfNeeded(second.d)
    expect(second.migrate).toHaveBeenCalledTimes(1)
    expect(second.d.log).toHaveBeenCalledWith(expect.stringMatching(/have not reached the cloud yet/))
  })

  it('partial server failure: gate withheld; the re-run creates nothing and re-sends only the unmarked rows', async () => {
    const source = rows()
    // First run: the server marks the bots, the agent fails.
    const first = deps({
      rows: source,
      results: (items) => items.map((i) => (i.kind === 'agent'
        ? { id: i.id, kind: i.kind, ok: false, deployed: false, reason: 'quota' }
        : { id: i.id, kind: i.kind, ok: true, deployed: true }))
    })
    const out1 = await migrateAutomationsIfNeeded(first.d)
    expect(out1).toMatchObject({ created: 3, deployed: 2, failed: 1, gateWritten: false })
    expect(first.cloudGate.write).not.toHaveBeenCalled()
    expect(first.storage.map.has(migrationHintKey(UID))).toBe(false)
    const notice = vi.mocked(first.d.notices.record).mock.calls[0]![0]
    expect(notice.description).toContain(`${MIGRATION_I18N.noticeBodyPending}:{"failed":1}`)

    // Next boot: the marked rows carry migrated_to; the records and the screen exist.
    for (const b of source.bots!) b.migrated_to = b.id
    const second = deps({ rows: source, storage: first.storage, db: first.db, dashboards: first.dashboards })
    const out2 = await migrateAutomationsIfNeeded(second.d)
    expect(out2).toMatchObject({ converted: 1, created: 0, agents: 1, bots: 0, deployed: 1, failed: 0, gateWritten: true })
    expect(first.db.createWidgetRecord).toHaveBeenCalledTimes(3) // unchanged since run one
    expect(second.migrate).toHaveBeenCalledTimes(1)
    const sent = second.migrate.mock.calls[0]![0]
    expect(sent).toEqual([{ kind: 'agent', id: AGENT_A, widgetId: AGENT_A, lineageId: first.db.records.get(AGENT_A)!.lineage!.id }])
    // Nothing added to the screen, nothing duplicated.
    expect(first.dashboards.screens).toHaveLength(1)
    expect(first.dashboards.screens[0]!.widgetIds).toHaveLength(3)
    expect(second.cloudGate.write).toHaveBeenCalledTimes(1)
    expect(first.storage.map.get(migrationHintKey(UID))).toBe('1')
  })

  it('a record re-created after it went missing lands on the same lineage, so on the same deployment', async () => {
    const first = deps({ rows: rows(), results: (items) => items.map((it) => ({ id: it.id, kind: it.kind, ok: false, deployed: false, reason: 'deployFailed' })) })
    await migrateAutomationsIfNeeded(first.d)
    const lineages = new Map([...first.db.records].map(([id, r]) => [id, r.lineage!.id]))
    // The record goes missing (the orphan sweep filed it into the library, or a boot whose
    // cache missed it): the retry re-creates it.
    first.db.records.clear()
    await migrateAutomationsIfNeeded(first.d)
    expect(new Map([...first.db.records].map(([id, r]) => [id, r.lineage!.id]))).toEqual(lineages)
  })

  it('a row the server already marked (another device, an earlier run) counts as done', async () => {
    const { d, cloudGate } = deps({
      rows: rows(),
      results: (items) => items.map((i) => (i.kind === 'agent'
        ? { id: i.id, kind: i.kind, ok: false, deployed: false, skipped: 'alreadyMigrated' as const }
        : { id: i.id, kind: i.kind, ok: true, deployed: true, warnings: ['connection conn-x not found'] }))
    })
    const out = await migrateAutomationsIfNeeded(d)
    expect(out).toMatchObject({ created: 3, deployed: 2, failed: 0, gateWritten: true })
    expect(cloudGate.write).toHaveBeenCalledTimes(1)
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('warnings'), ['connection conn-x not found'])
  })

  it('a row missing from the results is a failure, not a success', async () => {
    const { d, cloudGate } = deps({ rows: rows(), results: (items) => items.filter((i) => i.kind === 'bot').map((i) => ({ id: i.id, kind: i.kind, ok: true, deployed: true })) })
    const out = await migrateAutomationsIfNeeded(d)
    expect(out).toMatchObject({ failed: 1, gateWritten: false })
    expect(cloudGate.write).not.toHaveBeenCalled()
  })

  it('a route that throws fails every row and keeps the gate shut', async () => {
    const { d, cloudGate, migrate } = deps({ rows: rows() })
    migrate.mockRejectedValue(new Error('503'))
    const out = await migrateAutomationsIfNeeded(d)
    expect(out).toMatchObject({ created: 3, failed: 3, deployed: 0, gateWritten: false })
    expect(cloudGate.write).not.toHaveBeenCalled()
  })

  it('a bot that cannot be converted keeps the gate shut but does not block the others', async () => {
    const source = rows()
    source.bots!.push({ id: 'broken', title: 'x', schedule: '15m', spec: null, delivery: [], migrated_to: null })
    const { d, db, cloudGate, migrate } = deps({ rows: source })
    const out = await migrateAutomationsIfNeeded(d)
    expect(out).toMatchObject({ converted: 3, created: 3, gateWritten: false })
    expect(db.records.has('broken')).toBe(false)
    expect(migrate.mock.calls[0]![0]).toHaveLength(3)
    expect(cloudGate.write).not.toHaveBeenCalled()
    expect(d.log).toHaveBeenCalled()
  })

  it('an unmarked deployment whose builder doc is gone converts from its snapshot', async () => {
    const { d, db } = deps({
      rows: { deployments: [{ id: AGENT_A, snapshot: buildDeploySpec(agentDoc()), enabled: false, pause_reason: 'user', migrated_to: null }] }
    })
    const out = await migrateAutomationsIfNeeded(d)
    expect(out).toMatchObject({ created: 1, agents: 1, gateWritten: true })
    const m = manifestOf(db.records.get(AGENT_A)!)
    expect(m.name).toBe('Scout')
    expect(m.legacy).toMatchObject({ kind: 'agent', enabled: false, pauseReason: 'user' })
  })
})

describe('migrateAutomationsIfNeeded — privacy mode', () => {
  it('converts the stash + local agents into local records, calls no server, writes the local gate', async () => {
    const { d, db, migrate, cloudGate, storage, dashboards } = deps({
      cloud: false,
      uid: UID,
      rows: { bots: [botRow(BOT_A)], agents: [agentDoc()] }
    })
    const out = await migrateAutomationsIfNeeded(d)
    expect(out).toMatchObject({ created: 2, bots: 1, agents: 1, deployed: 0, failed: 0, gateWritten: true, screenId: 'screen-1' })
    expect([...db.records.keys()].sort()).toEqual([BOT_A, AGENT_A].sort())
    expect(migrate).not.toHaveBeenCalled()
    expect(cloudGate.write).not.toHaveBeenCalled()
    expect(cloudGate.has).not.toHaveBeenCalled()
    expect(storage.map.get(migrationHintKey(LOCAL_MIGRATION_SCOPE))).toBe('1')
    expect(storage.map.has(migrationHintKey(UID))).toBe(false)
    expect(dashboards.screens[0]!.widgetIds).toHaveLength(2)
    const notice = vi.mocked(d.notices.record).mock.calls[0]![0]
    expect(notice.description).toBe(MIGRATION_I18N.noticeBodyLocal)
  })

  it('runs once: the local hint skips the next boot', async () => {
    const { d, source } = deps({ cloud: false, storage: fakeStorage({ [migrationHintKey(LOCAL_MIGRATION_SCOPE)]: '1' }) })
    expect((await migrateAutomationsIfNeeded(d)).skipped).toBe(true)
    expect(source.calls).toEqual([])
  })
})

describe('helpers', () => {
  it('relinkChat maps by position, and drops a link whose version did not survive', async () => {
    const converted: WidgetVersion[] = [
      { id: 'c1', prompt: 'a', code: '', createdAt: 1 },
      { id: 'c2', prompt: 'b', code: '', createdAt: 2 }
    ]
    const db = { getWidgetRecord: async () => ({ widgetId: 'w', activeVersionId: 's2', versions: [{ id: 's1', prompt: 'a', code: '', createdAt: 1 }, { id: 's2', prompt: 'b', code: '', createdAt: 2 }] }) }
    const chat: WidgetChatMessage[] = [
      { id: 'm1', role: 'user', content: 'x', at: 1 },
      { id: 'm2', role: 'assistant', content: 'y', at: 2, versionId: 'c2', builtVersion: true, builtAt: 2 },
      { id: 'm3', role: 'assistant', content: 'z', at: 3, versionId: 'gone', builtVersion: true }
    ]
    const out = await relinkChat(db, 'w', converted, chat)
    expect(out[1]).toMatchObject({ versionId: 's2', builtVersion: true })
    expect(out[2]).toEqual({ id: 'm3', role: 'assistant', content: 'z', at: 3 })
    expect(out[0]).toBe(chat[0])
  })

  it('relinkChat falls back to (createdAt, prompt, hash) when the store pruned', async () => {
    const converted: WidgetVersion[] = [
      { id: 'c1', prompt: 'a', code: '', createdAt: 1, provenance: { origin: 'ai', codeHash: 'h1' } },
      { id: 'c2', prompt: 'b', code: '', createdAt: 2, provenance: { origin: 'ai', codeHash: 'h2' } },
      { id: 'c3', prompt: 'c', code: '', createdAt: 3, provenance: { origin: 'ai', codeHash: 'h3' } }
    ]
    const db = { getWidgetRecord: async () => ({ widgetId: 'w', activeVersionId: 's3', versions: [{ id: 's1', prompt: 'a', code: '', createdAt: 1, provenance: { origin: 'ai' as const, codeHash: 'h1' } }, { id: 's3', prompt: 'c', code: '', createdAt: 3, provenance: { origin: 'ai' as const, codeHash: 'h3' } }] }) }
    const out = await relinkChat(db, 'w', converted, [
      { id: 'm1', role: 'assistant', content: 'x', at: 1, versionId: 'c3' },
      { id: 'm2', role: 'assistant', content: 'y', at: 2, versionId: 'c2' }
    ])
    expect(out[0]!.versionId).toBe('s3')
    expect(out[1]!.versionId).toBeUndefined()
  })

  it('botVersionFromRow keeps the provenance it recognises and tolerates junk', () => {
    const v = botVersionFromRow({ id: 'v1', bot_id: 'b', prompt: 'p', code: '{}', parent_id: 'v0', usage: { inputTokens: 1, outputTokens: 2 }, provenance: { origin: 'manual', authorId: 'u', mode: 'nope', codeHash: 'h' }, created_at: '2026-01-01T00:00:00.000Z' })
    expect(v).toMatchObject({ id: 'v1', parentId: 'v0', createdAt: Date.parse('2026-01-01T00:00:00.000Z'), provenance: { origin: 'manual', authorId: 'u', codeHash: 'h' } })
    expect(v.provenance).not.toHaveProperty('mode')
    expect(botVersionFromRow({ id: 'v2', bot_id: 'b', prompt: '', code: '', parent_id: null, usage: null, provenance: 'garbage', created_at: 'not a date' })).toMatchObject({ createdAt: 0, provenance: { origin: 'ai' } })
  })

  it('readStashedBots returns the stash rows and nothing for junk', () => {
    const rows = [botRow(BOT_A), 'nope', null, { title: 'no id' }]
    expect(readStashedBots(fakeStorage({ 'nexow-bots-stash': JSON.stringify(rows) }), 'nexow-bots-stash').map((b) => b.id)).toEqual([BOT_A])
    expect(readStashedBots(fakeStorage({ 'nexow-bots-stash': '{not json' }), 'nexow-bots-stash')).toEqual([])
    expect(readStashedBots(fakeStorage(), 'nexow-bots-stash')).toEqual([])
    expect(readStashedBots(null, 'nexow-bots-stash')).toEqual([])
  })

  it('cloudMigrationSource reads the unmarked rows of THIS account, history and chat oldest-first', async () => {
    const queries: { table: string; ops: unknown[][] }[] = []
    function query<T>(table: string, data: T[]): MigrationQuery<T> {
      const entry = { table, ops: [] as unknown[][] }
      queries.push(entry)
      const q: MigrationQuery<T> = {
        select: (...a) => { entry.ops.push(['select', ...a]); return q },
        eq: (...a) => { entry.ops.push(['eq', ...a]); return q },
        is: (...a) => { entry.ops.push(['is', ...a]); return q },
        in: (...a) => { entry.ops.push(['in', ...a]); return q },
        order: (...a) => { entry.ops.push(['order', ...a]); return q },
        then: (onFulfilled) => Promise.resolve({ data, error: null }).then(onFulfilled)
      }
      return q
    }
    const client = { from: <T,>(table: string) => query<T>(table, []) }
    const src = cloudMigrationSource(client, UID, { listAgents: async () => [agentDoc()], getAgentMemory: async (id) => ({ text: `m:${id}`, updatedAt: 1 }) })
    await src.bots()
    await src.botVersions([BOT_A])
    await src.botMessages([BOT_A])
    await src.agentDeployments()
    expect((await src.agents()).map((a) => a.id)).toEqual([AGENT_A])
    expect(await src.agentMemory(AGENT_A)).toEqual({ text: `m:${AGENT_A}`, updatedAt: 1 })
    expect(queries.map((q) => q.table)).toEqual(['bots', 'bot_versions', 'bot_messages', 'agent_deployments'])
    expect(queries[0]!.ops).toEqual([['select', '*'], ['eq', 'user_id', UID], ['is', 'migrated_to', null]])
    expect(queries[1]!.ops).toEqual([['select', '*'], ['in', 'bot_id', [BOT_A]], ['order', 'created_at', { ascending: true }]])
    expect(queries[2]!.ops).toEqual([['select', '*'], ['in', 'bot_id', [BOT_A]], ['order', 'created_at', { ascending: true }]])
    expect(queries[3]!.ops).toEqual([['select', 'id, snapshot, enabled, pause_reason, migrated_to'], ['eq', 'user_id', UID], ['is', 'migrated_to', null]])
  })

  it('a query error surfaces as a thrown read error (the runner logs it and retries next boot)', async () => {
    const failing: MigrationQuery<LegacyBotRow> = {
      select: () => failing,
      eq: () => failing,
      is: () => failing,
      in: () => failing,
      order: () => failing,
      then: (onFulfilled) => Promise.resolve({ data: null, error: { message: 'RLS' } }).then(onFulfilled)
    }
    const src = cloudMigrationSource({ from: () => failing as never }, UID, { listAgents: async () => [], getAgentMemory: async () => null })
    await expect(src.bots()).rejects.toThrow(/Could not read your bots: RLS/)
  })
})
