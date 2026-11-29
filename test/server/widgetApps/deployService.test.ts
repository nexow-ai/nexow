// @vitest-environment node
//
// The deploy pipeline: server/utils/widgetApps/deployService.ts.
//
// What these tests protect:
//
//   * nothing reaches the engine for a tree that is not an app, a manifest that
//     does not validate, or a record without a lineage id — and the refusal says
//     which;
//   * the plan quota counts the deployer's OTHER live deployments (a redeploy of
//     the same lineage never counts against itself);
//   * the row is the lock: deploying → active with the version, tree hash, plan
//     snapshot and tags; a live lease answers 409 before any upload;
//   * secrets reach the engine DECRYPTED and only the declared ones;
//   * a backend that exports no handler for a declared job fails the deploy with
//     a message naming it, and no job row is written for it;
//   * jobs are upserted with the plan-clamped interval and a jittered first slot,
//     an existing job keeps its slot, an undeclared one is deleted.
//
// readWidgetDoc and readAccountTier are mocked at their seams (the first drags in
// the Anthropic SDK); everything else — manifest validation, the engine contract,
// secretBox, invokeDeployment's token minting — runs for real.

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { encryptSecret } from '~~/server/utils/secretBox'
import type { WidgetAppEngine } from '~~/server/utils/widgetApps/engine'
import { SLUG_RE, validateManifest } from '~/widgets/apps/manifest'
import { makeFakeDb, rowsIn, type Row } from './fakeAppDb'

const docs = vi.hoisted(() => ({ record: null as Row | null, tier: 'free' as string }))

vi.mock('~~/server/utils/widgetBuildJobs', () => ({
  readWidgetDoc: vi.fn(async () => docs.record)
}))
vi.mock('~~/server/utils/accountTier', () => ({
  readAccountTier: vi.fn(async () => docs.tier)
}))

const db = makeFakeDb(['widget_app_deployments', 'widget_app_jobs', 'widget_app_secrets', 'widget_app_members'])

const SECRETS_KEY = 'test-secrets-key'
const SIGNING_KEY = 'test-signing-key'
const PREV = { secrets: process.env.NUXT_SECRETS_KEY, signing: process.env.NUXT_WIDGET_APPS_SIGNING_KEY }

type Deploy = typeof import('~~/server/utils/widgetApps/deployService')
let svc: Deploy

beforeAll(async () => {
  process.env.NUXT_SECRETS_KEY = SECRETS_KEY
  process.env.NUXT_WIDGET_APPS_SIGNING_KEY = SIGNING_KEY
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  svc = await import('~~/server/utils/widgetApps/deployService')
})
afterAll(() => {
  if (PREV.secrets === undefined) delete process.env.NUXT_SECRETS_KEY
  else process.env.NUXT_SECRETS_KEY = PREV.secrets
  if (PREV.signing === undefined) delete process.env.NUXT_WIDGET_APPS_SIGNING_KEY
  else process.env.NUXT_WIDGET_APPS_SIGNING_KEY = PREV.signing
})

const MANIFEST = {
  version: 1,
  slug: 'quotes',
  name: 'Quotes',
  api: { latest: { method: 'GET', auth: 'public', ttlSeconds: 30 } },
  jobs: { poll: { schedule: '1m' } },
  secrets: ['API_KEY', 'UNSET']
}

function record(over: { manifest?: unknown; files?: Row[]; lineage?: Row | null } = {}): Row {
  const files = over.files ?? [
    { path: 'index.js', code: 'export function render(ctx) {}' },
    { path: 'app.json', code: JSON.stringify(over.manifest ?? MANIFEST) },
    { path: 'backend/index.js', code: "import { x } from './lib.js'; export default { api: { latest() {} }, jobs: { poll() {} } }" },
    { path: 'backend/lib.js', code: 'export const x = 1' }
  ]
  return {
    widgetId: 'w1',
    activeVersionId: 'v2',
    versions: [
      { id: 'v1', prompt: '', code: 'old', createdAt: 1 },
      { id: 'v2', prompt: '', code: files[0]!.code, files, createdAt: 2 }
    ],
    ...(over.lineage === null ? {} : { lineage: over.lineage ?? { id: 'lin-1', createdAt: 1 } })
  }
}

interface FakeEngine extends WidgetAppEngine {
  deploys: Parameters<WidgetAppEngine['deploy']>[0][]
  describe: unknown
  deployError: string | null
}
function fakeEngine(): FakeEngine {
  const e: FakeEngine = {
    deploys: [],
    describe: { api: ['latest'], jobs: ['poll'], events: [], tools: [] },
    deployError: null,
    deploy: vi.fn(async (input) => {
      e.deploys.push(input)
      return e.deployError ? { ok: false as const, error: e.deployError } : { ok: true as const }
    }),
    remove: vi.fn(async () => {}),
    invoke: vi.fn(async ({ request }) => {
      const url = new URL(request.url)
      if (url.pathname === '/describe/describe') {
        return new Response(JSON.stringify({ ok: true, result: e.describe, logs: [], usage: { waCalls: 0, wallMs: 1 } }))
      }
      return new Response(JSON.stringify({ ok: false, error: { message: 'unexpected' }, logs: [], usage: { waCalls: 0, wallMs: 0 } }))
    })
  }
  return e
}

