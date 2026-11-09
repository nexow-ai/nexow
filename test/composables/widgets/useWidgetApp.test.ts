// The Backend tab's model. What the composable owes the UI: the status route decides
// what is shown, a deploy flips the local status before the refetch lands, every action
// posts the lineage it was asked about, and the target switch is PERSISTED on the widget
// head (setWidgetApp) — the canvas copy must resolve its backend before this tab exists.
//
// $fetch and the Supabase client are doubles; no component is mounted, so no channel.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { computed, nextTick } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

const fetchMock = vi.fn(async (_url: string, _opts?: Record<string, unknown>): Promise<unknown> => null)
vi.stubGlobal('$fetch', fetchMock)

const channel = { on: vi.fn(), subscribe: vi.fn() }
channel.on.mockReturnValue(channel)
const client = { channel: vi.fn(() => channel), removeChannel: vi.fn() }
mockNuxtImport('useSupabaseClient', () => () => client)

const authState = { userId: 'me' as string | null }
vi.mock('~/composables/account/useAuth', () => ({
  useAuth: () => ({ userId: computed(() => authState.userId), profile: computed(() => ({ username: 'alex' })) })
}))

const dbState = { app: undefined as Record<string, unknown> | undefined }
const setWidgetApp = vi.fn(async () => {})
vi.mock('~/widgets/db', () => ({
  getWidgetRecord: vi.fn(async (id: string) => ({ id, app: dbState.app })),
  setWidgetApp: (...args: unknown[]) => setWidgetApp(...(args as []))
}))

import { useWidgetApp } from '~/composables/widgets/useWidgetApp'

const OWN = {
  id: 'dep-1', status: 'active', status_error: null, version_id: 'v2', enabled: true, pause_reason: null,
  consecutive_failures: 0, last_run_at: null, last_ok_at: null, last_status: null, last_error: null,
  deployed_at: '2026-10-19T10:00:00Z',
  jobs: [{ name: 'tick', schedule: '15m', interval_ms: 900000, enabled: true, next_run_at: null, lease_until: null,
    attempts: 0, consecutive_failures: 0, pause_reason: null, last_run_at: null, last_ok_at: null, last_status: null, last_error: null }],
  runs: [], secrets: [{ name: 'API_KEY', set: true }], membersCount: 3
}

function calls(url: string) {
  return fetchMock.mock.calls.filter(([u]) => u === url)
}

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (url: string) => {
    if (url === '/api/widgets/apps/status') return { own: null, canonical: null }
    return { ok: true }
  })
  setWidgetApp.mockClear()
  dbState.app = undefined
  authState.userId = 'me'
})

