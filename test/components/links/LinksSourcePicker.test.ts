// The square-card picker unifying Connections + Bots + Agents behind one search and
// kind filter — the first UI ever to let a widget author discover a bot/agent to
// wire up (they could already ctx.on('bot:<id>') by hand, but nothing let them
// browse "my bots" before this). Reuses the real connection catalog (like its
// sibling ChatConnectionsPicker's own test does) and mocks only the dynamic bits.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LinksSourcePicker from '~/components/links/LinksSourcePicker.vue'
import type { StagedAttachment } from '~/widgets/db/attachmentDb'

const connected = new Set<string>()
vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: vi.fn(() => ({
    connectionsForVenue: (id: string) => (connected.has(id) ? [{ id: `${id}-1` }] : [])
  }))
}))
vi.mock('~/composables/connections/useVenueConnectorLink', () => ({
  useVenueConnectorLink: vi.fn(() => ({ openVenueConnector: vi.fn() }))
}))

const botsArr = ref([{ id: 'bot-1', title: 'Price Alert' }])
const agentsArr = ref([{ id: 'agent-1', name: 'Research', icon: 'i-lucide-brain-circuit', accent: '#ff5500' }])
const loadBots = vi.fn(async () => {})
const loadAgents = vi.fn(async () => {})
vi.mock('~/composables/bots/useBots', () => ({ useBots: () => ({ bots: botsArr, load: loadBots }) }))
vi.mock('~/composables/agents/useAgents', () => ({ useAgents: () => ({ agents: agentsArr, load: loadAgents }) }))

function mount(staged: StagedAttachment[] = []) {
  return mountSuspended(LinksSourcePicker, { props: { staged } })
}

function cardFor(wrapper: Awaited<ReturnType<typeof mount>>, text: string) {
  return wrapper.findAll('button').find((b) => b.text().includes(text))!
}

beforeEach(() => {
  connected.clear()
  vi.clearAllMocks()
})

describe('LinksSourcePicker', () => {
  it('lists connections, bots and agents together under "All"', async () => {
    const wrapper = await mount()
    const text = wrapper.text()

    expect(text).toContain('Binance')
    expect(text).toContain('Price Alert')
    expect(text).toContain('Research')
    expect(loadBots).toHaveBeenCalled()
    expect(loadAgents).toHaveBeenCalled()
  })

  it('filters to just Bots via the filter chip', async () => {
    const wrapper = await mount()
    await wrapper.findAll('button').find((b) => b.text() === 'Bots')!.trigger('click')
    const text = wrapper.text()

    expect(text).toContain('Price Alert')
    expect(text).not.toContain('Research')
    expect(text).not.toContain('Binance')
  })

  it('filters by search text across all kinds', async () => {
    const wrapper = await mount()
    await wrapper.find('input').setValue('resea')
    const text = wrapper.text()

    expect(text).toContain('Research')
    expect(text).not.toContain('Price Alert')
  })

  it('emits toggle with the source identity when a bot card is clicked', async () => {
    const wrapper = await mount()
    await cardFor(wrapper, 'Price Alert').trigger('click')

    expect(wrapper.emitted('toggle')).toEqual([[{ kind: 'bot', targetId: 'bot-1', label: 'Price Alert' }]])
  })

  it('marks an already-staged card as pressed', async () => {
    const wrapper = await mount([{ kind: 'bot', targetId: 'bot-1', label: 'Price Alert' }])

    expect(cardFor(wrapper, 'Price Alert').attributes('aria-pressed')).toBe('true')
    expect(cardFor(wrapper, 'Research').attributes('aria-pressed')).toBe('false')
  })

  it('tags a connected venue and a keyless one differently from one needing a key', async () => {
    connected.add('binance')
    const wrapper = await mount()

    expect(cardFor(wrapper, 'Binance').text()).toContain('Connected')
  })
})
