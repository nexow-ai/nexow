// The link card under a chat message. The promises here:
//
// - a link that unfurls to something renders the shared post link card, on its own surface;
// - a link that unfurls to nothing (signed out, blocked, no og: tags) renders NO card — the raw
//   link in the message text stays the only affordance;
// - the thread is told to re-measure (media-load) only when a card actually appeared;
// - the unfurl itself (auth/SSRF gate, per-session cache, in-flight dedupe) belongs to
//   useSitePreview and is not re-tested here.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import ChatLinkCard from '~/components/community/ChatLinkCard.vue'
import type { SiteSnapshot } from '~/composables/library/useSitePreview'

const cache = reactive<Record<string, SiteSnapshot | null>>({})
const resolveSite = vi.fn(async (url: string) => cache[url] ?? null)

mockNuxtImport('useSitePreview', () => () => ({
  snapshotFor: (url: string) => cache[url],
  isResolving: () => false,
  resolveSite
}))

const PostLinkCardStub = {
  name: 'CommunityPostLinkCard',
  props: ['artifact'],
  template: '<div data-testid="post-link-card">{{ artifact.title }}</div>'
}

// Resolution fills the cache, as the real composable does.
function resolvesTo(url: string, snapshot: SiteSnapshot | null) {
  resolveSite.mockImplementationOnce(async (u: string) => {
    cache[u] = snapshot
    return snapshot
  })
}

async function mountCard(url: string) {
  const wrapper = await mountSuspended(ChatLinkCard, {
    props: { url },
    global: { stubs: { CommunityPostLinkCard: PostLinkCardStub } }
  })
  await flushPromises()
  return wrapper
}

// The card resolves when it scrolls near the viewport; here it is always near.
class NearViewport {
  constructor(private cb: (entries: Array<{ isIntersecting: boolean }>) => void) {}
  observe() { this.cb([{ isIntersecting: true }]) }
  disconnect() {}
}

describe('ChatLinkCard', () => {
  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', NearViewport)
    resolveSite.mockClear()
    for (const k of Object.keys(cache)) delete cache[k]
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders the link card once the link unfurls, and asks the thread to re-measure', async () => {
    resolvesTo('https://a.example/x', { url: 'https://a.example/x', title: 'A page', description: 'About it' })
    const wrapper = await mountCard('https://a.example/x')

    expect(wrapper.find('[data-testid="chat-link-card"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('A page')
    expect(wrapper.emitted('media-load')).toHaveLength(1)
  })

  it('renders nothing when the link unfurls to nothing', async () => {
    resolvesTo('https://b.example/x', { url: 'https://b.example/x' })
    const wrapper = await mountCard('https://b.example/x')

    expect(wrapper.find('[data-testid="chat-link-card"]').exists()).toBe(false)
    expect(wrapper.emitted('media-load')).toBeUndefined()
  })

  it('renders nothing when the unfurl fails', async () => {
    resolvesTo('https://c.example/x', null)
    const wrapper = await mountCard('https://c.example/x')

    expect(wrapper.find('[data-testid="chat-link-card"]').exists()).toBe(false)
    expect(wrapper.emitted('media-load')).toBeUndefined()
  })
})
