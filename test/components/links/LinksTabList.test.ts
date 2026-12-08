// The Links tab hub: one unified inventory (widgets AND connections/bots/agents in
// the same list), delegating picks to the right store action, applying a
// natural-language plan, and the merged "My wiring" list (Links + Attachments). The
// child pickers/composer are stubbed — their own behavior is covered by their
// dedicated test files; this file is about LinksTabList's OWN orchestration:
//
//   * EVERYTHING IS VISIBLE AT ONCE. The old Widgets/Sources sub-tabs hid half the
//     inventory behind a toggle; "All" must show both, and one query must filter both.
//   * DIRECTION IS RELATIVE. The same stored link renders "→" on the source
//     widget and "←" on the target. A glyph derived from the row instead of from
//     `widgetId` would tell one of the two widgets the data flows the wrong way.
//   * THE LIST IS SCOPED. A screen's links all live in one store; showing a link
//     between two OTHER widgets on this widget's tab would invite deleting it.
//   * WIDGETS AND SOURCES ARE TWO MECHANISMS. Picking a widget creates a Link
//     immediately; picking a source only STAGES it until Rebuild fires.
//   * A PLAN IS APPLIED, NOT SHOWN. A 'link' plan creates the link with the
//     planner's direction/title and asks the host to generate straight away; an
//     'attach' plan only stages, because a rebuild costs a paid turn.
//   * WIRING COMES FIRST. "My wiring" renders at the top (under the intro): the list
//     you return to manage must not sit under the radial map, the composer, or the
//     picker grid you only need when adding something.
//   * THE ATTACHMENTS STORE IS LOADED HERE. Nothing else populates it, so without this
//     mount every attachment vanished from the UI on reload while the rows survived.
//   * ROWS SHOW THE LIVE NAME. The stored label is a snapshot for the day the target is
//     deleted; while it still exists, the inventory's current name wins.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { __resetPersistedStateBindingsForTests, reloadPersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import LinksTabList from '~/components/links/LinksTabList.vue'
import { useWidgetBus, __resetWidgetBus } from '~/composables/links/useWidgetBus'
import type { LinkSourceCard } from '~/composables/links/useLinkInventory'
import type { LinkableWidgetEntry } from '~/composables/links/useLinkableWidgets'
import type { Link } from '~/widgets/db/linkDb'
import type { WidgetAttachment } from '~/widgets/db/attachmentDb'

const linksArr = ref<Link[]>([])
const attachmentsArr = ref<WidgetAttachment[]>([])
const createLink = vi.fn(async (input: Partial<Link>) => ({ id: 'L-new', ...input }) as Link)
const removeLink = vi.fn(async () => {})
const toggleLink = vi.fn()
const removeAttachment = vi.fn(async () => {})
const setAttachmentEnabled = vi.fn(async () => {})
const loadAttachments = vi.fn(async () => {})
const refreshLabel = vi.fn(async () => {})

vi.mock('~/composables/links/useLinks', () => ({
  useLinks: () => ({ links: linksArr, create: createLink, remove: removeLink, toggle: toggleLink })
}))
vi.mock('~/composables/links/useWidgetAttachments', () => ({
  useWidgetAttachments: () => ({
    attachments: attachmentsArr,
    load: loadAttachments,
    refreshLabel,
    remove: removeAttachment,
    setEnabled: setAttachmentEnabled
  })
}))

// Venues the widget's runtime actually called. Separate store from attachments:
// an attachment is declared through the picker, this is observed from ctx.data.
const venueUsage = ref<{ venueId: string }[]>([])
const hydrateVenues = vi.fn(async () => {})
vi.mock('~/composables/widgets/useWidgetConnections', () => ({
  useWidgetConnections: () => ({
    usage: ref({}),
    record: vi.fn(),
    usageFor: () => venueUsage.value,
    hydrateFor: hydrateVenues,
    clear: vi.fn()
  })
}))

const widgetEntries = ref<LinkableWidgetEntry[]>([])
const sourceCards = ref<LinkSourceCard[]>([])
const loadInventory = vi.fn(async () => {})
vi.mock('~/composables/widgets/useWidgetThumbnails', () => ({
  useWidgetThumbnails: () => ({
    thumbnailFor: () => undefined,
    pictureFor: () => undefined,
    loadThumbnails: vi.fn(async () => {})
  })
}))

vi.mock('~/composables/links/useLinkInventory', () => ({
  useLinkInventory: () => ({
    widgets: widgetEntries,
    sources: sourceCards,
    load: loadInventory,
    titleFor: (id: string) => ({ w2: 'Ticker', w3: 'News' } as Record<string, string>)[id],
    sourceFor: (kind: string, id: string) =>
      sourceCards.value.find((c) => c.kind === kind && c.id === id)
  })
}))

