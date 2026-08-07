// CommunityShareMenu — the standalone share trigger. It is a thin shell, and
// the two things a shell like this still gets wrong are worth pinning: the
// payload must be read at SELECT time (the items live in a computed, so a stale
// closure would share yesterday's URL), and an icon-only button must still be
// announced — a square button with no label and no aria-label is an unlabelled
// control on every post card in the feed.
//
// The dropdown's own popup behaviour belongs to Nuxt UI; it is stubbed here so
// the item list can be read directly.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent, h, type PropType } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import ShareMenu from '~/components/community/ShareMenu.vue'
import type { ShareMenuItem } from '~/composables/community/useShareMenu'

const DropdownStub = defineComponent({
  name: 'UDropdownMenu',
  props: {
    items: { type: Array as PropType<ShareMenuItem[]>, default: () => [] }
  },
  setup(props, { slots }) {
    return () =>
      h('div', [
        h('div', { class: 'trigger' }, slots.default?.()),
        h(
          'ul',
          { class: 'items' },
          props.items.map((item) =>
            h('li', [h('button', { 'data-share': item.label, onClick: item.onSelect }, item.label)])
          )
        )
      ])
  }
})

const stubs = { UDropdownMenu: DropdownStub }

function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(ShareMenu, {
    props: { url: 'https://nexow.ai/p/post-1', ...props },
    global: { stubs }
  })
}

const labels = (wrapper: VueWrapper) =>
  wrapper.findAll('.items button').map((b) => b.attributes('data-share'))

const openMock = vi.fn((_url: string, _target?: string, _features?: string) => null)
const writeTextMock = vi.fn(async (_text: string) => {})

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('open', openMock)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: writeTextMock }
  })
  // happy-dom has no navigator.share; keep it absent unless a test adds one.
  Reflect.deleteProperty(navigator, 'share')
})

describe('CommunityShareMenu', () => {
  it('renders an announced icon-only trigger by default', async () => {
    const wrapper = await mount()
    const trigger = wrapper.find('.trigger button')
    expect(trigger.exists()).toBe(true)
    expect(trigger.attributes('aria-label')).toBe('Share')
    expect(trigger.text()).toBe('')
  })

  it('uses the given label for both the caption and the accessible name', async () => {
    const wrapper = await mount({ label: 'Share post' })
    const trigger = wrapper.find('.trigger button')
    expect(trigger.text()).toContain('Share post')
    expect(trigger.attributes('aria-label')).toBe('Share post')
  })

  it('lets a caller replace the trigger entirely', async () => {
    const wrapper = await mountSuspended(ShareMenu, {
      props: { url: 'https://nexow.ai/p/post-1' },
      slots: { default: '<span class="custom">Send</span>' },
      global: { stubs }
    })
    expect(wrapper.find('.custom').exists()).toBe(true)
    expect(wrapper.find('.trigger button').exists()).toBe(false)
  })

  it('offers every web target plus email and copy link', async () => {
    const wrapper = await mount()
    expect(labels(wrapper)).toEqual([
      'WhatsApp', 'Telegram', 'X', 'Facebook', 'LinkedIn', 'Reddit', 'Email', 'Copy link'
    ])
  })

  it('leads with the OS sheet only where the browser has one', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: vi.fn() })
    const wrapper = await mount()
    expect(labels(wrapper)[0]).toBe('Share via…')
  })

  it('opens a web target in a new tab with the shared url', async () => {
    const wrapper = await mount({ text: 'Look at this' })
    await wrapper.find('[data-share="Telegram"]').trigger('click')
    expect(openMock).toHaveBeenCalledTimes(1)
    const href = openMock.mock.calls[0]![0]
    expect(href).toContain('t.me/share/url')
    expect(href).toContain(encodeURIComponent('https://nexow.ai/p/post-1'))
    expect(href).toContain(encodeURIComponent('Look at this'))
    expect(openMock.mock.calls[0]![1]).toBe('_blank')
  })

  it('carries the title into the targets that take a subject', async () => {
    const wrapper = await mount({ title: 'Post by Ada on Nexow' })
    await wrapper.find('[data-share="Reddit"]').trigger('click')
    expect(openMock.mock.calls[0]![0]).toContain(encodeURIComponent('Post by Ada on Nexow'))
  })

  it('copies the link to the clipboard from the copy row', async () => {
    const wrapper = await mount()
    await wrapper.find('[data-share="Copy link"]').trigger('click')
    expect(writeTextMock).toHaveBeenCalledWith('https://nexow.ai/p/post-1')
  })

  it('shares the current url, not the one it was built with', async () => {
    // The payload is a getter for exactly this reason: a card whose permalink
    // changes (edit, re-key) must not keep sharing the old one.
    const wrapper = await mount()
    await wrapper.setProps({ url: 'https://nexow.ai/p/post-2' })
    await wrapper.find('[data-share="Copy link"]').trigger('click')
    expect(writeTextMock).toHaveBeenCalledWith('https://nexow.ai/p/post-2')
  })

  it('prepends caller-supplied extra rows ahead of the external targets', async () => {
    const onSelect = vi.fn()
    const wrapper = await mount({ extraItems: [{ label: 'Post to Community', icon: 'i-lucide-megaphone', onSelect }] })

    expect(labels(wrapper)).toEqual([
      'Post to Community', 'WhatsApp', 'Telegram', 'X', 'Facebook', 'LinkedIn', 'Reddit', 'Email', 'Copy link'
    ])
    await wrapper.find('[data-share="Post to Community"]').trigger('click')
    expect(onSelect).toHaveBeenCalledTimes(1)
    // An extra row is a caller-owned action, not a share target — it must
    // never also fire window.open() or the clipboard write.
    expect(openMock).not.toHaveBeenCalled()
    expect(writeTextMock).not.toHaveBeenCalled()
  })

  it('has no extra rows by default', async () => {
    const wrapper = await mount()
    expect(labels(wrapper)).not.toContain('Post to Community')
  })
})
