import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref, computed } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import BotsFleetMonitor from '~/components/bots/mission-control/BotsFleetMonitor.vue'
import type { BotRow } from '~/composables/bots/useBots'

// The monitor is a smart host: it reads the fleet from useBots, the run history from
// useBotRuns and the cockpit flag from useBotsMissionControl. Mock those imports with
// controllable refs (the HeaderBar test pattern) so both states — the empty
// invitation and the live KPI strip — can be driven without any Supabase I/O.
const mcOpen = ref(false)
// useSupabaseUser() holds the JWT CLAIMS, where the id is `sub` (`.id` is undefined) —
// so the fixture is claims-shaped and the monitor reads it through useAuth().userId.
// An `{ id }` fixture here used to make this file pass while the real component bound
// its Realtime channel to `user_id=eq.undefined`.
const user = ref<{ sub: string } | null>({ sub: 'u1' })
const userId = computed(() => user.value?.sub ?? null)
const botsState = ref<BotRow[]>([])
const loadedState = ref(true)
const runsState = ref<{ id: string; status: string; duration_ms: number }[]>([])
const countsState = ref({ runs24h: 0, errorRuns24h: 0, signals24h: 0 })
const loadSpy = vi.fn()
const startSpy = vi.fn()

mockNuxtImport('useBotsMissionControl', () => () => ({ mcOpen }))
mockNuxtImport('useAuth', () => () => ({ userId }))
mockNuxtImport('useBots', () => () => ({ bots: botsState, loaded: loadedState }))
mockNuxtImport('useBotRuns', () => () => ({ runs: runsState, counts: countsState, load: loadSpy, start: startSpy }))

// A minimal BotRow — the monitor only folds enabled / next_run_at / last_status
// through deriveFleetStats.
function bot(partial: Partial<BotRow> & { id: string }): BotRow {
  return {
    enabled: true,
    last_status: 'ok',
    next_run_at: null,
    // Spread LAST: the health fields (pause_reason, consecutive_failures) are
    // read by deriveFleetStats too, and a fixed field list here would silently
    // drop them — the strip would then never light up, in the test only.
    ...partial
  } as unknown as BotRow
}

function findByText(wrapper: Awaited<ReturnType<typeof mountSuspended>>, text: string) {
  return wrapper.findAll('button').find((b: { text: () => string }) => b.text().includes(text))
}

beforeEach(() => {
  mcOpen.value = false
  user.value = { sub: 'u1' }
  botsState.value = []
  loadedState.value = true
  runsState.value = []
  countsState.value = { runs24h: 0, errorRuns24h: 0, signals24h: 0 }
  loadSpy.mockClear()
  startSpy.mockClear()
})

describe('BotsFleetMonitor', () => {
  it('invites deploying the first bot when the fleet is empty, and emits create', async () => {
    const wrapper = await mountSuspended(BotsFleetMonitor, { props: { active: true } })

    expect(wrapper.text()).toContain('No bots deployed yet')
    // No maximize affordance when there is nothing to monitor.
    expect(wrapper.find('button[aria-label="Open Mission Control"]').exists()).toBe(false)

    const cta = findByText(wrapper, 'Create your first bot')
    expect(cta).toBeTruthy()
    await cta!.trigger('click')
    expect(wrapper.emitted('create')).toBeTruthy()
  })

  it('hydrates the run bridge when active', async () => {
    await mountSuspended(BotsFleetMonitor, { props: { active: true } })
    expect(loadSpy).toHaveBeenCalled()
    expect(startSpy).toHaveBeenCalledWith('u1')
  })

  it('renders the live KPI strip and opens Mission Control from the maximize button', async () => {
    botsState.value = [
      bot({ id: 'a', enabled: true }),
      bot({ id: 'b', enabled: true }),
      bot({ id: 'c', enabled: false })
    ]
    countsState.value = { runs24h: 7, errorRuns24h: 0, signals24h: 3 }
    runsState.value = [{ id: 'r1', status: 'ok', duration_ms: 120 }]

    const wrapper = await mountSuspended(BotsFleetMonitor, { props: { active: true } })

    // Two enabled bots -> Active = 2; 7 runs / 3 signals over 24h.
    expect(wrapper.text()).toContain('2')
    expect(wrapper.text()).toContain('7')
    expect(wrapper.text()).toContain('3')
    // The fleet run sparkline renders when there are runs.
    expect(wrapper.find('svg').exists()).toBe(true)

    const maximize = wrapper.find('button[aria-label="Open Mission Control"]')
    expect(maximize.exists()).toBe(true)
    await maximize.trigger('click')
    expect(mcOpen.value).toBe(true)
  })

  it('calls out bots that need the user, and routes to where the fix lives', async () => {
    // This monitor sits above the fleet list, so it is the first thing seen when the
    // panel opens — and a bot that has quietly stopped watching a market is what the
    // user most needs told. A healthy fleet must NOT show the strip (see below).
    botsState.value = [
      bot({ id: 'ok' }),
      bot({ id: 'auto', enabled: false, pause_reason: 'failing', consecutive_failures: 10 } as never),
      bot({ id: 'retrying', consecutive_failures: 2 } as never)
    ]

    const wrapper = await mountSuspended(BotsFleetMonitor, { props: { active: true } })

    const banner = findByText(wrapper, 'need you')
    expect(banner?.text()).toContain('2')
    await banner!.trigger('click')
    expect(mcOpen.value).toBe(true)
  })

  it('stays quiet when every bot is healthy', async () => {
    botsState.value = [bot({ id: 'a' }), bot({ id: 'b' })]
    const wrapper = await mountSuspended(BotsFleetMonitor, { props: { active: true } })
    expect(wrapper.text()).not.toContain('need you')
  })
})
