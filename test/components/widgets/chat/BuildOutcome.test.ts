import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { computed, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import WidgetsChatBuildOutcome from '~/components/widgets/chat/BuildOutcome.vue'
import { useWidgetApiPublishAttempts, useWidgetDeployAttempts } from '~/composables/widgets/useWidgetDeployAttempts'

// What a build put online, read from the deployment and the published API themselves.
const record = ref<unknown>(null)
vi.mock('~/widgets/db', async (orig) => ({ ...(await orig<object>()), getWidgetRecord: async () => record.value }))

const own = ref<Record<string, unknown> | null>(null)
const engine = ref<string | undefined>('wfp')
const jobs = ref<unknown[]>([])
const secrets = ref<unknown[]>([])
const runs = ref<unknown[]>([])
const approve = vi.fn(async () => true)
const useWidgetAppMock = vi.fn(() => ({ own, engine, jobs: computed(() => jobs.value), secrets: computed(() => secrets.value), runs: computed(() => runs.value), busy: ref(null), approve, load: async () => {}, needsTradeConsent: ref(false) }))
vi.mock('~/composables/widgets/useWidgetApp', () => ({ useWidgetApp: () => useWidgetAppMock() }))

const live = ref<Record<string, unknown>>({ enabled: false })
const publish = vi.fn(async () => ({ ok: true, held: [] }))
vi.mock('~/composables/widgets/useWidgetApi', () => ({
  useWidgetApi: () => ({
    live,
    load: async () => {},
    publish,
    urlFor: (c: string, n: string) => (live.value.ownerUsername ? `/${live.value.ownerUsername}/api/widgets/s/${c}/${n}` : null)
  })
}))
vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({ connections: ref({}), defaultConnectionForVenue: () => null })
}))

const APP_FILES = [
  { path: 'index.js', code: 'export async function render() {}' },
  { path: 'app.json', code: '{}' },
  { path: 'backend/index.js', code: 'export default {}' }
]
const appRecord = { lineage: { id: 'lin' }, activeVersionId: 'v1', versions: [{ id: 'v1', code: 'x', files: APP_FILES }] }
const manifest = { version: 1, slug: 'desk', name: 'Desk', api: { quotes: { method: 'GET', auth: 'public' } } }
const mount = async (props: Record<string, unknown> = {}) => {
  const w = await mountSuspended(WidgetsChatBuildOutcome, { props: { widgetId: 'w1', versionId: 'v1', username: 'alex', ...props } as never })
  await flushPromises()
  return w
}

beforeEach(() => {
  record.value = appRecord
  own.value = null
  engine.value = 'wfp'
  jobs.value = []
  secrets.value = []
  runs.value = []
  live.value = { enabled: false }
  approve.mockClear()
  publish.mockClear()
  useWidgetDeployAttempts().attempts.value = {}
  useWidgetApiPublishAttempts().value = {}
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
})

