// The host's "Backend not deployed" strip. It may only appear for someone who can act on
// it, and it must not cost a status request per app widget on a healthy canvas.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { computed, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import AppNotDeployedStrip from '~/components/widgets/app/AppNotDeployedStrip.vue'
import { useWidgetDeployAttempts } from '~/composables/widgets/useWidgetDeployAttempts'

const widgetJson = (lang: string) => JSON.parse(readFileSync(join(process.cwd(), `i18n/locales/${lang}/widget.json`), 'utf8')).widget.app

const app = vi.hoisted(() => ({
  status: null as unknown as { value: string },
  loaded: null as unknown as { value: boolean },
  busy: null as unknown as { value: string | null },
  error: null as unknown as { value: string | null },
  own: null as unknown as { value: { status_error: string | null } | null },
  target: null as unknown as { value: string },
  jobs: null as unknown as { value: { name?: string; pause_reason?: string | null }[] },
  // A live app whose agents can trade without the owner's yes yet (WidgetRecord.autoTrade).
  needsTradeConsent: { value: false },
  load: vi.fn(),
  deploy: vi.fn(),
  approve: vi.fn()
}))
vi.mock('~/composables/widgets/useWidgetApp', () => ({ useWidgetApp: () => app }))

const authState = { isAuthenticated: ref(true), userId: ref<string | null>('me') }
vi.mock('~/composables/account/useAuth', () => ({
  useAuth: () => ({ isAuthenticated: computed(() => authState.isAuthenticated.value), userId: computed(() => authState.userId.value) })
}))

const dbState = vi.hoisted(() => ({ record: null as Record<string, unknown> | null }))
vi.mock('~/widgets/db', () => ({ getWidgetRecord: vi.fn(async () => dbState.record) }))

const env = vi.hoisted(() => ({ collab: null as string | null, cloud: true }))
vi.mock('~/sync/collabRouting', () => ({ widgetCollabId: () => env.collab }))
vi.mock('~/sync/mode', () => ({ isCloudMode: () => env.cloud }))

const STRIP = '[data-app-not-deployed]'

async function mount(props: Record<string, unknown> = {}) {
  const w = await mountSuspended(AppNotDeployedStrip, { props: { widgetId: 'w1', missed: false, ...props } })
  await flushPromises()
  return w
}

beforeEach(() => {
  app.status = ref('none')
  app.loaded = ref(false)
  app.busy = ref(null)
  app.error = ref(null)
  app.own = ref(null)
  app.target = ref('canonical')
  app.jobs = ref([])
  app.approve.mockReset()
  useWidgetDeployAttempts().attempts.value = {}
  app.load.mockReset()
  app.load.mockImplementation(async () => { app.loaded.value = true })
  app.deploy.mockReset()
  authState.isAuthenticated.value = true
  authState.userId.value = 'me'
  dbState.record = { lineage: { id: 'lin-1', originAuthorId: 'me', createdAt: 1 } }
  env.collab = null
  env.cloud = true
})