let engine: FakeEngine
const NOW = Date.parse('2026-10-19T10:00:00.000Z')

beforeEach(() => {
  db.reset()
  docs.record = record()
  docs.tier = 'free'
  engine = fakeEngine()
})

const deploy = (over: Partial<Parameters<Deploy['deployWidgetApp']>[0]> = {}) =>
  svc.deployWidgetApp({ supabase: db.client, userId: 'alice', widgetId: 'w1', engine, now: NOW, rand: () => 0.5, ...over })

describe('deployWidgetApp refusals (nothing reaches the engine)', () => {
  it('refuses a widget without a backend', async () => {
    docs.record = record({ files: [{ path: 'index.js', code: 'export function render() {}' }] })
    const r = await deploy()
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('notApp')
    expect(engine.deploys).toHaveLength(0)
    expect(rowsIn(db, 'widget_app_deployments')).toHaveLength(0)
  })

  it('refuses an invalid manifest and lists every issue', async () => {
    docs.record = record({ manifest: { version: 1, slug: 'Bad Slug', name: '', api: { x: { method: 'PUT', auth: 'public' } } } })
    const r = await deploy()
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toBe('invalidManifest')
      expect(r.issues!.join('\n')).toMatch(/slug/)
      expect(r.issues!.join('\n')).toMatch(/api\.x\.method/)
    }
    expect(engine.deploys).toHaveLength(0)
  })

  it('refuses a record with no lineage id', async () => {
    docs.record = record({ lineage: null })
    const r = await deploy()
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('noLineage')
  })

  it('refuses an unknown widget', async () => {
    docs.record = null
    const r = await deploy()
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.status).toBe(404)
  })

  it('enforces the plan quota against OTHER deployments only', async () => {
    for (let i = 0; i < 10; i++) {
      rowsIn(db, 'widget_app_deployments').push({ id: `d${i}`, lineage_id: `other-${i}`, deployer_id: 'alice', status: 'active', manifest: {} })
    }
    const r = await deploy()
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('quota')

    // The same lineage's own row is not counted: one of the ten IS this lineage.
    rowsIn(db, 'widget_app_deployments')[0]!.lineage_id = 'lin-1'
    const again = await deploy()
    expect(again.ok).toBe(true)
  })

  it('answers 409 while another deploy holds the lease, before any upload', async () => {
    rowsIn(db, 'widget_app_deployments').push({
      id: 'd1', lineage_id: 'lin-1', deployer_id: 'alice', status: 'deploying',
      lease_until: new Date(NOW + 30_000).toISOString(), attempts: 1, manifest: {}
    })
    const r = await deploy()
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r).toMatchObject({ reason: 'deployInProgress', status: 409 })
    expect(engine.deploys).toHaveLength(0)
  })
})

