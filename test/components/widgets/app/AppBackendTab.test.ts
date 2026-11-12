// The Backend tab's contract with its composable: the manifest in the ACTIVE tree is the
// list (jobs, routes, secrets), the deployment rows are the facts, and every button maps
// to one composable action with the arguments the server expects. useWidgetApp is a
// double — its own routes are covered in useWidgetApp.test.ts.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { computed, nextTick, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import AppBackendTab from '~/components/widgets/app/AppBackendTab.vue'

const LOCALE = JSON.parse(readFileSync(join(process.cwd(), 'i18n/locales/en/widget.json'), 'utf8')).widget
const EN = LOCALE.app

const OWN = {
  id: 'dep-1', status: 'active', status_error: null, version_id: 'v1', enabled: true, pause_reason: null,
  consecutive_failures: 0, last_run_at: null, last_ok_at: null, last_status: null, last_error: null,
  deployed_at: new Date().toISOString(),
  jobs: [{ name: 'tick', schedule: '15m', interval_ms: 900000, enabled: true, next_run_at: new Date(Date.now() + 60000).toISOString(),
    lease_until: null, attempts: 1, consecutive_failures: 0, pause_reason: null, last_run_at: new Date().toISOString(),
    last_ok_at: null, last_status: 'ok', last_error: null }],
  secrets: [] as { name: string; set: boolean }[],
  runs: [{ id: 'run-1', trigger: 'job', name: 'tick', status: 'ok', started_at: new Date().toISOString(), finished_at: null,
    duration_ms: 42, wa_calls: 2, logs: [{ level: 'info', message: 'hello from tick', time: null }], error: null, caller_id: null }],
  membersCount: 0
}

const state = {
  own: ref<typeof OWN | null>(null),
  canonical: ref<Record<string, unknown> | null>(null),
  target: ref<'canonical' | 'own'>('canonical'),
  busy: ref<string | null>(null),
  error: ref<string | null>(null),
  loaded: ref(true),
  loading: ref(false),
  connected: ref(false),
  engine: ref<'off' | 'node' | undefined>(undefined)
}
const actions = {
  load: vi.fn(async () => {}),
  retry: vi.fn(async () => {}),
  deploy: vi.fn(async () => true),
  undeploy: vi.fn(async () => true),
  pause: vi.fn(async () => true),
  runJob: vi.fn(async () => ({ ok: true, status: 'ok', durationMs: 9, logs: [] })),
  putSecret: vi.fn(async () => true),
  setTarget: vi.fn(async () => {}),
  callRoute: vi.fn(async () => ({ status: 200, body: { hi: 1 }, ms: 3 })),
  loadMembers: vi.fn(async () => {}),
  setMemberRole: vi.fn(async () => true),
  setMemberStatus: vi.fn(async () => true)
}

vi.mock('~/composables/widgets/useWidgetApp', () => ({
  useWidgetApp: () => ({
    ...state,
    ...actions,
    status: computed(() => (state.own.value?.status === 'active' ? 'live' : state.own.value?.status === 'paused' ? 'paused' : 'none')),
    deploymentId: computed(() => state.own.value?.id ?? null),
    jobs: computed(() => state.own.value?.jobs ?? []),
    runs: computed(() => state.own.value?.runs ?? []),
    secrets: computed(() => state.own.value?.secrets ?? []),
    members: ref([]),
    membersLoading: ref(false)
  })
}))

vi.mock('~/composables/account/useAuth', () => ({
  useAuth: () => ({ userId: computed(() => 'me'), profile: computed(() => ({ username: 'alex' })) })
}))

const MANIFEST = {
  version: 1, slug: 'btc-desk', name: 'BTC Desk',
  jobs: { tick: { schedule: '15m' } },
  api: { quote: { method: 'GET', auth: 'public' } },
  secrets: ['API_KEY']
}
const FILES = [
  { path: 'index.js', code: 'export function render(){}' },
  { path: 'app.json', code: JSON.stringify(MANIFEST) },
  { path: 'backend/index.js', code: 'export default { jobs: { tick(){} }, api: { quote(){} } }' }
]