function widget(over: Partial<LinkableWidgetEntry> = {}): LinkableWidgetEntry {
  return { id: 'w2', title: 'Ticker', scope: 'screen', dashboardId: 'd1', workspaceId: 'ws1', ...over }
}

// Carries a version by default: a Link that reached this list normally HAS code, and
// one that doesn't is the exception the "Needs setup" flag exists to call out.
function link(over: Partial<Link> = {}): Link {
  return {
    id: 'L1',
    title: 'My link',
    sourceWidgetId: 'w1',
    targetWidgetId: 'w2',
    bidirectional: false,
    enabled: true,
    versions: [{ id: 'v1', prompt: 'sync the symbol', code: 'export function connect() {}', createdAt: 1 }],
    activeVersionId: 'v1',
    ...over
  } as Link
}

function attachment(over: Partial<WidgetAttachment> = {}): WidgetAttachment {
  return {
    id: 'A1',
    widgetId: 'w1',
    kind: 'bot',
    targetId: 'bot-1',
    label: 'Price Alert',
    enabled: true,
    createdAt: 0,
    updatedAt: 0,
    ...over
  }
}

const STUBS = {
  LinksRadialArt: true,
  LinksEmptyArt: true,
  LinksNlComposer: true,
  LinksWidgetPicker: true,
  LinksSourcePicker: true,
  LinksRebuildBar: true
}

function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(LinksTabList, {
    props: { widgetId: 'w1', widgetTitle: 'This widget', ...props },
    global: { stubs: STUBS }
  })
}

// Chips carry a trailing count ("Bots 1"), so match the leading label rather than
// the whole text.
const chip = (wrapper: Awaited<ReturnType<typeof mount>>, label: string) =>
  wrapper.findAll('button.filter-chip').find((b) => b.text().startsWith(label))!

// Typed lookup rather than find('input'): the wiring rows above the picker carry
// switches of their own, so "the first input" is no longer the search box.
const search = (wrapper: Awaited<ReturnType<typeof mount>>) => wrapper.find('input[type="search"]')

beforeEach(() => {
  __resetWidgetBus()
  __resetPersistedStateBindingsForTests()
  try { localStorage.removeItem('nexow-wires-intro') } catch {}
  reloadPersistedBooleanState('nexow-wires-intro', false)
  linksArr.value = []
  attachmentsArr.value = []
  venueUsage.value = []
  widgetEntries.value = [widget(), widget({ id: 'w3', title: 'News', scope: 'workspace' })]
  sourceCards.value = [
    { kind: 'connection', id: 'binance', label: 'Binance', status: 'keyless', icon: 'i-lucide-plug', logoUrl: '/binance.svg' },
    { kind: 'bot', id: 'bot-1', label: 'Price Alert', status: 'ready', icon: 'i-lucide-bot' },
    { kind: 'agent', id: 'agent-1', label: 'Research', status: 'ready', icon: 'i-lucide-brain-circuit' }
  ]
  vi.clearAllMocks()
})