describe('deployWidgetApp happy path', () => {
  it('writes deploying → active, uploads the backend modules with decrypted secrets, and syncs jobs', async () => {
    // A row must exist for a secret to belong to; seed the id a fresh deploy will
    // adopt by pre-creating the row as `failed` (a previous attempt).
    rowsIn(db, 'widget_app_deployments').push({
      id: 'dep-1', lineage_id: 'lin-1', deployer_id: 'alice', status: 'failed', attempts: 0, manifest: {}, lease_until: null, script_name: 'w-dep-1'
    })
    const sealed = await encryptSecret('sk-live-123')
    rowsIn(db, 'widget_app_secrets').push({ deployment_id: 'dep-1', name: 'API_KEY', ...sealed })
    const stray = await encryptSecret('not-declared')
    rowsIn(db, 'widget_app_secrets').push({ deployment_id: 'dep-1', name: 'STRAY', ...stray })

    const r = await deploy()
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const row = rowsIn(db, 'widget_app_deployments')[0]!
    expect(row.status).toBe('active')
    expect(row.version_id).toBe('v2')
    expect(row.slug).toBe('quotes')
    expect(row.plan_key).toBe('free')
    expect(row.limits.minScheduleMs).toBe(15 * 60_000)
    expect(row.tree_hash).toMatch(/^[0-9a-f]+$/)
    expect(row.lease_until).toBeNull()
    expect(row.attempts).toBe(0)
    expect(row.deployed_at).toBe(new Date(NOW).toISOString())
    expect(row.script_name).toBe('w-dep-1')

    // The row went through 'deploying' with a lease before the upload.
    const updates = db.calls.filter((c) => c.table === 'widget_app_deployments' && c.op === 'update')
    expect((updates[0]!.payload as Row).status).toBe('deploying')
    expect((updates[0]!.payload as Row).lease_until).toBe(new Date(NOW + 90_000).toISOString())
    expect((updates[0]!.payload as Row).attempts).toBe(1)

    // Backend modules only, secrets decrypted and filtered to the manifest.
    const upload = engine.deploys[0]!
    expect(upload.modules.map((m) => m.path).sort()).toEqual(['backend/index.js', 'backend/lib.js'])
    expect(upload.secrets).toEqual({ API_KEY: 'sk-live-123' })
    expect(upload.tags).toEqual(['deployer:alice', 'lineage:lin-1', 'plan:free'])
    expect(upload.deployment).toMatchObject({ id: 'dep-1', scriptName: 'w-dep-1' })

    // Jobs: '1m' clamped to the free floor (15m), first slot = now + jitter
    // (rand 0.5 → floor(0.5 × min(interval/10, 20 s)) = 10 s).
    const jobs = rowsIn(db, 'widget_app_jobs')
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({ deployment_id: 'dep-1', name: 'poll', schedule: '1m', interval_ms: 15 * 60_000, enabled: true })
    expect(jobs[0]!.next_run_at).toBe(new Date(NOW + 10_000).toISOString())

    // The deployer owns their app.
    expect(rowsIn(db, 'widget_app_members')).toEqual([
      expect.objectContaining({ deployment_id: 'dep-1', user_id: 'alice', role: 'owner', status: 'active' })
    ])
  })

  it('inserts a fresh row with a client-minted id and no script_name (a generated column)', async () => {
    const r = await deploy()
    expect(r.ok).toBe(true)
    const insert = db.calls.find((c) => c.table === 'widget_app_deployments' && c.op === 'insert')!
    const payload = insert.payload as Row
    expect(payload.id).toMatch(/^[0-9a-f-]{36}$/)
    expect('script_name' in payload).toBe(false)
    expect(payload).toMatchObject({ lineage_id: 'lin-1', deployer_id: 'alice', status: 'deploying', widget_id: 'w1' })
  })

  it('keeps an existing job’s slot, respects a paid plan’s floor, and deletes undeclared jobs', async () => {
    docs.tier = 'sponsor'
    rowsIn(db, 'widget_app_deployments').push({ id: 'dep-1', lineage_id: 'lin-1', deployer_id: 'alice', status: 'active', attempts: 0, manifest: {}, lease_until: null })
    const keep = new Date(NOW + 5 * 60_000).toISOString()
    rowsIn(db, 'widget_app_jobs').push({ deployment_id: 'dep-1', name: 'poll', schedule: '5m', interval_ms: 300_000, enabled: false, pause_reason: 'failing', next_run_at: keep })
    rowsIn(db, 'widget_app_jobs').push({ deployment_id: 'dep-1', name: 'gone', schedule: '1h', interval_ms: 3_600_000, enabled: true, next_run_at: keep })

    const r = await deploy()
    expect(r.ok).toBe(true)
    const jobs = rowsIn(db, 'widget_app_jobs')
    expect(jobs.map((j) => j.name)).toEqual(['poll'])
    expect(jobs[0]).toMatchObject({ interval_ms: 60_000, next_run_at: keep, enabled: true, pause_reason: null })
    expect(engine.deploys[0]!.tags).toContain('plan:sponsor')
  })

  it('a scheduled declared agent gets an `agent:<key>` job row that needs no handler; an on-request one gets none', async () => {
    docs.record = record({
      manifest: {
        ...MANIFEST,
        permissions: { ai: { maxRounds: 4 } },
        agents: { watcher: { instructions: 'Watch BTC.', tools: ['market'], schedule: '1h' }, helper: { instructions: 'Answer.' } }
      }
    })
    const r = await deploy()
    expect(r.ok).toBe(true)
    const jobs = rowsIn(db, 'widget_app_jobs').map((j) => j.name).sort()
    expect(jobs).toEqual(['agent:watcher', 'poll'])
    expect(rowsIn(db, 'widget_app_jobs').find((j) => j.name === 'agent:watcher')).toMatchObject({ schedule: '1h', interval_ms: 3_600_000 })
  })

  it('uses the requested version instead of the active one', async () => {
    docs.record = record()
    docs.record.versions[0] = {
      id: 'v1', prompt: '', code: '', createdAt: 1,
      files: [
        { path: 'index.js', code: '' },
        { path: 'app.json', code: JSON.stringify({ ...MANIFEST, slug: 'older' }) },
        { path: 'backend/index.js', code: 'export default { api: { latest() {} }, jobs: { poll() {} } }' }
      ]
    }
    const r = await deploy({ versionId: 'v1' })
    expect(r.ok).toBe(true)
    expect(rowsIn(db, 'widget_app_deployments')[0]).toMatchObject({ version_id: 'v1', slug: 'older' })
  })
})

