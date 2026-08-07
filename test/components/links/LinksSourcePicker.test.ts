// The square-card picker for Connections + Bots + Agents — the first UI ever to let
// a widget author discover a bot/agent to wire up (they could already
// ctx.on('bot:<id>') by hand, but nothing let them browse "my bots" before this).
// Cards arrive already filtered/sorted from useLinkInventory, so what's left to
// guard here is the kind grouping, the connection status tag, and the staging
// contract: a click TOGGLES a pick rather than navigating anywhere.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LinksSourcePicker from '~/components/links/LinksSourcePicker.vue'
import type { LinkSourceCard } from '~/composables/links/useLinkInventory'
import type { StagedAttachment } from '~/widgets/db/attachmentDb'

const openVenueConnector = vi.fn()
vi.mock('~/composables/connections/useVenueConnectorLink', () => ({
  useVenueConnectorLink: vi.fn(() => ({ openVenueConnector }))
}))

const CARDS: LinkSourceCard[] = [
  { kind: 'connection', id: 'binance', label: 'Binance', status: 'keyless', icon: 'i-lucide-plug' },
  { kind: 'connection', id: 'oanda', label: 'OANDA', status: 'needsKey', icon: 'i-lucide-plug' },
  { kind: 'bot', id: 'bot-1', label: 'Price Alert', status: 'ready', icon: 'i-lucide-bot' },
  { kind: 'agent', id: 'agent-1', label: 'Research', status: 'ready', icon: 'i-lucide-brain-circuit', accent: '#ff5500' }
]

function mount(staged: StagedAttachment[] = [], cards: LinkSourceCard[] = CARDS) {
  return mountSuspended(LinksSourcePicker, { props: { cards, staged } })
}

function cardFor(wrapper: Awaited<ReturnType<typeof mount>>, text: string) {
  return wrapper.findAll('button.source-tile').find((b) => b.text().includes(text))!
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('LinksSourcePicker', () => {
  it('groups connections, bots and agents under their own headings, in that order', async () => {
    const wrapper = await mount()
    const text = wrapper.text()

    expect(text.indexOf('Connections')).toBeLessThan(text.indexOf('Bots'))
    expect(text.indexOf('Bots')).toBeLessThan(text.indexOf('Agents'))
    expect(text).toContain('Binance')
    expect(text).toContain('Price Alert')
    expect(text).toContain('Research')
  })

  it('omits a kind heading entirely when nothing of that kind was passed', async () => {
    const wrapper = await mount([], CARDS.filter((c) => c.kind === 'bot'))
    const text = wrapper.text()

    expect(text).toContain('Price Alert')
    expect(text).not.toContain('Agents')
    expect(text).not.toContain('Connections')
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

  it('tags connection status but leaves bots and agents untagged', async () => {
    const wrapper = await mount()

    expect(cardFor(wrapper, 'Binance').text()).toContain('No key needed')
    expect(cardFor(wrapper, 'OANDA').text()).toContain('Needs a key')
    expect(cardFor(wrapper, 'Price Alert').find('.source-tag').exists()).toBe(false)
  })

  // A venue with no key can't be staged — a rebuild against it teaches the widget to
  // call something that answers 401, which is why describeSources() already hides
  // those from the planner. The tile takes you to the one step that fixes that.
  it('opens the connector instead of staging a venue that still needs a key', async () => {
    const wrapper = await mount()
    await cardFor(wrapper, 'OANDA').trigger('click')

    expect(openVenueConnector).toHaveBeenCalledWith('oanda')
    expect(wrapper.emitted('toggle')).toBeUndefined()
  })

  // The status pill used to be a fake nested button with @click.stop on it, so a click
  // that landed on "No key needed" — the bottom third of a small square tile — stopped
  // the tile's own click and did precisely nothing.
  it('stages the card when the click lands on a usable venue\'s status tag', async () => {
    const wrapper = await mount()
    await cardFor(wrapper, 'Binance').find('.source-tag').trigger('click')

    expect(wrapper.emitted('toggle')).toEqual([[{ kind: 'connection', targetId: 'binance', label: 'Binance' }]])
    expect(openVenueConnector).not.toHaveBeenCalled()
  })

  it('says what a click will do on each tile', async () => {
    const wrapper = await mount([{ kind: 'bot', targetId: 'bot-1', label: 'Price Alert' }])

    expect(cardFor(wrapper, 'Binance').attributes('aria-label')).toBe('Add Binance to this rebuild')
    expect(cardFor(wrapper, 'Price Alert').attributes('aria-label')).toBe('Remove Price Alert from this rebuild')
    expect(cardFor(wrapper, 'OANDA').attributes('aria-label')).toBe('Set up OANDA first — it needs an API key')
  })
})
