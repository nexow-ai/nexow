// CommunityYouHero — the own-profile header on the You tab. Two jobs:
//
//   state the public-facing facts honestly (name, handle, bio, and the three
//   social counts, each counted from the right side of the follow graph — a
//   swapped column here silently shows followers as following), and
//
//   collapse into a single identity row as the feed scrolls without ever taking
//   the identity or the controls away.
//
// The relations modal is another component's job and is stubbed.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import YouHero from '~/components/community/YouHero.vue'

interface TestProfile {
  id: string
  username: string | null
  display_name: string | null
  description: string | null
  avatar_url: string | null
  banner_url: string | null
  country_code: string | null
  accent_color: string | null
}

// Module scope, not vi.hoisted: `ref` does not exist before the imports run,
// and the mock factories only read these when the component calls them.
const profile = ref<TestProfile | null>(null)
const counts = { posts: 0, followers: 0, following: 0 }
const failCounts = { value: false }

mockNuxtImport('useAuth', () => () => ({ profile }))

mockNuxtImport('useSupabaseClient', () => () => ({
  from: (table: string) => ({
    select: () => ({
      eq: (column: string) => {
        if (failCounts.value) throw new Error('offline')
        // profile_posts counts by author; profile_follows is the SAME table for
        // both directions and only the column tells them apart.
        const count =
          table === 'profile_posts'
            ? counts.posts
            : column === 'following_id'
              ? counts.followers
              : counts.following
        return Promise.resolve({ count, error: null })
      }
    })
  })
}))

const stubs = { AccountProfileRelationsModal: true }

function person(over: Partial<TestProfile> = {}): TestProfile {
  return {
    id: 'uid-1',
    username: 'ada',
    display_name: 'Ada Lovelace',
    description: 'Writing notes on the Analytical Engine.',
    avatar_url: null,
    banner_url: null,
    country_code: 'GB',
    accent_color: null,
    ...over
  }
}

async function mount(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  const wrapper = (await mountSuspended(YouHero, { props, global: { stubs } })) as VueWrapper
  // The counts land one microtask after the immediate watch fires.
  for (let i = 0; i < 4; i++) {
    await wrapper.vm.$nextTick()
    await Promise.resolve()
  }
  return wrapper
}

const statButtons = (wrapper: VueWrapper) =>
  wrapper.findAll('button').filter((b) => /follower|following/i.test(b.text()))

beforeEach(() => {
  profile.value = person()
  counts.posts = 0
  counts.followers = 0
  counts.following = 0
  failCounts.value = false
  vi.clearAllMocks()
})

describe('CommunityYouHero — identity', () => {
  it('leads with the display name, the handle and the country flag', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Ada Lovelace')
    expect(wrapper.text()).toContain('@ada')
    expect(wrapper.text()).toContain('🇬🇧')
  })

  it('falls back to the handle, then to a neutral name', async () => {
    profile.value = person({ display_name: null })
    const byHandle = await mount()
    expect(byHandle.text()).toContain('ada')

    profile.value = person({ display_name: null, username: null })
    const anonymous = await mount()
    expect(anonymous.text()).toContain('Nexow user')
  })

  it('shows the world flag when no country is set', async () => {
    profile.value = person({ country_code: null })
    const wrapper = await mount()
    expect(wrapper.text()).toContain('🌍')
    expect(wrapper.find('[title="World"]').exists()).toBe(true)
  })

  it('names the country behind the flag', async () => {
    const wrapper = await mount()
    expect(wrapper.find('[title="United Kingdom"]').exists()).toBe(true)
  })

  it('prompts for a bio instead of leaving a blank line', async () => {
    profile.value = person({ description: null })
    const wrapper = await mount()
    expect(wrapper.text()).toContain('No bio yet.')
  })

  it('rings the avatar with the chosen accent colour', async () => {
    profile.value = person({ accent_color: '#ff8800' })
    const wrapper = await mount()
    expect(wrapper.html()).toContain('box-shadow: 0 0 0 2px #ff8800')
  })

  it('uses the banner image when one is set', async () => {
    profile.value = person({ banner_url: 'https://cdn.test/banner.jpg' })
    const wrapper = await mount()
    expect(wrapper.html()).toContain('https://cdn.test/banner.jpg')
  })
})