describe('deployWidgetApp failures after the row exists', () => {
  it('marks the row failed with the engine’s error', async () => {
    engine.deployError = 'upload rejected: node:fs is not available'
    const r = await deploy()
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r).toMatchObject({ reason: 'deployFailed', message: /node:fs/ })
    expect(rowsIn(db, 'widget_app_deployments')[0]).toMatchObject({ status: 'failed', status_error: expect.stringMatching(/node:fs/), lease_until: null })
    expect(rowsIn(db, 'widget_app_jobs')).toHaveLength(0)
  })

  it('fails the deploy naming a declared job the backend does not export, and writes no job', async () => {
    engine.describe = { api: ['latest'], jobs: [], events: [], tools: [] }
    const r = await deploy()
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toBe('deployFailed')
      expect(r.message).toMatch(/declares job 'poll'/)
    }
    expect(rowsIn(db, 'widget_app_deployments')[0]).toMatchObject({ status: 'failed', status_error: expect.stringMatching(/poll/) })
    expect(rowsIn(db, 'widget_app_jobs')).toHaveLength(0)
    expect(rowsIn(db, 'widget_app_members')).toHaveLength(0)
  })

  it('fails the deploy when the backend cannot load (describe answers an error)', async () => {
    engine.invoke = vi.fn(async () => new Response(JSON.stringify({ ok: false, error: { message: 'SyntaxError: unexpected token' }, logs: [], usage: { waCalls: 0, wallMs: 0 } })))
    const r = await deploy()
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toMatch(/failed to load.*SyntaxError/)
  })

  it('fails when a stored secret cannot be decrypted, naming the secret', async () => {
    rowsIn(db, 'widget_app_deployments').push({ id: 'dep-1', lineage_id: 'lin-1', deployer_id: 'alice', status: 'failed', attempts: 0, manifest: {}, lease_until: null })
    rowsIn(db, 'widget_app_secrets').push({ deployment_id: 'dep-1', name: 'API_KEY', ciphertext: 'AAAA', iv: 'AAAAAAAAAAAAAAAA' })
    const r = await deploy()
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toMatch(/API_KEY/)
    expect(engine.deploys).toHaveLength(0)
  })
})

