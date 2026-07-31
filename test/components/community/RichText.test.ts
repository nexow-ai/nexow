// CommunityRichText — the fragment that turns a post/comment body into linked
// @mentions and clickable #hashtags. Three promises worth guarding: the plain
// text between tokens survives verbatim, a mention is a REAL <a href> so
// cmd-click still opens a tab (the in-app peek only takes over an unmodified
// click), and a hashtag click never bubbles into the card it sits on.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import RichText from '~/components/community/RichText.vue'

const { openTagMock, openProfileMock } = vi.hoisted(() => ({
  openTagMock: vi.fn((_tag: string) => {}),
  openProfileMock: vi.fn((_handle: string) => {})
}))

mockNuxtImport('useCommunityHashtag', () => () => ({
  activeTag: ref<string | null>(null),
  openTag: openTagMock,
  clearTag: vi.fn()
}))

mockNuxtImport('useCommunity', () => () => ({
  openCommunityProfile: openProfileMock
}))

const mount = (body: string) => mountSuspended(RichText, { props: { body } })

// This component is a FRAGMENT, so wrapper.text() trims each root node and
// joins them — which would hide exactly the spacing this first test is about.
// Read the host element's raw textContent instead.
const raw = (wrapper: VueWrapper) => wrapper.element.textContent ?? ''

beforeEach(() => {
  vi.clearAllMocks()
})

describe('CommunityRichText', () => {
  it('keeps the plain prose between tokens exactly as written', async () => {
    const wrapper = await mount('hey @ada, look at #nexow — it ships!')
    expect(raw(wrapper)).toBe('hey @ada, look at #nexow — it ships!')
  })

  it('renders a mention as a real link to the public profile', async () => {
    const wrapper = await mount('ping @ada please')
    const link = wrapper.find('a')
    expect(link.exists()).toBe(true)
    expect(link.attributes('href')).toBe('/ada')
    expect(link.text()).toBe('@ada')
  })

  it('routes a plain mention click through the in-app profile opener', async () => {
    const wrapper = await mount('ping @ada')
    await wrapper.find('a').trigger('click')
    expect(openProfileMock).toHaveBeenCalledWith('@ada')
  })

  it('leaves a modified click to the browser so cmd-click still opens a tab', async () => {
    const wrapper = await mount('ping @ada')
    await wrapper.find('a').trigger('click', { metaKey: true })
    expect(openProfileMock).not.toHaveBeenCalled()
  })

  it('opens the tag feed from a hashtag button', async () => {
    const wrapper = await mount('shipping #nexow today')
    const button = wrapper.find('button')
    expect(button.text()).toBe('#nexow')
    await button.trigger('click')
    expect(openTagMock).toHaveBeenCalledWith('#nexow')
  })

  it('does not let a token click reach the card behind it', async () => {
    // Both the mention and the hashtag stop propagation: the post card's own
    // click opens the permalink, and following a tag must not do that too.
    const wrapper = await mount('@ada #nexow')
    const onParent = vi.fn()
    wrapper.element.parentElement?.addEventListener('click', onParent)
    await wrapper.find('a').trigger('click')
    await wrapper.find('button').trigger('click')
    expect(onParent).not.toHaveBeenCalled()
  })

  it('renders several tokens of both kinds in source order', async () => {
    const wrapper = await mount('@ada and @grace on #vue and #nuxt')
    expect(wrapper.findAll('a').map((a) => a.text())).toEqual(['@ada', '@grace'])
    expect(wrapper.findAll('button').map((b) => b.text())).toEqual(['#vue', '#nuxt'])
  })

  it('leaves a body with no tokens as one run of text', async () => {
    const wrapper = await mount('just words, an email-ish thing and nothing else')
    expect(wrapper.findAll('a')).toHaveLength(0)
    expect(wrapper.findAll('button')).toHaveLength(0)
    expect(wrapper.text()).toContain('just words')
  })

  it('re-tokenizes when the body changes', async () => {
    const wrapper = await mount('nothing here')
    expect(wrapper.findAll('a')).toHaveLength(0)
    await wrapper.setProps({ body: 'now @ada is here' })
    expect(wrapper.findAll('a')).toHaveLength(1)
    expect(wrapper.find('a').attributes('href')).toBe('/ada')
  })
})
