// Monitor → Backends: what the fleet view must SHOW. The data path (reads, live refresh,
// generation guard) is useWidgetAppFleet's and tested there; this mounts the tab over a
// fleet double and asserts the empty state, the stat bar numbers, the attention banner
// as a filter, that Open reveals the widget the `?widget=<id>` way and lands it on
// its Backend tab, and that a backend whose widget is on no screen can be undeployed
// from here (behind a confirm).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { computed, ref } from 'vue'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { fleetNeedsAttention, utcDay } from '~/widgets/apps/fleet'

const EN = JSON.parse(readFileSync(join(process.cwd(), 'i18n/locales/en/monitor.json'), 'utf8')).monitor.backends as Record<string, unknown>
const en = (key: string) => key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], EN) as string

const HOUR = 60 * 60_000
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString()

// ---- the fleet double -----------------------------------------------------------------

type Row = Record<string, unknown> & { id: string }
const fleetState = vi.hoisted(() => ({ current: null as unknown }))

function makeFleet() {
  const deployments = ref<Row[]>([])
  const jobsByDeployment = ref<Record<string, Row[]>>({})
  const runs = ref<Row[]>([])
  const usageToday = ref<Row[]>([])
  return {
    deployments,
    jobsByDeployment,
    runs,
    usageToday,
    needsAttention: computed(() => fleetNeedsAttention(deployments.value as never, jobsByDeployment.value as never)),
    loading: ref(false),
    loaded: ref(true),
    error: ref<string | null>(null),
    busy: ref<string | null>(null),
    refresh: vi.fn(async () => {}),
    resume: vi.fn(async () => true),
    undeploy: vi.fn(async () => true),
    start: vi.fn(),
    stop: vi.fn()
  }
}
let fleet = makeFleet()

vi.mock('~/composables/widgets/useWidgetAppFleet', () => ({
  FLEET_RUNS_LIMIT: 50,
  useWidgetAppFleet: () => fleetState.current
}))

// ---- the canvas + editor seams --------------------------------------------------------

const dash = vi.hoisted(() => ({
  workspaces: [] as unknown[],
  placeOwnWidget: null as unknown as (id: string) => Promise<string>,
  toggleWidgetHidden: null as unknown as (screenId: string, id: string) => void
}))
// The app's own deep-link binding also reads the canvas (it mirrors monitorOpen into
// the URL), so the double carries the active-place fields it asks for.
mockNuxtImport('useDashboards', () => () => ({
  workspaces: { value: dash.workspaces },
  activeWorkspace: { value: null },
  activeDashboard: { value: null },
  activeWorkspaceId: { value: null },
  activeId: { value: null },
  activeWorkspaceIndex: { value: 0 },
  activeIndex: { value: 0 },
  placeOwnWidget: (id: string) => dash.placeOwnWidget(id),
  toggleWidgetHidden: (screenId: string, id: string) => dash.toggleWidgetHidden(screenId, id)
}))

const phone = vi.hoisted(() => ({ value: false }))
mockNuxtImport('usePanelBehavior', () => () => ({ isPhone: phone }))

const editorOpen = vi.hoisted(() => ({ fn: null as unknown as (id: string, tab: string) => void }))
vi.mock('~/composables/widgets/useWidgetEditorTab', async (importOriginal) => {
  const mod = await importOriginal<typeof import('~/composables/widgets/useWidgetEditorTab')>()
  return {
    ...mod,
    useWidgetEditorTab: () => {
      const real = mod.useWidgetEditorTab()
      return {
        ...real,
        open: (id: string, tab: Parameters<typeof real.open>[1]) => {
          editorOpen.fn(id, tab)
          real.open(id, tab)
        }
      }
    }
  }
})

const notifyMock = vi.hoisted(() => ({ fn: null as unknown as (n: unknown) => void }))
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: (n: unknown) => notifyMock.fn(n)
}))

import MonitorBackendsTab from '~/components/monitor/MonitorBackendsTab.vue'
import { useMonitorPanel } from '~/composables/ui-chrome/useMonitorPanel'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useWidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'

// ---- fixtures -----------------------------------------------------------------------------