describe('deployWidgetApp slugs', () => {
  const otherApp = (slug: string, status = 'active') =>
    rowsIn(db, 'widget_app_deployments').push({ id: `other-${slug}`, lineage_id: `lin-${slug}`, deployer_id: 'alice', slug, status, manifest: {} })

  /** Answer the next write to the deployments table with `error`, once. */
  function failNextWrite(op: 'insert' | 'update', error: Row) {
    const real = db.client.from
    let spent = false
    db.client.from = (table: string) => {
      const q = real(table)
      if (table !== 'widget_app_deployments') return q
      return {
        ...q,
        [op]: (payload: Row) => {
          if (spent) return q[op](payload)
          spent = true
          db.client.from = real
          const failed = { eq: () => failed, select: async () => ({ data: null, error }) }
          return failed
        }
      }
    }
  }

  const SLUG_CLASH = { code: '23505', message: 'duplicate key value violates unique constraint "widget_app_deployments_deployer_slug_live_idx"', details: 'Key (deployer_id, slug)=(alice, quotes) already exists.' }
  const LINEAGE_CLASH = { code: '23505', message: 'duplicate key value violates unique constraint "widget_app_deployments_lineage_deployer_key"', details: 'Key (lineage_id, deployer_id)=(lin-1, alice) already exists.' }

  it('refuses a slug another live app of this deployer holds, naming it, before any write', async () => {
    otherApp('quotes')
    const r = await deploy()
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r).toMatchObject({ reason: 'slugTaken', status: 409 })
      expect(r.message).toContain('"quotes"')
    }
    expect(db.calls.some((c) => c.op === 'insert')).toBe(false)
    expect(engine.deploys).toHaveLength(0)
  })

  it('a removed app frees its slug, and a redeploy does not clash with its own row', async () => {
    otherApp('quotes', 'removed')
    expect((await deploy()).ok).toBe(true)
    expect((await deploy()).ok).toBe(true)
    expect(rowsIn(db, 'widget_app_deployments').filter((r) => r.lineage_id === 'lin-1')).toHaveLength(1)
  })

  it('tells a racing slug insert apart from a racing deploy of the same app', async () => {
    failNextWrite('insert', SLUG_CLASH)
    const r = await deploy()
    expect(r).toMatchObject({ ok: false, reason: 'slugTaken', status: 409 })

    failNextWrite('insert', LINEAGE_CLASH)
    const lock = await deploy()
    expect(lock).toMatchObject({ ok: false, reason: 'deployInProgress', status: 409 })

    // Without a details field the constraint name alone decides.
    failNextWrite('insert', { code: '23505', message: SLUG_CLASH.message })
    expect(await deploy()).toMatchObject({ ok: false, reason: 'slugTaken' })
  })

  it('a clash on the UPDATE path is a refusal too, not a thrown database error', async () => {
    rowsIn(db, 'widget_app_deployments').push({ id: 'dep-1', lineage_id: 'lin-1', deployer_id: 'alice', slug: 'old', status: 'active', attempts: 0, manifest: {}, lease_until: null })
    failNextWrite('update', SLUG_CLASH)
    expect(await deploy()).toMatchObject({ ok: false, reason: 'slugTaken' })
  })

  it('a stuck row the sweep re-drives into a clash ends failed, not retried forever', async () => {
    otherApp('quotes')
    rowsIn(db, 'widget_app_deployments').push({ id: 'dep-1', lineage_id: 'lin-1', deployer_id: 'alice', slug: 'old', status: 'deploying', attempts: 1, manifest: {}, lease_until: new Date(NOW - 1000).toISOString() })
    expect(await deploy()).toMatchObject({ ok: false, reason: 'slugTaken', deployment: { id: 'dep-1', status: 'failed' } })
    expect(rowsIn(db, 'widget_app_deployments').find((r) => r.id === 'dep-1')).toMatchObject({ status: 'failed', status_error: expect.stringContaining('"quotes"'), lease_until: null })
  })

  it('a clash on a redeploy leaves the live row serving', async () => {
    otherApp('quotes')
    rowsIn(db, 'widget_app_deployments').push({ id: 'dep-1', lineage_id: 'lin-1', deployer_id: 'alice', slug: 'old', status: 'active', attempts: 0, manifest: {}, lease_until: null })
    expect(await deploy()).toMatchObject({ ok: false, reason: 'slugTaken' })
    expect(rowsIn(db, 'widget_app_deployments').find((r) => r.id === 'dep-1')).toMatchObject({ status: 'active', slug: 'old' })
  })

  it('still throws on any other database error', async () => {
    failNextWrite('insert', { code: '42501', message: 'permission denied' })
    await expect(deploy()).rejects.toThrow(/insert failed: permission denied/)
  })

  describe('held by a backend no screen reaches (widget removed, or its lineage moved on)', () => {
    const head = (docId: string, data: Row | null, deleted = false) =>
      rowsIn(db, 'user_docs').push({ user_id: 'alice', collection: 'widget', doc_id: docId, deleted, data })
    /** The production shape: the widget was deleted (its head tombstoned, data gone) and its
     *  deployment was left active under the name the successor asks for. */
    function ghostApp(over: Row = {}) {
      rowsIn(db, 'widget_app_deployments').push({ id: 'ghost', lineage_id: 'lin-ghost', deployer_id: 'alice', widget_id: 'w-gone', slug: 'quotes', status: 'active', pause_reason: null, manifest: {}, ...over })
      head('w-gone', null, true)
    }
    const ghostRow = () => rowsIn(db, 'widget_app_deployments').find((r) => r.id === 'ghost')!
    const ownRow = () => rowsIn(db, 'widget_app_deployments').find((r) => r.lineage_id === 'lin-1')

    it('retires that backend and deploys under the name', async () => {
      ghostApp()
      expect((await deploy()).ok).toBe(true)
      expect(engine.remove).toHaveBeenCalledTimes(1)
      expect(ghostRow()).toMatchObject({ status: 'removed' })
      expect(ownRow()).toMatchObject({ slug: 'quotes', status: 'active' })
    })

    it('an automatic deploy takes the name too, instead of a suffix', async () => {
      ghostApp()
      expect((await deploy({ autoSlug: true })).ok).toBe(true)
      expect(ownRow()!.slug).toBe('quotes')
    })

    it('leaves it serving while another widget of the deployer carries its lineage', async () => {
      ghostApp()
      head('w-copy', { lineage: { id: 'lin-ghost', createdAt: 1 } })
      expect(await deploy()).toMatchObject({ ok: false, reason: 'slugTaken' })
      expect(ghostRow().status).toBe('active')
      expect(engine.remove).not.toHaveBeenCalled()
    })

    it('leaves it serving when its widget head is absent rather than deleted', async () => {
      ghostApp()
      rowsIn(db, 'user_docs').length = 0
      expect(await deploy()).toMatchObject({ ok: false, reason: 'slugTaken' })
      expect(ghostRow().status).toBe('active')
    })

    it('leaves it serving while something calls it (installed copies, public routes)', async () => {
      ghostApp()
      rowsIn(db, 'widget_app_usage').push({ deployment_id: 'ghost', day: new Date().toISOString().slice(0, 10), trigger: 'api', invocations: 3 })
      expect(await deploy()).toMatchObject({ ok: false, reason: 'slugTaken' })
      expect(ghostRow().status).toBe('active')
    })

    it('its own job runs, and calls older than a day, do not count as use', async () => {
      ghostApp()
      const today = new Date().toISOString().slice(0, 10)
      rowsIn(db, 'widget_app_usage').push(
        { deployment_id: 'ghost', day: today, trigger: 'job', invocations: 96 },
        { deployment_id: 'ghost', day: '2026-01-01', trigger: 'api', invocations: 40 }
      )
      expect((await deploy()).ok).toBe(true)
      expect(ghostRow().status).toBe('removed')
    })

    it('leaves it paused when privacy mode paused it', async () => {
      ghostApp({ status: 'paused', pause_reason: 'privacy' })
      expect(await deploy()).toMatchObject({ ok: false, reason: 'slugTaken' })
      expect(ghostRow().status).toBe('paused')
    })

    it('does not touch it when this app keeps the suffixed name an automatic deploy gave it', async () => {
      ghostApp()
      rowsIn(db, 'widget_app_deployments').push({ id: 'dep-1', lineage_id: 'lin-1', deployer_id: 'alice', slug: 'quotes-2', status: 'active', attempts: 0, manifest: {}, lease_until: null })
      expect((await deploy()).ok).toBe(true)
      expect(ghostRow().status).toBe('active')
      expect(ownRow()!.slug).toBe('quotes-2')
    })

    const library = (lineageId: string) =>
      rowsIn(db, 'user_docs').push({ user_id: 'alice', collection: 'library', doc_id: `lib-${lineageId}`, deleted: false, data: { lineage: { id: lineageId, createdAt: 1 } } })

    it('takes it down when the widget is kept only in the library and the backend holds nothing', async () => {
      ghostApp()
      library('lin-ghost')
      expect((await deploy()).ok).toBe(true)
      expect(ghostRow().status).toBe('removed')
      expect(ownRow()!.slug).toBe('quotes')
    })

    it('takes it down when the widget is still there but its lineage moved on', async () => {
      rowsIn(db, 'widget_app_deployments').push({ id: 'ghost', lineage_id: 'lin-ghost', deployer_id: 'alice', widget_id: 'w-moved', slug: 'quotes', status: 'active', pause_reason: null, manifest: {} })
      head('w-moved', { lineage: { id: 'lin-new', createdAt: 2 } })
      expect((await deploy()).ok).toBe(true)
      expect(ghostRow().status).toBe('removed')
    })

    it('a failed one goes even with calls on record: it serves nobody', async () => {
      ghostApp({ status: 'failed' })
      rowsIn(db, 'widget_app_usage').push({ deployment_id: 'ghost', day: new Date().toISOString().slice(0, 10), trigger: 'api', invocations: 3 })
      expect((await deploy()).ok).toBe(true)
      expect(ghostRow().status).toBe('removed')
    })

    it.each([
      ['a data row', 'widget_app_rows', { deployment_id: 'ghost', collection: 'notes', deleted: false }],
      ['another member', 'widget_app_members', { deployment_id: 'ghost', user_id: 'bob' }],
      ['a secret', 'widget_app_secrets', { deployment_id: 'ghost', name: 'API_KEY' }],
      ['a payment', 'widget_app_payments', { id: 'pay-1', deployment_id: 'ghost' }]
    ])('leaves one holding %s to its owner, and the refusal names that app and where to undeploy it', async (_what, table, data) => {
      ghostApp({ manifest: { name: 'Old quotes' } })
      rowsIn(db, table).push(data)
      const r = await deploy()
      expect(r).toMatchObject({ ok: false, reason: 'slugTaken' })
      if (!r.ok) {
        expect(r.message).toContain('"Old quotes"')
        expect(r.message).toContain('Backends')
      }
      expect(ghostRow().status).toBe('active')
      expect(engine.remove).not.toHaveBeenCalled()
    })

    it('the deployer\'s own membership and a deleted data row are not data', async () => {
      ghostApp()
      rowsIn(db, 'widget_app_members').push({ deployment_id: 'ghost', user_id: 'alice' })
      rowsIn(db, 'widget_app_rows').push({ deployment_id: 'ghost', collection: 'notes', deleted: true })
      expect((await deploy()).ok).toBe(true)
      expect(ghostRow().status).toBe('removed')
    })

    describe('the plan quota', () => {
      const fill = (n: number, over: Row = {}) => {
        for (let k = 0; k < n; k++) {
          rowsIn(db, 'widget_app_deployments').push({ id: `d${k}`, lineage_id: `other-${k}`, deployer_id: 'alice', slug: `app-${k}`, status: 'active', manifest: {}, ...over })
        }
      }

      it('failed deployments hold no seat', async () => {
        fill(10, { status: 'failed' })
        expect((await deploy()).ok).toBe(true)
        expect(rowsIn(db, 'widget_app_deployments').filter((r) => r.status === 'failed')).toHaveLength(10)
      })

      it('an unreachable backend gives up its seat, and only that one goes', async () => {
        fill(9)
        ghostApp({ slug: 'old-thing' })
        expect((await deploy()).ok).toBe(true)
        expect(ghostRow().status).toBe('removed')
        expect(rowsIn(db, 'widget_app_deployments').filter((r) => r.status === 'active' && /^d\d+$/.test(r.id))).toHaveLength(9)
      })

      it('still refuses when no seat can be freed', async () => {
        fill(10)
        expect(await deploy()).toMatchObject({ ok: false, reason: 'quota' })
      })

      it('over the AI cap, only an AI app\'s seat is taken back', async () => {
        docs.record = record({ manifest: { ...MANIFEST, permissions: { ai: {} } } })
        // A plain unreachable app first in line: retiring it would not help.
        rowsIn(db, 'widget_app_deployments').push({ id: 'plain-ghost', lineage_id: 'lin-plain', deployer_id: 'alice', widget_id: 'w-plain', slug: 'plain', status: 'active', pause_reason: null, manifest: {} })
        head('w-plain', null, true)
        fill(2, { manifest: { permissions: { ai: {} } } })
        ghostApp({ slug: 'old-ai', manifest: { permissions: { ai: {} } } })
        expect((await deploy()).ok).toBe(true)
        expect(ghostRow().status).toBe('removed')
        expect(rowsIn(db, 'widget_app_deployments').find((r) => r.id === 'plain-ghost')!.status).toBe('active')
      })
    })
  })

  describe('autoSlug', () => {
    it('takes the first free suffix, and the backend sees that slug as ctx.app.slug', async () => {
      otherApp('quotes')
      otherApp('quotes-2')
      const r = await deploy({ autoSlug: true })
      expect(r.ok).toBe(true)
      const row = rowsIn(db, 'widget_app_deployments').find((x) => x.lineage_id === 'lin-1')!
      expect(row.slug).toBe('quotes-3')
      expect(row.manifest.slug).toBe('quotes-3')
      expect(engine.deploys[0]!.deployment.manifest.slug).toBe('quotes-3')
    })

    it('keeps the plain slug when it is free', async () => {
      await deploy({ autoSlug: true })
      expect(rowsIn(db, 'widget_app_deployments')[0]!.slug).toBe('quotes')
    })

    it('moves on when the index catches a race', async () => {
      failNextWrite('insert', SLUG_CLASH)
      const r = await deploy({ autoSlug: true })
      expect(r.ok).toBe(true)
      expect(rowsIn(db, 'widget_app_deployments')[0]!.slug).toBe('quotes-2')
    })

    it('keeps the address an earlier automatic deploy chose, on a Redeploy and after the bare slug frees up', async () => {
      otherApp('quotes')
      const own = () => rowsIn(db, 'widget_app_deployments').find((x) => x.lineage_id === 'lin-1')!
      expect((await deploy({ autoSlug: true })).ok).toBe(true)
      expect(own().slug).toBe('quotes-2')
      // The owner presses Redeploy: no autoSlug, and "quotes" is still another app's.
      expect((await deploy()).ok).toBe(true)
      expect(own().slug).toBe('quotes-2')
      // That app goes away. The live URL does not move with it.
      rowsIn(db, 'widget_app_deployments').find((x) => x.id === 'other-quotes')!.status = 'removed'
      expect((await deploy({ autoSlug: true })).ok).toBe(true)
      expect(own().slug).toBe('quotes-2')
    })

    it('a changed slug in app.json is still the name asked for, not the old suffix', async () => {
      otherApp('quotes')
      expect((await deploy({ autoSlug: true })).ok).toBe(true)
      docs.record = record({ manifest: { ...MANIFEST, slug: 'prices' } })
      expect((await deploy()).ok).toBe(true)
      expect(rowsIn(db, 'widget_app_deployments').find((x) => x.lineage_id === 'lin-1')!.slug).toBe('prices')
    })

    it('gives up with the same refusal after a few attempts', async () => {
      for (const slug of ['quotes', 'quotes-2', 'quotes-3', 'quotes-4', 'quotes-5']) otherApp(slug)
      expect(await deploy({ autoSlug: true })).toMatchObject({ ok: false, reason: 'slugTaken' })
      expect(engine.deploys).toHaveLength(0)
    })

    it('stays inside SLUG_RE on the longest slug', async () => {
      const long = 'a'.repeat(47) + 'b'
      const edge = `${'a'.repeat(45)}-bc`
      expect(svc.suffixedSlug('quotes', 1)).toBe('quotes')
      expect(svc.suffixedSlug(long, 2)).toBe(`${'a'.repeat(46)}-2`)
      expect(svc.suffixedSlug(edge, 3)).toBe(`${'a'.repeat(45)}-3`)
      for (const slug of [svc.suffixedSlug(long, 2), svc.suffixedSlug(edge, 3)]) {
        expect(SLUG_RE.test(slug), slug).toBe(true)
      }
      docs.record = record({ manifest: { ...MANIFEST, slug: long } })
      otherApp(long)
      const r = await deploy({ autoSlug: true })
      expect(r.ok).toBe(true)
      expect(SLUG_RE.test(rowsIn(db, 'widget_app_deployments').find((x) => x.lineage_id === 'lin-1')!.slug)).toBe(true)
    })
  })
})