describe('LinksTabList', () => {
  describe('unified inventory', () => {
    it('shows widgets and sources together by default', async () => {
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'LinksWidgetPicker' }).exists()).toBe(true)
      expect(wrapper.findComponent({ name: 'LinksSourcePicker' }).exists()).toBe(true)
    })

    it('narrows to one kind via the filter chips', async () => {
      const wrapper = await mount()
      await chip(wrapper, 'Bots').trigger('click')

      expect(wrapper.findComponent({ name: 'LinksWidgetPicker' }).exists()).toBe(false)
      const cards = wrapper.findComponent({ name: 'LinksSourcePicker' }).props('cards') as LinkSourceCard[]
      expect(cards.map((c) => c.id)).toEqual(['bot-1'])
    })

    it('filters widgets and sources with the same query', async () => {
      const wrapper = await mount()
      await search(wrapper).setValue('r')
      await flushPromises()

      const entries = wrapper.findComponent({ name: 'LinksWidgetPicker' }).props('entries') as LinkableWidgetEntry[]
      const cards = wrapper.findComponent({ name: 'LinksSourcePicker' }).props('cards') as LinkSourceCard[]
      expect(entries.map((e) => e.id)).toEqual(['w2'])
      expect(cards.map((c) => c.id)).toEqual(['bot-1', 'agent-1'])
    })

    it('says so when the query matches nothing', async () => {
      const wrapper = await mount()
      await search(wrapper).setValue('zzzz')
      await flushPromises()

      expect(wrapper.findComponent({ name: 'LinksWidgetPicker' }).exists()).toBe(false)
      expect(wrapper.findComponent({ name: 'LinksSourcePicker' }).exists()).toBe(false)
      expect(wrapper.text()).toContain('Nothing matches that.')
    })

    it('explains an account with only one widget instead of blaming the search', async () => {
      widgetEntries.value = []
      const wrapper = await mount()
      await chip(wrapper, 'Widgets').trigger('click')

      expect(wrapper.text()).toContain('No other widgets yet')
    })

    it('explains an empty kind rather than reporting no matches', async () => {
      sourceCards.value = sourceCards.value.filter((c) => c.kind !== 'bot')
      const wrapper = await mount()
      await chip(wrapper, 'Bots').trigger('click')

      expect(wrapper.text()).toContain('No bots yet')
      expect(wrapper.text()).not.toContain('Nothing matches that.')
    })

    it('still blames the search when a kind is filtered AND queried', async () => {
      const wrapper = await mount()
      await chip(wrapper, 'Bots').trigger('click')
      await search(wrapper).setValue('zzzz')
      await flushPromises()

      expect(wrapper.text()).toContain('Nothing matches that.')
    })

    // This mount is what loads the bots and agents stores, so before it resolves EVERY
    // kind looks empty — and the tab was confidently telling people to go create a bot
    // they already owned.
    it('waits for the inventory before declaring a kind empty', async () => {
      let release: (() => void) | undefined
      loadInventory.mockImplementationOnce(() => new Promise<void>((r) => { release = () => r() }))
      sourceCards.value = []

      const wrapper = await mount()
      await chip(wrapper, 'Bots').trigger('click')
      expect(wrapper.text()).not.toContain('No bots yet')
      // …and it doesn't blame the search box the user never touched either.
      expect(wrapper.text()).not.toContain('Nothing matches that.')
      expect(wrapper.find('[aria-busy="true"]').exists()).toBe(true)

      release!()
      await flushPromises()
      expect(wrapper.text()).toContain('No bots yet')
      expect(wrapper.find('[aria-busy="true"]').exists()).toBe(false)
    })

    // The counts are what make "do I even have any agents?" answerable without a click
    // on each filter.
    it('counts what each filter would show', async () => {
      const wrapper = await mount()

      expect(chip(wrapper, 'All').text()).toContain('5')
      expect(chip(wrapper, 'Widgets').text()).toContain('2')
      expect(chip(wrapper, 'Bots').text()).toContain('1')
    })
  })

  describe('widget picks (Links)', () => {
    it('creates a link from this widget when a card is picked, and opens it for editing', async () => {
      const wrapper = await mount()
      wrapper.findComponent({ name: 'LinksWidgetPicker' }).vm.$emit('pick', 'w3')
      await flushPromises()

      expect(createLink).toHaveBeenCalledWith({ sourceWidgetId: 'w1', targetWidgetId: 'w3' })
      expect(wrapper.emitted('edit')).toEqual([['L-new']])
    })
  })

  describe('source picks (staged attachments)', () => {
    it('stages a source pick and shows the rebuild bar', async () => {
      const wrapper = await mount()
      wrapper.findComponent({ name: 'LinksSourcePicker' }).vm.$emit('toggle', {
        kind: 'bot',
        targetId: 'bot-1',
        label: 'Price Alert'
      })
      await wrapper.vm.$nextTick()

      const bar = wrapper.findComponent({ name: 'LinksRebuildBar' })
      expect(bar.exists()).toBe(true)
      expect(bar.props('staged')).toEqual([{ kind: 'bot', targetId: 'bot-1', label: 'Price Alert' }])
    })

    it('unstages on a second toggle of the same source', async () => {
      const wrapper = await mount()
      const picker = wrapper.findComponent({ name: 'LinksSourcePicker' })
      const payload = { kind: 'bot', targetId: 'bot-1', label: 'Price Alert' }
      picker.vm.$emit('toggle', payload)
      await wrapper.vm.$nextTick()
      picker.vm.$emit('toggle', payload)
      await wrapper.vm.$nextTick()

      expect(wrapper.findComponent({ name: 'LinksRebuildBar' }).exists()).toBe(false)
    })

    it('removes a staged item via the rebuild bar', async () => {
      const wrapper = await mount()
      wrapper.findComponent({ name: 'LinksSourcePicker' }).vm.$emit('toggle', {
        kind: 'connection',
        targetId: 'binance',
        label: 'Binance'
      })
      await wrapper.vm.$nextTick()
      wrapper.findComponent({ name: 'LinksRebuildBar' }).vm.$emit('remove', 0)
      await wrapper.vm.$nextTick()

      expect(wrapper.findComponent({ name: 'LinksRebuildBar' }).exists()).toBe(false)
    })

    it('clears staged once the rebuild bar reports a completed rebuild', async () => {
      const wrapper = await mount()
      wrapper.findComponent({ name: 'LinksSourcePicker' }).vm.$emit('toggle', {
        kind: 'agent',
        targetId: 'agent-1',
        label: 'Research'
      })
      await wrapper.vm.$nextTick()
      wrapper.findComponent({ name: 'LinksRebuildBar' }).vm.$emit('rebuilt')
      await wrapper.vm.$nextTick()

      expect(wrapper.findComponent({ name: 'LinksRebuildBar' }).exists()).toBe(false)
    })
  })

  describe('natural-language plans', () => {
    it('creates the planned link with its direction and title, then asks the host to generate', async () => {
      const wrapper = await mount()
      wrapper.findComponent({ name: 'LinksNlComposer' }).vm.$emit('link', {
        action: 'link',
        targetWidgetId: 'w3',
        bidirectional: true,
        title: 'Sync symbol',
        instruction: 'Forward the selected symbol both ways.'
      })
      await flushPromises()

      expect(createLink).toHaveBeenCalledWith({
        sourceWidgetId: 'w1',
        targetWidgetId: 'w3',
        bidirectional: true,
        title: 'Sync symbol'
      })
      expect(wrapper.emitted('autoGenerate')).toEqual([['L-new', 'Forward the selected symbol both ways.']])
      expect(wrapper.emitted('edit')).toBeUndefined()
    })

    it('stages a planned attach with its instruction rather than rebuilding outright', async () => {
      const wrapper = await mount()
      wrapper.findComponent({ name: 'LinksNlComposer' }).vm.$emit('attach', {
        action: 'attach',
        sources: [{ kind: 'bot', id: 'bot-1' }],
        instruction: 'React to the price alert signal.'
      })
      await flushPromises()

      const bar = wrapper.findComponent({ name: 'LinksRebuildBar' })
      expect(bar.props('staged')).toEqual([{ kind: 'bot', targetId: 'bot-1', label: 'Price Alert' }])
      expect(bar.props('instruction')).toBe('React to the price alert signal.')
    })

    it('ignores a planned attach whose sources have since vanished', async () => {
      const wrapper = await mount()
      wrapper.findComponent({ name: 'LinksNlComposer' }).vm.$emit('attach', {
        action: 'attach',
        sources: [{ kind: 'bot', id: 'gone' }],
        instruction: 'React to something that is not there.'
      })
      await flushPromises()

      expect(wrapper.findComponent({ name: 'LinksRebuildBar' }).exists()).toBe(false)
    })
  })

  describe('My wiring', () => {
    it('keeps the intro collapsed until it is asked for', async () => {
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'LinksEmptyArt' }).exists()).toBe(false)
      expect(wrapper.text()).not.toContain('What are Wires?')
      expect(wrapper.find('button[aria-label="What are wires?"]').exists()).toBe(true)

      await wrapper.find('button[aria-label="What are wires?"]').trigger('click')
      expect(wrapper.findComponent({ name: 'LinksEmptyArt' }).exists()).toBe(true)
      expect(wrapper.text()).toContain('What are Wires?')
    })

    it('lists links touching this widget, from either end', async () => {
      linksArr.value = [
        link({ id: 'a', title: 'Outgoing', sourceWidgetId: 'w1', targetWidgetId: 'w2' }),
        link({ id: 'b', title: 'Incoming', sourceWidgetId: 'w3', targetWidgetId: 'w1' }),
        link({ id: 'c', title: 'Elsewhere', sourceWidgetId: 'w2', targetWidgetId: 'w3' })
      ]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Outgoing')
      expect(wrapper.text()).toContain('Incoming')
      expect(wrapper.text()).not.toContain('Elsewhere')
    })

    it.each([
      ['→ Ticker', { sourceWidgetId: 'w1', targetWidgetId: 'w2' }],
      ['← News', { sourceWidgetId: 'w3', targetWidgetId: 'w1' }],
      ['↔ Ticker', { sourceWidgetId: 'w1', targetWidgetId: 'w2', bidirectional: true }]
    ])('shows %s from this widget\'s point of view', async (glyph, shape) => {
      linksArr.value = [link(shape)]
      const wrapper = await mount()

      expect(wrapper.text()).toContain(glyph)
    })

    it('names a vanished endpoint rather than rendering a blank', async () => {
      linksArr.value = [link({ targetWidgetId: 'gone' })]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Unknown widget')
    })

    it('opens a link for editing when its row is clicked', async () => {
      linksArr.value = [link({ id: 'L7', title: 'Sync symbol' })]
      const wrapper = await mount()

      await wrapper.findAll('button').find((b) => b.text().includes('Sync symbol'))!.trigger('click')

      expect(wrapper.emitted('edit')).toEqual([['L7']])
    })

    it('toggles a link without opening it', async () => {
      linksArr.value = [link({ id: 'L7' })]
      const wrapper = await mount()

      wrapper.findAllComponents({ name: 'USwitch' })[0]!.vm.$emit('update:modelValue', false)

      expect(toggleLink).toHaveBeenCalledWith('L7', false)
      expect(wrapper.emitted('edit')).toBeUndefined()
    })

    // A Link owns AI-generated code and a version history, and nothing recovers it —
    // so the X asks first. (An attachment, just below, is only a declaration and stays
    // a single click.)
    it('asks before deleting a link, and deletes it once confirmed', async () => {
      linksArr.value = [link({ id: 'L7' })]
      const wrapper = await mount()

      await wrapper.find('button[aria-label="Delete wire"]').trigger('click')
      expect(removeLink).not.toHaveBeenCalled()

      wrapper.findComponent({ name: 'UiConfirmModal' }).vm.$emit('confirm')
      await flushPromises()

      expect(removeLink).toHaveBeenCalledWith('L7')
    })

    it('keeps the link when the delete confirmation is dismissed', async () => {
      linksArr.value = [link({ id: 'L7' })]
      const wrapper = await mount()

      await wrapper.find('button[aria-label="Delete wire"]').trigger('click')
      wrapper.findComponent({ name: 'UiConfirmModal' }).vm.$emit('update:open', false)
      await flushPromises()

      expect(removeLink).not.toHaveBeenCalled()
    })

    it('lists attachments for this widget alongside links', async () => {
      linksArr.value = [link({ id: 'a', title: 'Outgoing' })]
      attachmentsArr.value = [
        attachment({ id: 'A1', label: 'Price Alert', kind: 'bot' }),
        attachment({ id: 'A2', widgetId: 'other-widget', label: 'Not mine' })
      ]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Outgoing')
      expect(wrapper.text()).toContain('Price Alert')
      expect(wrapper.text()).not.toContain('Not mine')
    })

    it('toggles an attachment', async () => {
      attachmentsArr.value = [attachment({ id: 'A1' })]
      const wrapper = await mount()

      wrapper.findAllComponents({ name: 'USwitch' })[0]!.vm.$emit('update:modelValue', false)

      expect(setAttachmentEnabled).toHaveBeenCalledWith('A1', false)
    })

    it('removes an attachment', async () => {
      attachmentsArr.value = [attachment({ id: 'A1' })]
      const wrapper = await mount()

      await wrapper.find('button[aria-label="Remove"]').trigger('click')

      expect(removeAttachment).toHaveBeenCalledWith('A1')
    })

    it('dims a disabled link but keeps it in the list', async () => {
      linksArr.value = [link({ enabled: false })]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('My link')
      expect(wrapper.html()).toContain('opacity-60')
    })

    // Nothing else in the app calls load() on the attachments store, so the rows sat in
    // IndexedDB while the tab rendered an empty "My wiring" list after every reload.
    it('loads the attachments store on mount', async () => {
      await mount()

      expect(loadAttachments).toHaveBeenCalled()
    })

    it('renders the wiring list above the map, composer, and picker', async () => {
      linksArr.value = [link()]
      const wrapper = await mount()
      const html = wrapper.html()
      const wiringAt = html.indexOf('My wiring')
      const wiredCountAt = html.indexOf('Wired to')
      const addWireAt = html.indexOf('Add wire')

      expect(wiringAt).toBeGreaterThanOrEqual(0)
      expect(wiredCountAt).toBeGreaterThanOrEqual(0)
      expect(addWireAt).toBeGreaterThanOrEqual(0)
      expect(wiringAt).toBeLessThan(wiredCountAt)
      expect(wiringAt).toBeLessThan(addWireAt)
    })

    it('counts everything wired, links and attachments alike', async () => {
      linksArr.value = [link()]
      attachmentsArr.value = [attachment()]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Wired to 2 things')
    })

    it('says so when nothing is wired', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Nothing wired up yet')
    })

    // The radial fell back to three faint placeholder nodes with nothing wired — a
    // ~170px picture of wiring that does not exist, directly above an empty-state card
    // saying the same thing in words. Measured in the real inspector, the two together
    // pushed the picker's search box off the bottom of every panel size tested.
    it('draws no map when there is nothing to draw', async () => {
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'LinksRadialArt' }).exists()).toBe(false)
      expect(wrapper.text()).not.toContain('My wiring')
    })

    it('draws the map once something is wired', async () => {
      linksArr.value = [link()]
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'LinksRadialArt' }).exists()).toBe(true)
    })

    it('hands the map venue logos, square widget peers and neighbour chords', async () => {
      linksArr.value = [
        link({ id: 'L-tick', targetWidgetId: 'w2' }),
        link({ id: 'L-news', targetWidgetId: 'w3' }),
        link({ id: 'L-cross', sourceWidgetId: 'w2', targetWidgetId: 'w3', bidirectional: true })
      ]
      attachmentsArr.value = [attachment({ kind: 'connection', targetId: 'binance', label: 'Binance' })]
      const wrapper = await mount()
      await flushPromises()

      const art = wrapper.findComponent({ name: 'LinksRadialArt' })
      const nodes = art.props('nodes') as { id: string, kind: string, widgetId?: string, logoUrl?: string }[]
      const edges = art.props('edges') as { from: string, to: string }[]

      expect(nodes.find((n) => n.kind === 'widget' && n.widgetId === 'w2')).toBeTruthy()
      expect(nodes.find((n) => n.kind === 'connection')?.logoUrl).toBe('/binance.svg')
      expect(edges.some((e) => e.from === 'L-tick' && e.to === 'L-news')).toBe(true)
    })

    // The caption counts every row; the map above it draws only the enabled ones. Left
    // unsaid, switching one off reads as the count being wrong rather than as the pause
    // the user just asked for.
    it('accounts for the rows the map above it is not drawing', async () => {
      linksArr.value = [link({ id: 'on' }), link({ id: 'off', enabled: false })]
      attachmentsArr.value = [attachment({ id: 'A1', enabled: false })]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Wired to 3 things')
      expect(wrapper.text()).toContain('2 paused')
    })

    it('says nothing about pausing when everything is live', async () => {
      linksArr.value = [link()]
      const wrapper = await mount()

      expect(wrapper.text()).not.toContain('paused')
    })

    // A Link with no version carries no code, so it routes nothing. It used to render
    // exactly like a working one — same title, same arrow, switch on — so the only way
    // to discover it was dead was to wonder why the wiring never fired.
    it('flags a link that was never described', async () => {
      linksArr.value = [link({ id: 'L1', title: 'Half-made', versions: [] })]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Needs setup')
    })

    it('does not flag a link that has code', async () => {
      linksArr.value = [link()]
      const wrapper = await mount()

      expect(wrapper.text()).not.toContain('Needs setup')
    })

    // "Is this wire doing anything?" answered by looking: the row says what the wire
    // last carried and how long ago, live, without opening the editor.
    it('shows what a wire last carried', async () => {
      linksArr.value = [link()]
      const wrapper = await mount()
      expect(wrapper.find('.wire-activity').exists()).toBe(false)

      useWidgetBus().emitFromLink('L1', 'B', 'symbol', 'BTC')
      await flushPromises()

      const chipEl = wrapper.find('.wire-activity')
      expect(chipEl.text()).toContain('symbol')
      expect(chipEl.text()).toContain('now')
      expect(chipEl.attributes('title')).toContain('into Ticker')
    })

    // Two attachments can carry the same name (a bot and a connection both called
    // "Binance"); the row used to be a bare label with no way to tell them apart.
    it('names the kind of each attachment', async () => {
      attachmentsArr.value = [attachment({ id: 'A1', kind: 'bot', targetId: 'bot-1', label: 'Price Alert' })]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Bot')
    })
  })

  // A widget box is often only ~380px of usable panel and the illustrations are ~170px
  // each, so on a short panel they cost the entire fold. `.widget-panel` is an
  // inline-size container and can't answer a height query, hence the observer.
  describe('short panels drop the decoration', () => {
    function observeWith(height: number) {
      let fire: ((entries: unknown[]) => void) | undefined
      vi.stubGlobal('ResizeObserver', class {
        constructor(cb: (entries: unknown[]) => void) { fire = cb }
        observe() { fire?.([{ contentRect: { height } }]) }
        disconnect() {}
      })
    }

    afterEach(() => vi.unstubAllGlobals())

    async function openIntro(wrapper: Awaited<ReturnType<typeof mount>>) {
      const help = wrapper.find('button[aria-label="What are wires?"]')
      if (help.exists()) await help.trigger('click')
    }

    it('keeps the empty-state illustration when the panel is tall and the intro is open', async () => {
      observeWith(900)
      const wrapper = await mount()
      await openIntro(wrapper)
      await flushPromises()

      expect(wrapper.findComponent({ name: 'LinksEmptyArt' }).exists()).toBe(true)
    })

    it('drops the illustration, but never the words, when the panel is short', async () => {
      observeWith(300)
      const wrapper = await mount()
      await openIntro(wrapper)
      await flushPromises()

      expect(wrapper.findComponent({ name: 'LinksEmptyArt' }).exists()).toBe(false)
      expect(wrapper.text()).toContain('What are Wires?')
    })

    it('drops the radial map on a short panel too', async () => {
      observeWith(300)
      linksArr.value = [link()]
      const wrapper = await mount()
      await flushPromises()

      expect(wrapper.findComponent({ name: 'LinksRadialArt' }).exists()).toBe(false)
      // The wiring it stands for is still listed — only the picture goes.
      expect(wrapper.text()).toContain('My link')
    })
  })

  // The stored label is a SNAPSHOT (attachmentDb) so a deleted bot still renders
  // something. That also means a rename never reached it: the live inventory name has
  // to win while the target exists, and the row has to say when it no longer does.
  describe('attachment labels', () => {
    it('shows the inventory\'s current name over a stale snapshot, and heals the row', async () => {
      attachmentsArr.value = [attachment({ id: 'A1', kind: 'bot', targetId: 'bot-1', label: 'Old name' })]
      const wrapper = await mount()
      await flushPromises()

      expect(wrapper.text()).toContain('Price Alert')
      expect(wrapper.text()).not.toContain('Old name')
      expect(refreshLabel).toHaveBeenCalledWith('A1', 'Price Alert')
    })

    it('flags an attachment whose bot has been deleted', async () => {
      attachmentsArr.value = [attachment({ id: 'A1', kind: 'bot', targetId: 'gone', label: 'Retired bot' })]
      const wrapper = await mount()
      await flushPromises()

      expect(wrapper.text()).toContain('Retired bot')
      expect(wrapper.text()).toContain('Deleted')
      expect(refreshLabel).not.toHaveBeenCalled()
    })

    // A connection card always exists (the catalog is static), so an unresolved one
    // means the catalog has not been read yet — never that the venue was deleted.
    it('never calls a connection deleted', async () => {
      attachmentsArr.value = [attachment({ kind: 'connection', targetId: 'not-in-catalog', label: 'Some venue' })]
      const wrapper = await mount()
      await flushPromises()

      expect(wrapper.text()).toContain('Some venue')
      expect(wrapper.text()).not.toContain('Deleted')
    })
  })

  // Both stores upsert (a Link on the widget pair, an Attachment on kind+target), so a
  // second pick reopens/refreshes the first. The badge is what makes that predictable.
  describe('already-wired marks', () => {
    it('marks widgets this one is already linked to, from either end', async () => {
      linksArr.value = [
        link({ id: 'a', sourceWidgetId: 'w1', targetWidgetId: 'w2' }),
        link({ id: 'b', sourceWidgetId: 'w3', targetWidgetId: 'w1' })
      ]
      const wrapper = await mount()

      const linkedIds = wrapper.findComponent({ name: 'LinksWidgetPicker' }).props('linkedIds') as string[]
      expect(linkedIds.sort()).toEqual(['w2', 'w3'])
    })

    it('marks sources this widget is already attached to', async () => {
      attachmentsArr.value = [attachment({ kind: 'bot', targetId: 'bot-1' })]
      const wrapper = await mount()

      const keys = wrapper.findComponent({ name: 'LinksSourcePicker' }).props('attachedKeys') as string[]
      expect(keys).toEqual(['bot:bot-1'])
    })
  })
})

