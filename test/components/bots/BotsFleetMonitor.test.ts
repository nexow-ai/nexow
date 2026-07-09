import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import BotsFleetMonitor from '~/components/bots/mission-control/BotsFleetMonitor.vue'
import type { BotRow } from '~/composables/bots/useBots'

// The monitor is a smart host: it reads the fleet from useBots, the run history from
// useBotRuns and the cockpit flag from useBotsMissionControl. Mock those imports with
// controllable refs (the HeaderBar test pattern) so we can drive both states — the
// empty invitation and the live KPI strip — without any Supabase I/O.
const mcOpen = ref(false)
const user = ref<{ id: string } | null>({ id: 'u1' })
const botsState = ref<BotRow[]>([])
const loadedState = ref(true)
const runsState = ref<{ id: string; status: string; duration_ms: number }[]>([])
const countsState = ref({ runs24h: 0, errorRuns24h: 0, signals24h: 0 })
const loadSpy = vi.fn()
const startSpy = vi.fn()

mockNuxtImport('useBotsMissionControl', () => () => ({ mcOpen }))
mockNuxtImport('useSupabaseUser', () => () => user)
mockNuxtImport('useBots', () => () => ({ bots: botsState, loaded: loadedState }))
mockNuxtImport('useBotRuns', () => () => ({ runs: runsState, counts: countsState, load: loadSpy, start: startSpy }))

function bot(partial: Partial<BotRow> & { id: string }): BotRow {
  return {
    id: partial.id,
    enabled: partial.enabled ?? true,
    last_status: partial.last_status ?? 'ok',
    next_run_at: partial.next_run_at ?? null
  } as unknown as BotRow
}

// UButton/UIcon render through reka-ui's Primitive/Slot, which crashes on teardown
// under happy-dom in this repo's setup (the same failure that breaks the other
// UButton-based bot component tests). Stub the chrome so we exercise THIS component's
// own behaviour — states, emits, the mcOpen wiring — not Nuxt UI's internals. The
// stub forwards aria-label, label text and clicks so the assertions stay real.
const UButton = {
  name: 'UButton',
  props: {
    label: String, ariaLabel: String, icon: String, block: Boolean, color: String,
    variant: String, size: String, square: Boolean, loading: Boolean, disabled: Boolean
  },
  emits: ['click'],
  template: '<button :aria-label="ariaLabel" @click="$emit(\'click\')"><span>{{ label }}</span></button>'
}
const stubs = { UButton, UIcon: true }

function findByText(wrapper: Awaited<ReturnType<typeof mountSuspended>>, text: string) {
  return wrapper.findAll('button').find((b) => b.text().includes(text))
}

beforeEach(() => {
  mcOpen.value = false
  user.value = { id: 'u1' }
  botsState.value = []
  loadedState.value = true
  runsState.value = []
  countsState.value = { runs24h: 0, errorRuns24h: 0, signals24h: 0 }
  loadSpy.mockClear()
  startSpy.mockClear()
})

describe('BotsFleetMonitor', () => {
  it('invites deploying the first bot when the fleet is empty, and emits create', async () => {
    const wrapper = await mountSuspended(BotsFleetMonitor, { props: { active: true }, global: { stubs } })

    expect(wrapper.text()).toContain('No bots deployed yet')
    // No maximize affordance when there is nothing to monitor.
    expect(wrapper.find('button[aria-label="Open Mission Control"]').exists()).toBe(false)

    const cta = findByText(wrapper, 'Create your first bot')
    expect(cta).toBeTruthy()
    await cta!.trigger('click')
    expect(wrapper.emitted('create')).toBeTruthy()
  })

  it('hydrates the run bridge when active', async () => {
    await mountSuspended(BotsFleetMonitor, { props: { active: true }, global: { stubs } })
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

    const wrapper = await mountSuspended(BotsFleetMonitor, { props: { active: true }, global: { stubs } })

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
})