describe('deployWidgetApp and a backend filed under the widget\'s old lineage', () => {
  /** This widget's backend, deployed while the widget still had lineage `lin-old`. */
  const oldRow = (over: Row = {}) =>
    rowsIn(db, 'widget_app_deployments').push({ id: 'dep-old', lineage_id: 'lin-old', deployer_id: 'alice', widget_id: 'w1', slug: 'quotes', status: 'active', attempts: 0, manifest: {}, lease_until: null, ...over })
  const deploymentsNow = () => rowsIn(db, 'widget_app_deployments')

  it('moves it to the widget\'s lineage: same row, same data, no second backend', async () => {
    oldRow()
    rowsIn(db, 'widget_app_rows').push({ deployment_id: 'dep-old', collection: 'notes', deleted: false })
    const r = await deploy()
    expect(r.ok).toBe(true)
    expect(deploymentsNow()).toHaveLength(1)
    expect(deploymentsNow()[0]).toMatchObject({ id: 'dep-old', lineage_id: 'lin-1', slug: 'quotes', status: 'active' })
    expect(engine.deploys[0]!.deployment.id).toBe('dep-old')
    expect(db.calls.some((c) => c.table === 'widget_app_deployments' && c.op === 'insert')).toBe(false)
  })

  it('also when it answers to the suffixed address an automatic deploy gave it', async () => {
    oldRow({ slug: 'quotes-2' })
    expect((await deploy()).ok).toBe(true)
    expect(deploymentsNow()).toHaveLength(1)
    expect(deploymentsNow()[0]).toMatchObject({ id: 'dep-old', lineage_id: 'lin-1', slug: 'quotes-2' })
  })

  it('a different address in the same widget is a different app: it gets its own row', async () => {
    oldRow({ slug: 'x-by-nexow' })
    expect((await deploy()).ok).toBe(true)
    expect(deploymentsNow()).toHaveLength(2)
    expect(deploymentsNow().find((r) => r.id === 'dep-old')).toMatchObject({ lineage_id: 'lin-old', status: 'active' })
  })

  it('leaves it where it is while another widget still carries the old lineage', async () => {
    oldRow({ slug: 'quotes-2' })
    rowsIn(db, 'user_docs').push({ user_id: 'alice', collection: 'widget', doc_id: 'w-copy', deleted: false, data: { lineage: { id: 'lin-old' } } })
    expect((await deploy()).ok).toBe(true)
    expect(deploymentsNow().find((r) => r.id === 'dep-old')).toMatchObject({ lineage_id: 'lin-old' })
    expect(deploymentsNow().filter((r) => r.lineage_id === 'lin-1')).toHaveLength(1)
  })

  it('never takes another widget\'s row, or a removed one', async () => {
    oldRow({ widget_id: 'w-other', slug: 'quotes-2' })
    oldRow({ id: 'dep-removed', status: 'removed' })
    expect((await deploy()).ok).toBe(true)
    expect(deploymentsNow().find((r) => r.id === 'dep-old')).toMatchObject({ lineage_id: 'lin-old' })
    expect(deploymentsNow().find((r) => r.id === 'dep-removed')).toMatchObject({ lineage_id: 'lin-old', status: 'removed' })
  })
})