describe('useWidgetApp', () => {
  it('loads the status for the lineage and exposes jobs / runs / secrets', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/widgets/apps/status') return { own: OWN, canonical: { id: 'dep-1', deployerId: 'me', status: 'active', live: true } }
      return { ok: true }
    })
    const app = useWidgetApp(() => 'w1', () => 'lin-1')
    await app.load()
    expect(calls('/api/widgets/apps/status')[0]?.[1]).toMatchObject({ query: { lineageId: 'lin-1' } })
    expect(app.own.value?.id).toBe('dep-1')
    expect(app.jobs.value.map((j) => j.name)).toEqual(['tick'])
    expect(app.secrets.value[0]).toMatchObject({ name: 'API_KEY', set: true })
    expect(app.status.value).toBe('live')
    expect(app.deploymentId.value).toBe('dep-1')
    expect(app.loaded.value).toBe(true)
  })

  it('reads as "none" with nothing deployed, and never calls the route without a lineage', async () => {
    const app = useWidgetApp(() => 'w1', () => undefined)
    await app.load()
    expect(calls('/api/widgets/apps/status')).toHaveLength(0)
    expect(app.status.value).toBe('none')
    expect(app.loaded.value).toBe(true)
  })

  it('deploy posts the widget (and version) and flips the status before the refetch', async () => {
    let statusCalls = 0
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/widgets/apps/status') {
        statusCalls++
        return statusCalls === 1 ? { own: null, canonical: null } : { own: OWN, canonical: null }
      }
      if (url === '/api/widgets/apps/deploy') return { ok: true, deployment: { id: 'dep-1', status: 'deploying', version_id: 'v2' } }
      return { ok: true }
    })
    const app = useWidgetApp(() => 'w1', () => 'lin-1')
    await app.load()
    expect(app.status.value).toBe('none')

    const ok = await app.deploy('v2')
    expect(ok).toBe(true)
    expect(calls('/api/widgets/apps/deploy')[0]?.[1]).toMatchObject({ method: 'POST', body: { widgetId: 'w1', versionId: 'v2' } })
    // The refetch landed: the second status answer is the live deployment.
    expect(app.status.value).toBe('live')
    expect(app.own.value?.version_id).toBe('v2')
    // And the head got a snapshot of it.
    expect(setWidgetApp).toHaveBeenCalledWith('w1', expect.objectContaining({ status: expect.objectContaining({ state: 'live', versionId: 'v2' }) }))
  })

  it('surfaces a refused deploy as an error and leaves the status alone', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/widgets/apps/status') return { own: null, canonical: null }
      if (url === '/api/widgets/apps/deploy') return { ok: false, reason: 'quota', message: 'quota exceeded' }
      return { ok: true }
    })
    const app = useWidgetApp(() => 'w1', () => 'lin-1')
    await app.load()
    expect(await app.deploy()).toBe(false)
    expect(app.error.value).toBe('quota exceeded')
    expect(app.status.value).toBe('none')
    expect(app.busy.value).toBeNull()
  })

  it('shows the issues of a refused deploy, without repeating what the message already says', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/widgets/apps/status') return { own: null, canonical: null }
      if (url === '/api/widgets/apps/deploy') {
        return { ok: false, reason: 'invalidManifest', message: 'slug: bad\napi.x: bad', issues: ['slug: bad', 'api.x: bad', 'version: bad'] }
      }
      return { ok: true }
    })
    const app = useWidgetApp(() => 'w1', () => 'lin-1')
    await app.load()
    expect(await app.deploy()).toBe(false)
    expect(app.error.value).toBe('slug: bad\napi.x: bad\nversion: bad')
  })

  it('still reads an `error` answer from the routes that send one', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/widgets/apps/status') return { own: OWN, canonical: null }
      if (url === '/api/widgets/apps/pause') return { ok: false, error: 'nope' }
      return { ok: true }
    })
    const app = useWidgetApp(() => 'w1', () => 'lin-1')
    await app.load()
    expect(await app.pause(true)).toBe(false)
    expect(app.error.value).toBe('nope')
  })

  it('a deploy that failed after the row existed shows the failed row, and keeps its message through the refetch', async () => {
    let failed = false
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/widgets/apps/status') {
        return { own: failed ? { ...OWN, status: 'failed', status_error: 'upload rejected' } : null, canonical: null }
      }
      if (url === '/api/widgets/apps/deploy') {
        failed = true
        return { ok: false, reason: 'deployFailed', message: 'upload rejected', deployment: { id: 'dep-1', status: 'failed' } }
      }
      return { ok: true }
    })
    const app = useWidgetApp(() => 'w1', () => 'lin-1')
    await app.load()
    expect(await app.deploy()).toBe(false)
    await vi.waitFor(() => expect(app.status.value).toBe('error'))
    expect(app.error.value).toBe('upload rejected')
  })

  it('a load that succeeds clears the error a failed load left', async () => {
    fetchMock.mockImplementationOnce(async () => { throw new Error('offline') })
    const app = useWidgetApp(() => 'w1', () => 'lin-1')
    await app.load()
    expect(app.error.value).toBe('offline')
    await app.load()
    expect(app.error.value).toBeNull()
  })

  it('pause / undeploy / runJob / putSecret post the lineage they were asked about', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/widgets/apps/status') return { own: OWN, canonical: null }
      if (url === '/api/widgets/apps/runJob') return { ok: true, status: 'ok', durationMs: 12, logs: [] }
      return { ok: true }
    })
    const app = useWidgetApp(() => 'w1', () => 'lin-1')
    await app.load()

    await app.pause(true)
    expect(calls('/api/widgets/apps/pause')[0]?.[1]).toMatchObject({ body: { lineageId: 'lin-1', paused: true } })

    const run = await app.runJob('tick')
    expect(calls('/api/widgets/apps/runJob')[0]?.[1]).toMatchObject({ body: { lineageId: 'lin-1', name: 'tick' } })
    expect(run).toMatchObject({ ok: true, status: 'ok', durationMs: 12 })

    await app.putSecret('API_KEY', 'hunter2')
    expect(calls('/api/widgets/apps/secrets')[0]?.[1]).toMatchObject({ body: { lineageId: 'lin-1', name: 'API_KEY', value: 'hunter2' } })
    await app.putSecret('API_KEY', null)
    expect(calls('/api/widgets/apps/secrets')[1]?.[1]).toMatchObject({ body: { name: 'API_KEY', value: null } })

    await app.undeploy()
    expect(calls('/api/widgets/apps/undeploy')[0]?.[1]).toMatchObject({ body: { lineageId: 'lin-1' } })
  })

  it('setTarget writes the target (and own deployment id) to the widget head', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/widgets/apps/status') {
        return { own: OWN, canonical: { id: 'dep-author', deployerId: 'author', status: 'active', live: true } }
      }
      return { ok: true }
    })
    const app = useWidgetApp(() => 'w1', () => 'lin-1')
    await app.load()
    // Canonical by default: an installed copy talks to the author's backend.
    expect(app.target.value).toBe('canonical')
    expect(app.deploymentId.value).toBe('dep-author')

    await app.setTarget('own')
    expect(app.target.value).toBe('own')
    expect(app.deploymentId.value).toBe('dep-1')
    const last = setWidgetApp.mock.calls.at(-1) as unknown as [string, Record<string, unknown>]
    expect(last[0]).toBe('w1')
    expect(last[1]).toMatchObject({ target: 'own', deploymentId: 'dep-1', status: expect.objectContaining({ state: 'live' }) })
  })

  it('restores a persisted target from the head on load', async () => {
    dbState.app = { target: 'own', deploymentId: 'dep-1' }
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/widgets/apps/status') {
        return { own: OWN, canonical: { id: 'dep-author', deployerId: 'author', status: 'active', live: true } }
      }
      return { ok: true }
    })
    const app = useWidgetApp(() => 'w1', () => 'lin-1')
    await app.load()
    await nextTick()
    expect(app.target.value).toBe('own')
    expect(app.deploymentId.value).toBe('dep-1')
  })

  it('start() opens one channel on deployments + runs filtered by the deployer and stop() removes it', async () => {
    const app = useWidgetApp(() => 'w1', () => 'lin-1')
    app.start()
    expect(client.channel).toHaveBeenCalledTimes(1)
    const tables = channel.on.mock.calls.map(([, spec]) => (spec as { table: string; filter: string }))
    expect(tables).toEqual([
      expect.objectContaining({ table: 'widget_app_deployments', filter: 'deployer_id=eq.me' }),
      expect.objectContaining({ table: 'widget_app_runs', filter: 'deployer_id=eq.me' })
    ])
    app.stop()
    expect(client.removeChannel).toHaveBeenCalledWith(channel)
  })
})