const stubs = {
  UiConfirmModal: {
    props: ['open'],
    emits: ['confirm', 'update:open'],
    template: '<div v-if="open" class="confirm-modal"><button class="confirm-yes" @click="$emit(\'confirm\')">yes</button></div>'
  }
}

async function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(AppBackendTab, {
    props: { widgetId: 'w1', files: FILES, lineageId: 'lin-1', activeVersionId: 'v2', ordinals: { v1: 1, v2: 2 }, ...props },
    global: { stubs }
  })
}

const buttonByText = (w: Awaited<ReturnType<typeof mount>>, text: string) =>
  w.findAll('button').find((b) => b.text().trim() === text)

beforeEach(() => {
  state.own.value = null
  state.canonical.value = null
  state.target.value = 'canonical'
  state.busy.value = null
  state.error.value = null
  state.loaded.value = true
  state.loading.value = false
  state.connected.value = false
  state.engine.value = undefined
  for (const fn of Object.values(actions)) fn.mockClear()
})

describe('WidgetsAppBackendTab', () => {
  it('warns when this environment cannot run backends at all', async () => {
    const off = LOCALE.chat.outcome.backend.off
    const w = await mount()
    expect(w.text()).not.toContain(off)
    state.engine.value = 'off'
    await nextTick()
    expect(w.text()).toContain(off)
  })

  it('before the first deploy: Deploy ships the ACTIVE version, and the manifest is still listed', async () => {
    const w = await mount()
    expect(w.find('.app-deploy-status').attributes('data-status')).toBe('none')
    expect(w.text()).toContain(EN.status.none)
    // Listed from the tree, not from a deployment that does not exist yet.
    expect(w.find('.app-job-row[data-job="tick"]').exists()).toBe(true)
    expect(w.find('.app-route[data-route="quote"]').text()).toContain('/alex/apps/btc-desk/quote')
    expect(w.find('.app-secret[data-secret="API_KEY"]').exists()).toBe(true)
    expect(w.text()).toContain(EN.runs.empty)

    await buttonByText(w, EN.deploy)!.trigger('click')
    expect(actions.deploy).toHaveBeenCalledWith('v2')
    // Run now is pointless without a deployment.
    expect(buttonByText(w, EN.jobs.runNow)!.attributes('disabled')).toBeDefined()
  })

  it('deployed: says which version is live vs active, offers Redeploy / Pause / Undeploy', async () => {
    state.own.value = OWN
    const w = await mount()
    expect(w.find('.app-deploy-status').attributes('data-status')).toBe('live')
    expect(w.text()).toContain(EN.deployed.replace('{n}', '1'))
    expect(w.text()).toContain(EN.active.replace('{n}', '2'))
    expect(w.text()).toContain(EN.behind)
    expect(buttonByText(w, EN.deploy)).toBeUndefined()

    await buttonByText(w, EN.pause)!.trigger('click')
    expect(actions.pause).toHaveBeenCalledWith(true)

    await buttonByText(w, EN.undeploy)!.trigger('click')
    expect(actions.undeploy).not.toHaveBeenCalled()
    await w.find('.confirm-yes').trigger('click')
    expect(actions.undeploy).toHaveBeenCalledTimes(1)
  })

  it('Run now calls the job by name and shows the outcome on its row', async () => {
    state.own.value = OWN
    const w = await mount()
    await buttonByText(w, EN.jobs.runNow)!.trigger('click')
    expect(actions.runJob).toHaveBeenCalledWith('tick')
    await w.vm.$nextTick()
    await w.vm.$nextTick()
    expect(w.find('.app-job-row[data-job="tick"]').text()).toContain('9 ms')
  })

  it('runs expand into their logs', async () => {
    state.own.value = OWN
    const w = await mount()
    const run = w.find('.app-run[data-run="run-1"]')
    expect(run.text()).not.toContain('hello from tick')
    await run.find('button').trigger('click')
    expect(run.find('.app-run-logs').text()).toContain('hello from tick')
  })

  it('a secret Save goes to putSecret and Clear to putSecret(null)', async () => {
    state.own.value = { ...OWN, secrets: [{ name: 'API_KEY', set: true }] }
    const w = await mount()
    const row = w.find('.app-secret[data-secret="API_KEY"]')
    await row.find('input').setValue('v')
    await row.findAll('button').find((b) => b.text().trim() === EN.secrets.save)!.trigger('click')
    expect(actions.putSecret).toHaveBeenCalledWith('API_KEY', 'v')
    await row.find(`button[aria-label="${EN.secrets.clear}"]`).trigger('click')
    expect(actions.putSecret).toHaveBeenCalledWith('API_KEY', null)
  })

  it('offers the canonical ↔ own switch only on an installed copy owned by someone else', async () => {
    const lineage = { id: 'lin-1', createdAt: 1, originAuthorId: 'someone-else', originAuthorUsername: 'maria' }
    const theirs = await mount({ installed: true, lineage })
    expect(theirs.find(`[aria-label="${EN.target.label}"]`).exists()).toBe(true)
    // Routes are read under the AUTHOR's namespace while the copy talks to their backend.
    expect(theirs.find('.app-route[data-route="quote"]').text()).toContain('/maria/apps/btc-desk/quote')

    const mine = await mount({ installed: true, lineage: { ...lineage, originAuthorId: 'me' } })
    expect(mine.find(`[aria-label="${EN.target.label}"]`).exists()).toBe(false)

    const fresh = await mount({ installed: false, lineage })
    expect(fresh.find(`[aria-label="${EN.target.label}"]`).exists()).toBe(false)
  })

  it('an invalid manifest is reported instead of rendered', async () => {
    const w = await mount({ files: [FILES[0], { path: 'app.json', code: '{"version":1}' }, FILES[2]] })
    expect(w.text()).toContain(EN.manifestInvalid)
  })

  // The record (tree + lineage) is read after the tab mounts. Until it lands, and until
  // the first status read answers, a skeleton — not "Not deployed" with a Deploy button.
  it('shows a skeleton until the lineage and the first status read are in', async () => {
    const early = await mount({ lineageId: undefined })
    expect(early.find('[aria-busy="true"]').exists()).toBe(true)
    expect(buttonByText(early, EN.deploy)).toBeUndefined()
    expect(early.text()).not.toContain(EN.status.none)

    state.loaded.value = false
    const reading = await mount()
    expect(reading.find('[aria-busy="true"]').exists()).toBe(true)
  })

  it('a first status read that failed says so, offers Retry, and no Deploy', async () => {
    state.loaded.value = false
    state.error.value = 'Could not read the deployment: timeout'
    const w = await mount()
    expect(w.text()).toContain(EN.loadFailed)
    expect(w.text()).toContain('Could not read the deployment: timeout')
    expect(buttonByText(w, EN.deploy)).toBeUndefined()
    await buttonByText(w, EN.retry)!.trigger('click')
    expect(actions.retry).toHaveBeenCalled()
  })

  it('says Live once the channel is joined, and Refresh re-reads', async () => {
    state.connected.value = true
    const w = await mount()
    expect(w.find('.app-live').exists()).toBe(true)
    await w.find(`button[aria-label="${EN.refresh}"]`).trigger('click')
    expect(actions.retry).toHaveBeenCalled()
  })

  it('folds the sections app.json does not declare into one line', async () => {
    const files = [
      FILES[0],
      { path: 'app.json', code: JSON.stringify({ version: 1, slug: 'btc-desk', name: 'BTC Desk', jobs: { tick: { schedule: '15m' } } }) },
      FILES[2]
    ]
    const w = await mount({ files })
    expect(w.find('.app-undeclared').text()).toContain(EN.routes.title)
    expect(w.find('.app-undeclared').text()).toContain(EN.secrets.title)
    expect(w.findAll('[data-secret]')).toHaveLength(0)
    expect(w.findAll('[data-job]')).toHaveLength(1)
  })
})