function deployment(id: string, over: Record<string, unknown> = {}): Row {
  return {
    id, lineage_id: `lin-${id}`, deployer_id: 'me', widget_id: `w-${id}`, slug: `app-${id}`,
    manifest: { version: 1, slug: `app-${id}`, name: `Manifest ${id}` }, status: 'active',
    status_error: null, enabled: true, pause_reason: null, consecutive_failures: 0,
    lease_until: null, last_run_at: iso(-HOUR), last_status: 'ok', last_error: null,
    created_at: iso(-48 * HOUR),
    ...over
  }
}

function job(name: string, over: Record<string, unknown> = {}): Row {
  return {
    id: name, name, schedule: '15m', interval_ms: 900_000, enabled: true,
    next_run_at: iso(10 * 60_000), lease_until: null, attempts: 0, consecutive_failures: 0,
    pause_reason: null, last_run_at: iso(-5 * 60_000), last_ok_at: iso(-5 * 60_000),
    last_status: 'ok', last_error: null,
    ...over
  }
}

/** Two healthy, one retrying, one executor-paused, one owner-paused. */
function seedFleet() {
  fleet.deployments.value = [
    deployment('a'),
    deployment('b'),
    deployment('retry'),
    deployment('auto', { status: 'paused', pause_reason: 'failing', enabled: false }),
    deployment('mine', { status: 'paused', pause_reason: 'user', enabled: false })
  ]
  fleet.jobsByDeployment.value = {
    a: [job('tick')],
    b: [job('sync')],
    retry: [job('poll', { consecutive_failures: 3, last_status: 'error', last_error: 'HTTP 502' })],
    auto: [job('tick', { enabled: false, pause_reason: 'failing', consecutive_failures: 10, last_error: 'boom' })],
    mine: [job('tick', { next_run_at: iso(-6 * HOUR) })]
  }
  fleet.usageToday.value = [
    { id: 'u1', deployment_id: 'a', day: utcDay(), trigger: 'job', invocations: 96, errors: 0, ai_tokens: 1200 },
    { id: 'u2', deployment_id: 'retry', day: utcDay(), trigger: 'job', invocations: 4, errors: 3, ai_tokens: 0 },
    { id: 'u3', deployment_id: 'b', day: utcDay(), trigger: 'api', invocations: 12, errors: 1, ai_tokens: 300 }
  ]
  fleet.runs.value = [
    { id: 'r1', deployment_id: 'retry', trigger: 'job', name: 'poll', status: 'error', started_at: iso(-60_000), finished_at: null, duration_ms: 40, wa_calls: 0, logs: [], error: 'HTTP 502', caller_id: null },
    { id: 'r2', deployment_id: 'a', trigger: 'job', name: 'tick', status: 'ok', started_at: iso(-120_000), finished_at: null, duration_ms: 12, wa_calls: 1, logs: [], error: null, caller_id: null }
  ]
}

const placeOwnWidget = vi.fn(async (_id: string) => 'focused')
const toggleWidgetHidden = vi.fn()
const openSpy = vi.fn()
const notifySpy = vi.fn()

beforeEach(() => {
  fleet = makeFleet()
  fleetState.current = fleet
  dash.workspaces = [
    {
      id: 'ws1',
      name: 'Trading',
      dashboards: [
        {
          id: 's1',
          name: 'Desk',
          widgets: [
            { id: 'w-a', title: 'Alpha Alerts' },
            { id: 'w-retry', title: 'Flaky Poller' },
            { id: 'w-auto', title: 'Broken Bot', hidden: true }
          ]
        }
      ]
    }
  ]
  placeOwnWidget.mockReset()
  placeOwnWidget.mockImplementation(async () => 'focused')
  dash.placeOwnWidget = placeOwnWidget
  toggleWidgetHidden.mockReset()
  dash.toggleWidgetHidden = toggleWidgetHidden
  openSpy.mockReset()
  editorOpen.fn = openSpy
  notifySpy.mockReset()
  notifyMock.fn = notifySpy
  phone.value = false
  useMonitorPanel().monitorOpen.value = true
  for (const id of ['w-a', 'w-b', 'w-retry', 'w-auto']) {
    useWidgetView().clear(id)
    useWidgetEditorTab().clear(id)
  }
})