describe('LinksTabList — connections the widget actually uses', () => {
  // A widget that pulls Binance candles IS wired to Binance, whether or not anyone
  // declared it through the picker. The tab used to insist nothing was wired while
  // the header's connections popover named the venue right above it.
  it('lists a venue the widget calls instead of claiming nothing is wired', async () => {
    venueUsage.value = [{ venueId: 'binance' }]
    const wrapper = await mount()
    await flushPromises()

    expect(wrapper.text()).not.toContain('Nothing wired yet')
    expect(wrapper.text()).toContain('Binance')
    expect(wrapper.text()).toContain('In use')
  })

  it('seeds the venue list from the widget head on mount', async () => {
    // Otherwise the tab is only right for a widget that happens to be mounted and
    // has already re-issued a request.
    await mount()
    expect(hydrateVenues).toHaveBeenCalledWith('w1')
  })

  it('offers no remove or toggle for one, because it is an observation', async () => {
    // A delete button would promise something it cannot deliver: the next request
    // records the venue straight back.
    venueUsage.value = [{ venueId: 'binance' }]
    const wrapper = await mount()
    await flushPromises()

    const row = wrapper.findAll('.wiring-row').find((r) => r.text().includes('Binance'))!
    expect(row.exists()).toBe(true)
    expect(row.findAll('button')).toHaveLength(0)
    expect(row.findComponent({ name: 'USwitch' }).exists()).toBe(false)
  })

  it('renders once when the venue is also an explicit attachment', async () => {
    venueUsage.value = [{ venueId: 'binance' }]
    attachmentsArr.value = [{
      id: 'A1', widgetId: 'w1', kind: 'connection', targetId: 'binance',
      label: 'Binance', enabled: true, createdAt: 1
    } as WidgetAttachment]
    const wrapper = await mount()
    await flushPromises()

    const rows = wrapper.findAll('.wiring-row').filter((r) => r.text().includes('Binance'))
    expect(rows).toHaveLength(1)
    // The attachment is the richer row, so it is the one that survives.
    expect(rows[0]!.text()).not.toContain('In use')
  })

  it('counts a used venue toward the wiring total', async () => {
    venueUsage.value = [{ venueId: 'binance' }]
    const wrapper = await mount()
    await flushPromises()
    expect(wrapper.text()).toContain('Wired to 1')
  })

  it('marks a used venue as already wired in the picker', async () => {
    venueUsage.value = [{ venueId: 'binance' }]
    const wrapper = await mount()
    await flushPromises()

    const keys = wrapper.findComponent({ name: 'LinksSourcePicker' }).props('attachedKeys') as string[]
    expect(keys).toContain('connection:binance')
  })

  it('dedupes a venue recorded more than once', async () => {
    venueUsage.value = [{ venueId: 'binance' }, { venueId: 'binance' }]
    const wrapper = await mount()
    await flushPromises()
    expect(wrapper.findAll('.wiring-row').filter((r) => r.text().includes('Binance'))).toHaveLength(1)
  })

  // The runtime only records a venue once the widget has actually issued a request, so
  // a widget nobody has let run reported nothing. The code names it either way.
  it('lists a venue the version\'s code names before it has ever run', async () => {
    const wrapper = await mount({ versionCode: "ctx.data.history({ provider: 'binance', symbol: 'BTCUSDT' })" })
    await flushPromises()
    expect(wrapper.text()).toContain('Binance')
  })
})