describe('CommunityYouHero — the social counts', () => {
  it('counts each direction of the follow graph from the right side', async () => {
    counts.posts = 12
    counts.followers = 340
    counts.following = 7
    const wrapper = await mount()
    const text = wrapper.text()
    expect(text).toContain('12')
    expect(text).toContain('340 followers')
    expect(text).toContain('7 following')
  })

  it('pluralizes a single follower', async () => {
    counts.posts = 1
    counts.followers = 1
    const wrapper = await mount()
    expect(wrapper.text()).toContain('1 post')
    expect(wrapper.text()).toContain('1 follower')
    expect(wrapper.text()).not.toContain('1 followers')
  })

  it('shows zeros rather than blanks when the counts cannot be fetched', async () => {
    failCounts.value = true
    const wrapper = await mount()
    expect(wrapper.text()).toContain('0 followers')
  })

  it('shows zeros while signed out rather than the previous account’s numbers', async () => {
    counts.followers = 340
    const wrapper = await mount()
    expect(wrapper.text()).toContain('340 followers')

    profile.value = null
    for (let i = 0; i < 4; i++) {
      await wrapper.vm.$nextTick()
      await Promise.resolve()
    }
    expect(wrapper.text()).toContain('0 followers')
  })

  it('opens the relations list from either count', async () => {
    const wrapper = await mount()
    const [followers, following] = statButtons(wrapper)
    expect(followers).toBeTruthy()
    expect(following).toBeTruthy()
    await followers!.trigger('click')
    await following!.trigger('click')
    // Both are real buttons wired to the modal, not decorative numbers.
    expect(wrapper.find('account-profile-relations-modal-stub').exists()).toBe(true)
  })
})

describe('CommunityYouHero — collapsing', () => {
  it('offers the editor and the public page at full height', async () => {
    const wrapper = await mount()
    const edit = wrapper.findAll('button').find((b) => b.text().includes('Edit profile'))
    expect(edit).toBeTruthy()
    await edit!.trigger('click')
    expect(wrapper.emitted('edit')).toHaveLength(1)
    expect(wrapper.find('a[href="/ada"]').exists()).toBe(true)
  })

  it('hides the public-page link for an account with no handle yet', async () => {
    profile.value = person({ username: null })
    const wrapper = await mount()
    expect(wrapper.find('a[href^="/"]').exists()).toBe(false)
  })

  it('keeps the edit control reachable once collapsed, as a labelled square', async () => {
    const wrapper = await mount({ collapse: 1 })
    const edit = wrapper.find('button[aria-label="Edit profile"]')
    expect(edit.exists()).toBe(true)
    expect(edit.text()).not.toContain('Edit profile')
    expect(wrapper.attributes('data-collapsed')).toBeDefined()
  })

  it('flattens the banner and the details block as collapse rises', async () => {
    const open = await mount({ collapse: 0 })
    expect(open.html()).toContain('height: 9rem')
    expect(open.attributes('data-collapsed')).toBeUndefined()

    const shut = await mount({ collapse: 1 })
    expect(shut.html()).toContain('height: 0rem')
    expect(shut.html()).toContain('max-height: 0rem')
  })

  it('clamps a collapse value the parent got wrong', async () => {
    // Template math must never see an out-of-range number.
    const over = await mount({ collapse: 4 })
    expect(over.html()).toContain('--you-collapse: 1')
    expect(over.html()).toContain('height: 0rem')

    const under = await mount({ collapse: -2 })
    expect(under.html()).toContain('--you-collapse: 0')
    expect(under.html()).toContain('height: 9rem')
  })
})