describe('WidgetsChatBuildOutcome', () => {
  it('says nothing about a widget with no backend and no API, and opens no channel for it', async () => {
    record.value = { lineage: { id: 'lin' }, activeVersionId: 'v1', versions: [{ id: 'v1', code: 'x' }] }
    useWidgetAppMock.mockClear()
    const w = await mount()
    expect(w.find('[data-testid="build-outcome"]').exists()).toBe(false)
    expect(useWidgetAppMock).not.toHaveBeenCalled()
  })

  it('shows a deploy on its way before any row exists', async () => {
    useWidgetDeployAttempts().begin('w1')
    const w = await mount()
    expect(w.text()).toContain('Deploying the backend')
  })

  it('shows the public URL of a live backend, and a real check of it', async () => {
    own.value = { status: 'active', manifest, slug: 'desk' }
    const w = await mount()
    expect(w.text()).toContain('Backend live')
    expect(w.text()).toContain('/alex/apps/desk/quotes')
    await vi.waitFor(() => expect(w.text()).toContain('200 ·'))
  })

  it('reports a route that does not answer, without calling it a failed build', async () => {
    own.value = { status: 'active', manifest, slug: 'desk' }
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down') }))
    const w = await mount()
    await vi.waitFor(() => expect(w.text()).toContain('unreachable'))
    expect(w.text()).toContain('Backend live')
  })

  it('shows a live route that throws when called, and sends its error to fix', async () => {
    // Seen on x-dev: a route threw on every call for a day and nobody saw it.
    own.value = { status: 'active', manifest, slug: 'desk', deployed_at: '2026-12-07T10:00:00Z' }
    runs.value = [
      { trigger: 'api', name: 'quotes', status: 'error', error: "Cannot read properties of undefined (reading 'ts')", started_at: '2026-12-07T11:00:00Z' },
      { trigger: 'api', name: 'quotes', status: 'ok', error: null, started_at: '2026-12-07T10:30:00Z' },
      { trigger: 'job', name: 'poll', status: 'ok', error: null, started_at: '2026-12-07T10:20:00Z' }
    ]
    const w = await mount()
    const box = w.find('[data-testid="backend-run-issues"]')
    expect(box.text()).toContain('quotes')
    expect(box.text()).toContain('1 of its last 2')
    expect(box.text()).not.toContain('poll')
    await box.findAll('button').find((b) => b.text().includes('Fix it'))!.trigger('click')
    expect(String(w.emitted('send')?.[0]?.[0])).toContain("reading 'ts'")
  })

  it('says why a deploy failed and offers to fix it with the error in hand', async () => {
    own.value = { status: 'failed', status_error: 'SyntaxError: boom' }
    const w = await mount()
    expect(w.text()).toContain('SyntaxError: boom')
    await w.findAll('button').find((b) => b.text().includes('Fix it'))!.trigger('click')
    expect(String(w.emitted('send')?.[0]?.[0])).toContain('SyntaxError: boom')
  })

  it('shows a refusal that never reached a row', async () => {
    useWidgetDeployAttempts().settle('w1', { message: 'Your plan allows 10 deployed apps' })
    const w = await mount()
    expect(w.text()).toContain('Your plan allows 10 deployed apps')
  })

  it('says when this deployment cannot run backends at all', async () => {
    engine.value = 'off'
    const w = await mount()
    expect(w.text()).toContain('not available here yet')
  })

  it('asks before starting AI jobs or opening routes over the owner\'s accounts, and sends the yes', async () => {
    own.value = { status: 'active', manifest: { ...manifest, heldRoutes: { quotes: 'public' } }, slug: 'desk' }
    jobs.value = [{ name: 'poll', pause_reason: 'approval' }, { name: 'other', pause_reason: null }]
    const w = await mount()
    expect(w.text()).toContain('scheduled job poll')
    expect(w.text()).not.toContain('scheduled job other')
    expect(w.text()).toContain('quotes reads through your connected accounts')
    await w.findAll('button').find((b) => b.text() === 'Approve')!.trigger('click')
    expect(approve).toHaveBeenCalledTimes(1)
  })

  it('names the secrets still to fill in', async () => {
    own.value = { status: 'active', manifest, slug: 'desk' }
    secrets.value = [{ name: 'API_KEY', set: false }, { name: 'OK_KEY', set: true }]
    const w = await mount()
    expect(w.text()).toContain('API_KEY')
    expect(w.text()).not.toContain('OK_KEY')
  })

  it('tells an owner with no username why a public route has no URL', async () => {
    own.value = { status: 'active', manifest, slug: 'desk' }
    const w = await mount({ username: null })
    expect(w.text()).toContain('Set a username')
  })

  describe('the public API', () => {
    const venueSpec = { version: 1, controllers: [{ name: 'c', endpoints: [{ name: 'balance', method: 'GET', auth: 'public', steps: [{ op: 'venue', as: 'a', method: 'account', venue: 'oanda' }] }] }] }
    const plainRecord = (api: unknown) => ({ lineage: { id: 'lin' }, activeVersionId: 'v1', versions: [{ id: 'v1', code: 'x' }], api })

    it('links what is serving', async () => {
      record.value = plainRecord(venueSpec)
      live.value = { enabled: true, ownerUsername: 'alex', slug: 's', endpoints: [{ controller: 'c', name: 'balance', auth: 'public' }] }
      const w = await mount()
      expect(w.text()).toContain('Public API live')
      expect(w.text()).toContain('/alex/api/widgets/s/c/balance')
      expect(w.text()).not.toContain('Waiting for your OK')
    })

    it('asks before opening an endpoint held at owner-only, and publishes on the yes', async () => {
      record.value = plainRecord(venueSpec)
      live.value = { enabled: true, ownerUsername: 'alex', slug: 's', endpoints: [{ controller: 'c', name: 'balance', auth: 'owner' }] }
      const w = await mount()
      expect(w.text()).toContain('Waiting for your OK: c/balance')
      await w.findAll('button').find((b) => b.text() === 'Approve')!.trigger('click')
      expect(publish).toHaveBeenCalledTimes(1)
    })

    it('offers to publish a draft, with what stopped it', async () => {
      record.value = plainRecord(venueSpec)
      useWidgetApiPublishAttempts().value = { w1: { state: 'refused', issues: ['connect oanda before publishing'] } }
      const w = await mount()
      expect(w.text()).toContain('connect oanda before publishing')
      expect(w.findAll('button').some((b) => b.text() === 'Publish')).toBe(true)
    })
  })
})