// PUBLIC APIS. ctx.data.http() needs no venue, no key and no connection row, so a
// widget whose whole job is reading an open endpoint had NOTHING to show here: no
// runtime usage, no attachment, no catalog entry. The tab said "nothing wired up yet"
// about a widget that is nothing but wiring.
describe('LinksTabList — public APIs the code reads', () => {
  const HTTP_CODE = "const r = await ctx.data.http({ url: 'https://api.frankfurter.app/latest' })"

  it('lists the host as a wire of its own', async () => {
    const wrapper = await mount({ versionCode: HTTP_CODE })
    await flushPromises()

    expect(wrapper.text()).not.toContain('Nothing wired up yet')
    expect(wrapper.text()).toContain('api.frankfurter.app')
    expect(wrapper.text()).toContain('Public API')
  })

  it('counts it toward the wiring total', async () => {
    const wrapper = await mount({ versionCode: HTTP_CODE })
    await flushPromises()
    expect(wrapper.text()).toContain('Wired to 1')
  })

  // Read-only for the same reason a used venue is, and one more: there is nothing to
  // revoke. No key, no account — the wire IS the URL in the code.
  it('offers no toggle or remove for it', async () => {
    const wrapper = await mount({ versionCode: HTTP_CODE })
    await flushPromises()

    const row = wrapper.findAll('.wiring-row').find((r) => r.text().includes('api.frankfurter.app'))!
    expect(row.exists()).toBe(true)
    expect(row.findAll('button')).toHaveLength(0)
    expect(row.findComponent({ name: 'USwitch' }).exists()).toBe(false)
  })

  // The wiring of v4 and the wiring of v9 are different facts. The tab is handed the
  // SELECTED version's source, so moving the rail's reading head re-answers it.
  it('re-answers when the selected version changes', async () => {
    const wrapper = await mount({ versionCode: HTTP_CODE })
    await flushPromises()
    expect(wrapper.text()).toContain('api.frankfurter.app')

    await wrapper.setProps({ versionCode: "await ctx.data.http({ url: 'https://api.open-meteo.com/v1/forecast' })" })
    await flushPromises()
    expect(wrapper.text()).not.toContain('api.frankfurter.app')
    expect(wrapper.text()).toContain('api.open-meteo.com')
  })

  it('says nothing for a widget with no code yet', async () => {
    const wrapper = await mount()
    await flushPromises()
    expect(wrapper.text()).toContain('Nothing wired up yet')
  })
})
