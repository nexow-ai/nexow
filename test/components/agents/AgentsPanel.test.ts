import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AgentsPanel from '~/components/agents/AgentsPanel.vue'
import AgentsRadial from '~/components/agents/AgentsRadial.vue'
import { useAgentsPanel } from '~/composables/ui-chrome/useAgentsPanel'
import { useAgents } from '~/composables/agents/useAgents'
import { listAgents, deleteAgent } from '~/agents/agentDb'
import { makeAgent, type HarnessKey } from '~/agents/contract'

// agentDb caches its IndexedDB handle at module scope, so the per-test IDBFactory
// swap in test/setup.ts doesn't hand this module a fresh DB (same pattern as
// connectionDb/widgetDb). Wipe agents before each test so the panel's onMounted
// load() starts from an empty store.
beforeEach(async () => {
  for (const a of await listAgents()) await deleteAgent(a.id)
})

// A throwaway agent with a chosen set of harnesses lit, for the props-driven radial.
function agentWith(...keys: HarnessKey[]) {
  const a = makeAgent('r', 'R', 0, 0)
  for (const k of keys) a.spec.harness[k].enabled = true
  return a
}

async function openPanel() {
  const { agentsOpen } = useAgentsPanel()
  agentsOpen.value = true
  return mountSuspended(AgentsPanel)
}

/** The empty-state "Create agent" CTA (a real click drives store.create). */
async function createFirstAgent(wrapper: Awaited<ReturnType<typeof openPanel>>) {
  await vi.waitFor(() => expect(wrapper.text()).toContain('Create your first agent'))
  const cta = wrapper.findAll('button').find((b) => b.text().includes('Create agent'))
  if (!cta) throw new Error('create CTA not found')
  await cta.trigger('click')
  // Wait for the agent VIEW (the "N/6 wired" badge only exists there, not in the
  // empty-state preview) so we know the real radial — not the demo — is mounted.
  await vi.waitFor(() => expect(wrapper.text()).toContain('0/6 wired'))
}

describe('AgentsRadial (props-driven geometry)', () => {
  it('renders 6 harness nodes and one connector line per configured harness', async () => {
    const wrapper = await mountSuspended(AgentsRadial, { props: { agent: agentWith('model', 'memory') } })
    expect(wrapper.findAll('button[aria-pressed]')).toHaveLength(6)
    expect(wrapper.findAll('line.radial-line')).toHaveLength(2)
    expect(wrapper.findAll('.node-dot--on')).toHaveLength(2)
  })

  it('lights up more connectors as more harnesses are configured', async () => {
    const wrapper = await mountSuspended(AgentsRadial, { props: { agent: agentWith('model') } })
    expect(wrapper.findAll('line.radial-line')).toHaveLength(1)
    await wrapper.setProps({ agent: agentWith('model', 'skills', 'triggers') })
    expect(wrapper.findAll('line.radial-line')).toHaveLength(3)
  })

  it('emits select with the harness key when a node is clicked', async () => {
    const wrapper = await mountSuspended(AgentsRadial, { props: { agent: agentWith() } })
    await wrapper.findAll('button[aria-pressed]')[0]!.trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['model'])
  })
})

describe('AgentsPanel (end-to-end flow)', () => {
  it('creates the first agent from the empty state and persists it', async () => {
    const wrapper = await openPanel()
    await createFirstAgent(wrapper)
    const radial = wrapper.findComponent(AgentsRadial)
    // The real radial: 6 nodes, none lit yet.
    expect(radial.findAll('button[aria-pressed]')).toHaveLength(6)
    expect(wrapper.findAll('line.radial-line')).toHaveLength(0)
    // Written through to IndexedDB.
    await vi.waitFor(async () => expect((await listAgents()).length).toBe(1))
  })

  it('selecting a harness opens its drawer and enabling it lights a connector', async () => {
    const wrapper = await openPanel()
    await createFirstAgent(wrapper)
    const radial = wrapper.findComponent(AgentsRadial)

    // Click the Model node (first in ring order) → its config drawer opens.
    await radial.findAll('button[aria-pressed]')[0]!.trigger('click')
    await vi.waitFor(() => expect(wrapper.text()).toContain('The reasoning model that powers the agent.'))

    // Flip the enable switch → the node lights up and a connector line is drawn.
    const sw = wrapper.find('[role="switch"]')
    expect(sw.exists()).toBe(true)
    await sw.trigger('click')

    await vi.waitFor(() => expect(wrapper.findAll('line.radial-line')).toHaveLength(1))
    expect(wrapper.findAll('.node-dot--on')).toHaveLength(1)
    expect(wrapper.text()).toContain('1/6 wired')
  })
})

