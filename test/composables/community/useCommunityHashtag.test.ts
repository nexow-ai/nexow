// @vitest-environment node
//
// useCommunityHashtag: clicking a #tag anywhere — a post body, a comment three
// levels deep, a public profile page — must land on the Community feed filtered
// to that tag, without threading an emit chain up to the panel.
//
// The normalisation is what keeps that reliable: the same tag arrives as `#vue`
// from a rendered token and as `vue` from a deep link, and both have to select
// the SAME feed. The routing half is the other half of the contract: state is
// app-level (useState survives SPA navigation), so off the dashboard the intent
// is stored first and the navigation home is what makes the panel consume it —
// and on the dashboard there must be no navigation at all.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref, type Ref } from 'vue'

const store = new Map<string, Ref<unknown>>()
vi.mock('#app/composables/state', () => ({
  useState: <T>(key: string, init: () => T) => {
    if (!store.has(key)) store.set(key, ref(init()) as Ref<unknown>)
    return store.get(key)!
  }
}))

const navigateTo = vi.fn((_to: string) => Promise.resolve())
const currentPath = { value: '/' }
vi.mock('#app/composables/router', () => ({
  navigateTo: (to: string) => navigateTo(to),
  useRoute: () => ({ get path() { return currentPath.value } })
}))

const communityOpen = ref(false)
vi.mock('~/composables/ui-chrome/useCommunity', () => ({
  useCommunity: () => ({ communityOpen })
}))

async function hashtag() {
  const { useCommunityHashtag } = await import('~/composables/community/useCommunityHashtag')
  return useCommunityHashtag()
}

describe('useCommunityHashtag', () => {
  beforeEach(() => {
    store.clear()
    navigateTo.mockClear()
    communityOpen.value = false
    currentPath.value = '/'
  })

  it('normalises the tag so a rendered token and a raw handle select the same feed', async () => {
    const api = await hashtag()

    api.openTag('#trading')
    expect(api.activeTag.value).toBe('trading')

    api.openTag('  trading  ')
    expect(api.activeTag.value).toBe('trading')
  })

  it('opens the Community panel on the tag', async () => {
    const api = await hashtag()

    api.openTag('#vue')

    expect(communityOpen.value).toBe(true)
    expect(api.activeTag.value).toBe('vue')
  })

  it('ignores a tag with nothing in it', async () => {
    const api = await hashtag()

    api.openTag('#')
    api.openTag('   ')
    api.openTag('')

    expect(api.activeTag.value).toBeNull()
    expect(communityOpen.value).toBe(false)
    expect(navigateTo).not.toHaveBeenCalled()
  })

  it('stays put on the dashboard — the panel is already there', async () => {
    const api = await hashtag()

    api.openTag('#vue')

    expect(navigateTo).not.toHaveBeenCalled()
    expect(api.activeTag.value).toBe('vue')
  })

  it('goes home from a public page, with the intent already stored for the panel to consume', async () => {
    currentPath.value = '/p/abc123'
    const api = await hashtag()

    api.openTag('#vue')

    expect(navigateTo).toHaveBeenCalledWith('/')
    // The tag is set BEFORE navigating: useState survives the SPA hop, and the
    // panel on the dashboard reads it on arrival.
    expect(api.activeTag.value).toBe('vue')
    expect(communityOpen.value).toBe(true)
  })

  it('clearTag drops the filter', async () => {
    const api = await hashtag()
    api.openTag('#vue')

    api.clearTag()

    expect(api.activeTag.value).toBeNull()
  })

  it('shares one active tag across every node that can raise or clear it', async () => {
    const deepToken = await hashtag()
    const panel = await hashtag()

    deepToken.openTag('#macro')
    expect(panel.activeTag.value).toBe('macro')

    panel.clearTag()
    expect(deepToken.activeTag.value).toBeNull()
  })
})
