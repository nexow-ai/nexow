// The Links tab hub: mode switching (Widgets vs Sources), delegating picks to the
// right store action, and the merged "My wiring" list (Links + Attachments). The
// child pickers (LinksWidgetPicker/LinksSourcePicker/LinksRebuildBar/LinksRadialArt)
// are stubbed — their own behavior is covered by their dedicated test files; this
// file is about LinksTabList's OWN orchestration:
//
//   * DIRECTION IS RELATIVE. The same stored link renders "→" on the source
//     widget and "←" on the target. A glyph derived from the row instead of from
//     `widgetId` would tell one of the two widgets the data flows the wrong way.
//   * THE LIST IS SCOPED. A screen's links all live in one store; showing a link
//     between two OTHER widgets on this widget's tab would invite deleting it.
//   * WIDGETS AND SOURCES ARE TWO MECHANISMS. Picking a widget creates a Link
//     immediately; picking a source only STAGES it until Rebuild fires.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import LinksTabList from '~/components/links/LinksTabList.vue'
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
vi.mock('~/composables/links/useLinkableWidgets', () => ({
  useLinkableWidgets: () => ({
    titleFor: (id: string) => ({ w2: 'Ticker', w3: 'News' } as Record<string, string>)[id]
  })
}))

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
  LinksWidgetPicker: true,
  LinksSourcePicker: true,
  LinksRebuildBar: true
}

function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(LinksTabList, {
    props: { widgetId: 'w1', ...props },
    global: { stubs: STUBS }
  })
}

async function switchToSources(wrapper: Awaited<ReturnType<typeof mount>>) {
  const tabs = wrapper.findAll('button.mode-tab')
  await tabs[1]!.trigger('click')
}

beforeEach(() => {
  linksArr.value = []
  attachmentsArr.value = []
  vi.clearAllMocks()
})

describe('LinksTabList', () => {
  describe('mode switching', () => {
    it('defaults to the Widgets picker', async () => {
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'LinksWidgetPicker' }).exists()).toBe(true)
      expect(wrapper.findComponent({ name: 'LinksSourcePicker' }).exists()).toBe(false)
    })

    it('switches to the Sources picker', async () => {
      const wrapper = await mount()
      await switchToSources(wrapper)

      expect(wrapper.findComponent({ name: 'LinksSourcePicker' }).exists()).toBe(true)
      expect(wrapper.findComponent({ name: 'LinksWidgetPicker' }).exists()).toBe(false)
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
      await switchToSources(wrapper)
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
      await switchToSources(wrapper)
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
      await switchToSources(wrapper)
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
      await switchToSources(wrapper)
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