describe('deployWidgetApp and the stored manifest', () => {
  it('declares the reserved rows-ping channel on the row, on top of the author\'s own channels', async () => {
    docs.record = record({ manifest: { ...MANIFEST, channels: { ticks: { subscribe: 'public', publish: 'backend' } } } })
    expect((await deploy()).ok).toBe(true)
    const stored = rowsIn(db, 'widget_app_deployments')[0]!.manifest
    expect(stored.channels).toEqual({
      ticks: { subscribe: 'public', publish: 'backend' },
      _rows: { subscribe: 'members', publish: 'backend' }
    })
    // No author can declare the same name.
    expect(validateManifest({ ...MANIFEST, channels: { _rows: { subscribe: 'public', publish: 'members' } } }).ok).toBe(false)
  })
})

describe('deployWidgetApp without a signing key', () => {
  it('marks the row failed with the message instead of leaving it deploying', async () => {
    delete process.env.NUXT_WIDGET_APPS_SIGNING_KEY
    try {
      const r = await deploy()
      expect(r).toMatchObject({ ok: false, reason: 'deployFailed', status: 503 })
      if (!r.ok) expect(r.message).toMatch(/NUXT_WIDGET_APPS_SIGNING_KEY/)
      expect(rowsIn(db, 'widget_app_deployments')[0]).toMatchObject({ status: 'failed', status_error: expect.stringMatching(/SIGNING_KEY/), lease_until: null })
      expect(rowsIn(db, 'widget_app_jobs')).toHaveLength(0)
    } finally {
      process.env.NUXT_WIDGET_APPS_SIGNING_KEY = SIGNING_KEY
    }
  })
})