const mount = () => mountSuspended(MonitorBackendsTab)

function rows(w: Awaited<ReturnType<typeof mount>>) {
  return w.findAll('.backend-row').map((r) => r.attributes('data-deployment'))
}

function stat(w: Awaited<ReturnType<typeof mount>>, id: string) {
  return w.find(`[data-stat="${id}"] .backends-stat-value`).text()
}

describe('MonitorBackendsTab', () => {
  it('shows the empty state — and how to get a backend — when nothing is deployed', async () => {
    const w = await mount()
    const empty = w.find('.backends-empty')
    expect(empty.exists()).toBe(true)
    expect(empty.text()).toContain(en('empty'))
    expect(empty.text()).toContain(en('emptyHint').slice(0, 30))
    expect(w.find('.backends-stats').exists()).toBe(false)
    expect(w.find('.backends-attention').exists()).toBe(false)
  })

  it('says it is loading before the first answer, not that the fleet is empty', async () => {
    fleet.loaded.value = false
    const w = await mount()
    expect(w.find('.backends-loading').exists()).toBe(true)
    expect(w.find('.backends-empty').exists()).toBe(false)
  })

  it('shows a load error with a retry', async () => {
    fleet.error.value = 'permission denied'
    const w = await mount()
    const err = w.find('.backends-error')
    expect(err.text()).toContain('permission denied')
    await err.find('button').trigger('click')
    expect(fleet.refresh).toHaveBeenCalled()
  })

  it('stat bar: disjoint live / paused / failing, then today’s totals', async () => {
    seedFleet()
    const w = await mount()
    expect(stat(w, 'live')).toBe('2')
    expect(stat(w, 'paused')).toBe('1')
    expect(stat(w, 'failing')).toBe('2')
    expect(stat(w, 'jobsToday')).toBe('100')
    expect(stat(w, 'errorsToday')).toBe('4')
    expect(stat(w, 'aiTokensToday')).toBe('1.5k')
  })

  it('names each backend by its canvas title, falling back to the manifest name', async () => {
    seedFleet()
    const w = await mount()
    const titles = w.findAll('.backend-title').map((t) => t.text())
    expect(titles).toContain('Alpha Alerts')
    expect(titles).toContain('Manifest b')
    // The fleet timeline says which backend each run came from.
    const runs = w.findAll('.app-run-source').map((s) => s.text())
    expect(runs).toEqual(['Flaky Poller', 'Alpha Alerts'])
  })

  it('the attention banner counts, sorts the flagged first, and filters the list and runs', async () => {
    seedFleet()
    const w = await mount()
    const banner = w.find('.backends-attention')
    expect(banner.exists()).toBe(true)
    // retrying job (1) + auto-paused backend counted once (1); the owner-paused one is not.
    expect(banner.text()).toContain('2 issues need your attention')
    expect(rows(w)).toHaveLength(5)
    expect(rows(w).slice(0, 2).sort()).toEqual(['auto', 'retry'])

    await banner.trigger('click')
    expect(banner.attributes('aria-pressed')).toBe('true')
    expect(rows(w).sort()).toEqual(['auto', 'retry'])
    expect(w.findAll('.app-run').map((r) => r.attributes('data-run'))).toEqual(['r1'])

    await banner.trigger('click')
    expect(rows(w)).toHaveLength(5)
  })

  it('judges a job through its deployment: an owner-paused backend’s job is paused, not stalled', async () => {
    seedFleet()
    const w = await mount()
    const mine = w.find('.backend-row[data-deployment="mine"]')
    expect(mine.attributes('data-attention')).toBe('false')
    expect(mine.find('.app-health').exists()).toBe(false)
    const auto = w.find('.backend-row[data-deployment="auto"]')
    expect(auto.find('.app-health').attributes('data-state')).toBe('autoPaused')
  })

  it('Resume on an auto-paused job resumes that deployment', async () => {
    seedFleet()
    const w = await mount()
    const auto = w.find('.backend-row[data-deployment="auto"]')
    await auto.find('.app-health button').trigger('click')
    expect(fleet.resume).toHaveBeenCalledWith('auto')
  })

  it('Open reveals the widget the ?widget=<id> way and lands it on its Backend tab', async () => {
    seedFleet()
    const w = await mount()
    await w.find('.backend-row[data-deployment="a"] .backend-open').trigger('click')
    await vi.waitFor(() => expect(openSpy).toHaveBeenCalled())
    expect(placeOwnWidget).toHaveBeenCalledWith('w-a')
    expect(openSpy).toHaveBeenCalledWith('w-a', 'backend')
    expect(useWidgetEditorTab().get('w-a')).toBe('backend')
    expect(useWidgetView().get('w-a')).toBe('prompt')
    expect(toggleWidgetHidden).not.toHaveBeenCalled()
    // Not a phone: the panel stays open beside the canvas.
    expect(useMonitorPanel().monitorOpen.value).toBe(true)

    // Already on the Backend tab: Open must not toggle it back to the running widget.
    await w.find('.backend-row[data-deployment="a"] .backend-open').trigger('click')
    await vi.waitFor(() => expect(placeOwnWidget).toHaveBeenCalledTimes(2))
    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(useWidgetView().get('w-a')).toBe('prompt')
  })

  it('Open unhides a hidden box first, and gets out of the way on a phone', async () => {
    seedFleet()
    phone.value = true
    const w = await mount()
    await w.find('.backend-row[data-deployment="auto"] .backend-open').trigger('click')
    await vi.waitFor(() => expect(openSpy).toHaveBeenCalledWith('w-auto', 'backend'))
    expect(toggleWidgetHidden).toHaveBeenCalledWith('s1', 'w-auto')
    expect(useMonitorPanel().monitorOpen.value).toBe(false)
  })

  it('Open on a widget that is gone says so instead of opening a tab', async () => {
    seedFleet()
    placeOwnWidget.mockImplementation(async () => 'missing')
    const w = await mount()
    await w.find('.backend-row[data-deployment="b"] .backend-open').trigger('click')
    await vi.waitFor(() => expect(notifySpy).toHaveBeenCalled())
    expect(notifySpy.mock.calls[0]![0]).toMatchObject({ level: 'warn', title: en('openMissing') })
    expect(openSpy).not.toHaveBeenCalled()
  })

  it('offers Undeploy only where no screen shows the widget', async () => {
    seedFleet()
    const w = await mount()
    const withUndeploy = w.findAll('.backend-row').filter((r) => r.find('.backend-undeploy').exists()).map((r) => r.attributes('data-deployment'))
    // a, retry and auto are on the Desk screen (auto hidden, but placed); b and mine are on none.
    expect(withUndeploy.sort()).toEqual(['b', 'mine'])
  })

  it('Undeploy asks first, names the backend, and undeploys that deployment once confirmed', async () => {
    seedFleet()
    const w = await mount()
    const modal = () => w.findComponent({ name: 'UiConfirmModal' })
    expect(modal().props('open')).toBe(false)
    await w.find('.backend-row[data-deployment="b"] .backend-undeploy').trigger('click')
    expect(modal().props('open')).toBe(true)
    expect(modal().props('title')).toBe(en('undeployConfirm').replace('{name}', 'Manifest b'))
    expect(fleet.undeploy).not.toHaveBeenCalled()
    modal().vm.$emit('confirm')
    await vi.waitFor(() => expect(fleet.undeploy).toHaveBeenCalledWith('b'))
    expect(modal().props('open')).toBe(false)
  })

  it('dismissing the confirm undeploys nothing', async () => {
    seedFleet()
    const w = await mount()
    await w.find('.backend-row[data-deployment="mine"] .backend-undeploy').trigger('click')
    w.findComponent({ name: 'UiConfirmModal' }).vm.$emit('update:open', false)
    await w.vm.$nextTick()
    expect(w.findComponent({ name: 'UiConfirmModal' }).props('open')).toBe(false)
    expect(fleet.undeploy).not.toHaveBeenCalled()
  })
})