describe('WidgetsAppNotDeployedStrip', () => {
  it('shows the owner the strip with one-click Deploy when nothing is deployed', async () => {
    const w = await mount()
    expect(app.load).toHaveBeenCalledTimes(1)
    const strip = w.find(STRIP)
    expect(strip.exists()).toBe(true)
    expect(strip.text()).toContain(widgetJson('en').notDeployedStrip)
    expect(strip.text()).toContain(widgetJson('en').deploy)
  })

  it('has a Spanish string', () => {
    expect(widgetJson('es').notDeployedStrip).toBeTruthy()
    expect(widgetJson('es').notDeployedStrip).not.toBe(widgetJson('en').notDeployedStrip)
  })

  it('stays away from someone else\'s installed copy, without even asking the server', async () => {
    dbState.record = { origin: { kind: 'marketplace' }, lineage: { id: 'lin-1', originAuthorId: 'author', createdAt: 1 } }
    const w = await mount({ missed: true })
    expect(w.find(STRIP).exists()).toBe(false)
    expect(app.load).not.toHaveBeenCalled()
  })

  it('stays away from a signed-out viewer, a collab guest and a privacy-mode account', async () => {
    authState.isAuthenticated.value = false
    expect((await mount({ missed: true })).find(STRIP).exists()).toBe(false)
    authState.isAuthenticated.value = true

    env.collab = 'session-1'
    expect((await mount({ missed: true })).find(STRIP).exists()).toBe(false)
    env.collab = null

    env.cloud = false
    expect((await mount({ missed: true })).find(STRIP).exists()).toBe(false)
    expect(app.load).not.toHaveBeenCalled()
  })

  it('shows for a fork the viewer owns, and for a widget with no recorded owner', async () => {
    dbState.record = { lineage: { id: 'lin-2', originAuthorId: 'author', forkedFrom: { authorId: 'me', lineageId: 'lin-1', atVersion: 1, at: 1 }, createdAt: 1 } }
    expect((await mount()).find(STRIP).exists()).toBe(true)
    dbState.record = { lineage: { id: 'lin-3', createdAt: 1 } }
    expect((await mount()).find(STRIP).exists()).toBe(true)
  })

  it('a head that says live stays quiet until the bridge reports a miss', async () => {
    dbState.record = { lineage: { id: 'lin-1', originAuthorId: 'me', createdAt: 1 }, app: { target: 'canonical', status: { state: 'live', at: 1 } } }
    const w = await mount()
    expect(app.load).not.toHaveBeenCalled()
    expect(w.find(STRIP).exists()).toBe(false)

    await w.setProps({ missed: true })
    await flushPromises()
    expect(app.load).toHaveBeenCalledTimes(1)
    expect(w.find(STRIP).exists()).toBe(true)
  })

  it('says nothing once the server reports a live, deploying or paused backend', async () => {
    for (const status of ['live', 'deploying', 'paused']) {
      app.status = ref(status)
      expect((await mount()).find(STRIP).exists(), status).toBe(false)
    }
  })

  it('a successful Deploy tells the host, so the widget reboots against the deployment', async () => {
    app.deploy.mockImplementation(async () => {
      app.status.value = 'live'
      return true
    })
    const w = await mount()
    await w.find(`${STRIP} button`).trigger('click')
    await flushPromises()
    expect(app.deploy).toHaveBeenCalledTimes(1)
    expect(w.emitted('deployed')).toHaveLength(1)
    expect(w.find(STRIP).exists()).toBe(false)
  })

  it('a refused Deploy shows why, and stays', async () => {
    app.deploy.mockImplementation(async () => {
      app.error.value = 'The address "quotes" is already used'
      return false
    })
    const w = await mount()
    await w.find(`${STRIP} button`).trigger('click')
    await flushPromises()
    expect(w.emitted('deployed')).toBeUndefined()
    expect(w.find(STRIP).text()).toContain('already used')
  })

  it('a failed deployment offers the retry and shows the stored error', async () => {
    app.status = ref('error')
    app.own = ref({ status_error: 'no DISPATCHER binding' })
    const w = await mount()
    expect(w.find(STRIP).text()).toContain('no DISPATCHER binding')
  })

  describe('with an automatic deploy', () => {
    it('offers no Deploy while one is on its way: the backend is coming', async () => {
      useWidgetDeployAttempts().begin('w1')
      const w = await mount()
      expect(w.find(STRIP).exists()).toBe(false)
    })

    it('asks the server again when it lands, since what it said before is out of date', async () => {
      useWidgetDeployAttempts().begin('w1')
      await mount()
      app.load.mockClear()
      useWidgetDeployAttempts().settle('w1', null)
      await flushPromises()
      expect(app.load).toHaveBeenCalled()
    })

    it('says why when the server refused it', async () => {
      useWidgetDeployAttempts().settle('w1', { message: 'Your plan allows 10 deployed apps' })
      const w = await mount()
      expect(w.find(STRIP).text()).toContain('Your plan allows 10 deployed apps')
    })

    it('puts what is waiting for the owner\'s yes on the canvas, with the yes', async () => {
      app.status = ref('live')
      app.loaded = ref(true)
      app.jobs = ref([{ name: 'digest', pause_reason: 'approval' }, { name: 'other', pause_reason: null }])
      app.own = ref({ status_error: null, manifest: { heldRoutes: { quotes: 'public' } } } as never)
      const w = await mount()
      const strip = w.find(STRIP)
      expect(strip.text()).toContain('digest, quotes is waiting for your OK')
      await strip.findAll('button').find((b) => b.text().includes('Approve'))!.trigger('click')
      expect(app.approve).toHaveBeenCalledTimes(1)
    })
  })
})