describe('undeployWidgetApp + redeployBindings', () => {
  it('removes the script, marks the row removed and deletes its jobs', async () => {
    rowsIn(db, 'widget_app_deployments').push({ id: 'dep-1', lineage_id: 'lin-1', deployer_id: 'alice', status: 'active', manifest: {}, script_name: 'w-dep-1' })
    rowsIn(db, 'widget_app_jobs').push({ deployment_id: 'dep-1', name: 'poll' })
    const r = await svc.undeployWidgetApp({ supabase: db.client, userId: 'alice', lineageId: 'lin-1', engine })
    expect(r).toEqual({ ok: true })
    expect(engine.remove).toHaveBeenCalledWith(expect.objectContaining({ id: 'dep-1', scriptName: 'w-dep-1' }))
    expect(rowsIn(db, 'widget_app_deployments')[0]!.status).toBe('removed')
    expect(rowsIn(db, 'widget_app_jobs')).toHaveLength(0)
  })

  it('reports notDeployed for a lineage the caller has not deployed', async () => {
    rowsIn(db, 'widget_app_deployments').push({ id: 'dep-1', lineage_id: 'lin-1', deployer_id: 'bob', status: 'active', manifest: {} })
    const r = await svc.undeployWidgetApp({ supabase: db.client, userId: 'alice', lineageId: 'lin-1', engine })
    expect(r).toEqual({ ok: false, reason: 'notDeployed' })
    expect(engine.remove).not.toHaveBeenCalled()
  })

  it('redeployBindings re-uploads the same modules with the current secrets', async () => {
    const row = { id: 'dep-1', lineage_id: 'lin-1', deployer_id: 'alice', widget_id: 'w1', version_id: 'v2', status: 'active', manifest: MANIFEST, script_name: 'w-dep-1', plan_key: 'supporter', limits: null }
    rowsIn(db, 'widget_app_deployments').push(row)
    rowsIn(db, 'widget_app_secrets').push({ deployment_id: 'dep-1', name: 'API_KEY', ...(await encryptSecret('rotated')) })
    const r = await svc.redeployBindings({ supabase: db.client, deployment: row as never, engine })
    expect(r).toEqual({ ok: true })
    expect(engine.deploys[0]!.secrets).toEqual({ API_KEY: 'rotated' })
    expect(engine.deploys[0]!.modules.map((m) => m.path)).toContain('backend/index.js')
    expect(engine.deploys[0]!.tags).toContain('plan:supporter')
  })
})