describe('AgentsPanel (agent picker rail)', () => {
  /** happy-dom has no layout, so hand the rail a scrollable geometry by hand. */
  function stubRail(el: HTMLElement, { scrollWidth = 600, clientWidth = 200 } = {}) {
    let scrollLeft = 0
    Object.defineProperty(el, 'scrollWidth', { value: scrollWidth, configurable: true })
    Object.defineProperty(el, 'clientWidth', { value: clientWidth, configurable: true })
    Object.defineProperty(el, 'scrollLeft', {
      get: () => scrollLeft,
      set: (v: number) => { scrollLeft = v },
      configurable: true
    })
    return el
  }

  function wheel(el: HTMLElement, init: WheelEventInit) {
    const ev = new WheelEvent('wheel', { cancelable: true, bubbles: true, ...init })
    el.dispatchEvent(ev)
    return ev
  }

  async function railEl(wrapper: Awaited<ReturnType<typeof openPanel>>) {
    const rail = wrapper.find('.agents-picker-subheader > div')
    expect(rail.exists()).toBe(true)
    return rail.element as HTMLElement
  }

  // The picker is one chrome-height row with a hidden scrollbar, so a plain
  // vertical wheel is the only way a mouse can reach agents past the right edge.
  it('scrolls the rail sideways on a vertical wheel', async () => {
    const wrapper = await openPanel()
    await createFirstAgent(wrapper)
    const el = stubRail(await railEl(wrapper))

    const ev = wheel(el, { deltaY: 120 })
    expect(el.scrollLeft).toBe(120)
    expect(ev.defaultPrevented).toBe(true)
  })

  it('clamps at the ends and lets the wheel through once there is nowhere left to go', async () => {
    const wrapper = await openPanel()
    await createFirstAgent(wrapper)
    const el = stubRail(await railEl(wrapper))

    // Overshoot stops at the last pill rather than scrolling into empty space.
    wheel(el, { deltaY: 5000 })
    expect(el.scrollLeft).toBe(400)

    // Pinned at the end the row must NOT swallow the gesture, or the panel body
    // underneath becomes unscrollable whenever the pointer crosses the picker.
    const past = wheel(el, { deltaY: 240 })
    expect(el.scrollLeft).toBe(400)
    expect(past.defaultPrevented).toBe(false)

    const back = wheel(el, { deltaY: -5000 })
    expect(el.scrollLeft).toBe(0)
    expect(back.defaultPrevented).toBe(true)

    const beforeStart = wheel(el, { deltaY: -240 })
    expect(beforeStart.defaultPrevented).toBe(false)
  })

  it('follows a trackpad horizontal delta and ignores a rail that fits', async () => {
    const wrapper = await openPanel()
    await createFirstAgent(wrapper)
    const el = stubRail(await railEl(wrapper))

    wheel(el, { deltaX: 150, deltaY: 20 })
    expect(el.scrollLeft).toBe(150)

    // A single agent fits, so the row has no business claiming the wheel at all.
    stubRail(el, { scrollWidth: 200, clientWidth: 200 })
    const ev = wheel(el, { deltaY: 120 })
    expect(el.scrollLeft).toBe(0)
    expect(ev.defaultPrevented).toBe(false)
  })
})

describe('useAgents store (local persistence)', () => {
  it('writes a harness enable through to IndexedDB (survives a reload)', async () => {
    const store = useAgents()
    await store.load()
    const a = await store.create('Test')
    await store.setHarness(a.id, 'model', { enabled: true })
    await store.setHarness(a.id, 'triggers', { enabled: true, cadence: '1h' })

    // Read straight from the DB — the reactive store must have persisted a plain
    // snapshot (the reactive Proxy would otherwise fail structured clone silently).
    const row = (await listAgents()).find((r) => r.id === a.id)
    expect(row?.spec.harness.model.enabled).toBe(true)
    expect(row?.spec.harness.triggers).toEqual({ enabled: true, cadence: '1h' })
    expect(row?.spec.harness.memory.enabled).toBe(false)
  })

  it('persists agent-level instructions through to IndexedDB', async () => {
    const store = useAgents()
    await store.load()
    const a = await store.create('Test')
    await store.setInstructions(a.id, 'Be terse.')

    const row = (await listAgents()).find((r) => r.id === a.id)
    expect(row?.spec.instructions).toBe('Be terse.')
  })
})
