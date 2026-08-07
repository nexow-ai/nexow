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

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import LinksTabList from '~/components/links/LinksTabList.vue'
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

vi.mock('~/composables/links/useLinks', () => ({
  useLinks: () => ({ links: linksArr, create: createLink, remove: removeLink, toggle: toggleLink })
}))
vi.mock('~/composables/links/useWidgetAttachments', () => ({
  useWidgetAttachments: () => ({
    attachments: attachmentsArr,
    remove: removeAttachment,
    setEnabled: setAttachmentEnabled
  })
}))

const widgetEntries = ref<LinkableWidgetEntry[]>([])
const sourceCards = ref<LinkSourceCard[]>([])
const loadInventory = vi.fn(async () => {})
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

function link(over: Partial<Link> = {}): Link {
  return {
    id: 'L1',
    title: 'My link',
    sourceWidgetId: 'w1',
    targetWidgetId: 'w2',
    bidirectional: false,
    enabled: true,
    versions: [],
    activeVersionId: null,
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

const chip = (wrapper: Awaited<ReturnType<typeof mount>>, label: string) =>
  wrapper.findAll('button.filter-chip').find((b) => b.text() === label)!

beforeEach(() => {
  linksArr.value = []
  attachmentsArr.value = []
  widgetEntries.value = [widget(), widget({ id: 'w3', title: 'News', scope: 'workspace' })]
  sourceCards.value = [
    { kind: 'connection', id: 'binance', label: 'Binance', status: 'keyless', icon: 'i-lucide-plug' },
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
      await wrapper.find('input').setValue('r')
      await flushPromises()

      const entries = wrapper.findComponent({ name: 'LinksWidgetPicker' }).props('entries') as LinkableWidgetEntry[]
      const cards = wrapper.findComponent({ name: 'LinksSourcePicker' }).props('cards') as LinkSourceCard[]
      expect(entries.map((e) => e.id)).toEqual(['w2'])
      expect(cards.map((c) => c.id)).toEqual(['bot-1', 'agent-1'])
    })

    it('says so when the query matches nothing', async () => {
      const wrapper = await mount()
      await wrapper.find('input').setValue('zzzz')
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
      await wrapper.find('input').setValue('zzzz')
      await flushPromises()

      expect(wrapper.text()).toContain('Nothing matches that.')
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
    it('shows the empty state when there are no links or attachments', async () => {
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'LinksEmptyArt' }).exists()).toBe(true)
      expect(wrapper.text()).toContain('What are Links?')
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

    it('deletes a link', async () => {
      linksArr.value = [link({ id: 'L7' })]
      const wrapper = await mount()

      await wrapper.find('button[aria-label="Delete link"]').trigger('click')

      expect(removeLink).toHaveBeenCalledWith('L7')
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
  })
})
