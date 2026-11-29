// The public profile hero is the action row a stranger arriving from a shared
// link actually sees, and its header comment names the rule that matters:
// Connect and Follow are two DIFFERENT asks and both stay visible — following is
// one-way and silent, connecting is a request the other person answers. So the
// Connect control collapses a four-state handshake into one button (and vanishes
// once there is nothing left to ask), while Follow never goes anywhere.
//
// The rest of what is pinned here is about not offering things that cannot work:
// no Connect for a signed-out visitor (a request needs an account to come from),
// a Message button that is disabled until the follow is mutual, and no
// report/block menu on your own profile.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import PublicProfileHero from '~/components/account/PublicProfileHero.vue'
import type { PublicProfile } from '~/types/profileFeed'

function profile(over: Partial<PublicProfile> = {}): PublicProfile {
  return {
    id: 'ada-1',
    display_name: 'Ada Lovelace',
    description: 'Building engines.',
    avatar_url: null,
    banner_url: null,
    username: 'ada',
    country_code: 'GB',
    accent_color: '#14b8a6',
    show_country_on_posts: true,
    show_accent_on_posts: true,
    default_post_visibility: 'public',
    profile_theme_preset: null,
    profile_theme: null,
    storage_mode: 'cloud',
    payout_wallet: null,
    marketplace_terms_version: null,
    marketplace_terms_wallet: null,
    marketplace_terms_signature: null,
    marketplace_terms_signed_at: null,
    updated_at: '2026-07-01T00:00:00Z',
    ...over
  } as PublicProfile
}

interface HeroProps {
  profile: PublicProfile
  postsCount: number
  followersCount: number
  followingCount: number
  isSelf: boolean
  authed: boolean
  following: boolean
  followPending: boolean
  canDm: boolean
  connectState?: 'none' | 'pendingOut' | 'pendingIn' | 'connected'
  connectPending?: boolean
  dense?: boolean
  canEdit?: boolean
}

function mount(over: Partial<HeroProps> = {}): Promise<VueWrapper> {
  const props: HeroProps = {
    profile: profile(),
    postsCount: 5,
    followersCount: 2,
    followingCount: 7,
    isSelf: false,
    authed: true,
    following: false,
    followPending: false,
    canDm: false,
    ...over
  }
  return mountSuspended(PublicProfileHero, { props }) as unknown as Promise<VueWrapper>
}

function byText(wrapper: VueWrapper, text: string) {
  return wrapper.findAll('button').find((b) => b.text().includes(text))
}

describe('AccountPublicProfileHero — identity', () => {
  it('renders the name, handle, bio, country flag and accent dot', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Ada Lovelace')
    expect(wrapper.text()).toContain('@ada')
    expect(wrapper.text()).toContain('Building engines.')
    // The flag is emoji text; the accent is an inline-styled dot.
    expect(wrapper.find('h1 [title="United Kingdom"]').exists()).toBe(true)
    expect(wrapper.html()).toMatch(/background-color:\s*(#14b8a6|rgb\(\s*20,\s*184,\s*166\))/)
  })

  it('falls back to the handle, then to a generic name, when there is no display name', async () => {
    const handle = await mount({ profile: profile({ display_name: null }) })
    expect(handle.find('h1').text()).toContain('ada')

    const anonymous = await mount({ profile: profile({ display_name: null, username: null }) })
    expect(anonymous.find('h1').text()).toContain('Nexow user')
  })

  it('omits the bio and handle lines a profile has not filled in', async () => {
    const wrapper = await mount({ profile: profile({ description: null, username: null, accent_color: null }) })
    expect(wrapper.text()).not.toContain('Building engines.')
    expect(wrapper.text()).not.toContain('@')
  })

  it('drops the share menu when there is no handle to share', async () => {
    const withHandle = await mount()
    expect(withHandle.find('button[aria-label="Share"]').exists()).toBe(true)

    const without = await mount({ profile: profile({ username: null }) })
    expect(without.find('button[aria-label="Share"]').exists()).toBe(false)
  })
})

describe('AccountPublicProfileHero — the connect handshake', () => {
  it('offers Connect when nothing has been asked yet', async () => {
    const wrapper = await mount({ connectState: 'none' })
    const connect = byText(wrapper, 'Connect')
    expect(connect).toBeTruthy()
    await connect!.trigger('click')
    expect(wrapper.emitted('connect')).toHaveLength(1)
  })

  it('treats a missing connectState as nothing-asked-yet', async () => {
    const wrapper = await mount()
    expect(byText(wrapper, 'Connect')).toBeTruthy()
  })

  it('turns into a withdrawable Requested chip once we have asked', async () => {
    const wrapper = await mount({ connectState: 'pendingOut' })
    const requested = byText(wrapper, 'Requested')
    expect(requested).toBeTruthy()
    expect(byText(wrapper, 'Connect')).toBeUndefined()
    await requested!.trigger('click')
    expect(wrapper.emitted('withdraw-connect')).toHaveLength(1)
    expect(wrapper.emitted('connect')).toBeUndefined()
  })

  it('turns into Accept when they asked us', async () => {
    const wrapper = await mount({ connectState: 'pendingIn' })
    const accept = byText(wrapper, 'Accept')
    expect(accept).toBeTruthy()
    await accept!.trigger('click')
    expect(wrapper.emitted('accept-connect')).toHaveLength(1)
    expect(wrapper.emitted('connect')).toBeUndefined()
  })

  it('disappears once the pair is connected — but Follow stays', async () => {
    const wrapper = await mount({ connectState: 'connected' })
    expect(byText(wrapper, 'Connect')).toBeUndefined()
    expect(byText(wrapper, 'Requested')).toBeUndefined()
    expect(byText(wrapper, 'Follow')).toBeTruthy()
  })

  it('is not offered to a signed-out visitor, who can still follow', async () => {
    const wrapper = await mount({ authed: false })
    expect(byText(wrapper, 'Connect')).toBeUndefined()
    expect(byText(wrapper, 'Follow')).toBeTruthy()
  })
})

describe('AccountPublicProfileHero — follow and message', () => {
  it('emits follow and reflects the current follow state in the label', async () => {
    const notFollowing = await mount({ following: false })
    const follow = byText(notFollowing, 'Follow')!
    await follow.trigger('click')
    expect(notFollowing.emitted('follow')).toHaveLength(1)

    const followingNow = await mount({ following: true })
    expect(byText(followingNow, 'Following')).toBeTruthy()
  })

  it('disables Message until the follow is mutual', async () => {
    const oneWay = await mount({ canDm: false })
    const disabled = oneWay.find('button[aria-label="Message"]')
    expect(disabled.exists()).toBe(true)
    expect(disabled.attributes('disabled')).toBeDefined()
    expect(oneWay.find('[title="They need to follow you back to chat."]').exists()).toBe(true)

    const mutual = await mount({ canDm: true })
    const enabled = mutual.find('button[aria-label="Message"]')
    expect(enabled.attributes('disabled')).toBeUndefined()
    await enabled.trigger('click')
    expect(mutual.emitted('message')).toHaveLength(1)
  })

  it('hides Message from a signed-out visitor entirely', async () => {
    const wrapper = await mount({ authed: false })
    expect(wrapper.find('button[aria-label="Message"]').exists()).toBe(false)
  })
})

describe('AccountPublicProfileHero — own profile vs someone else\'s', () => {
  it('drops the social row on your own profile — no Follow, Connect, Message or report', async () => {
    const wrapper = await mount({ isSelf: true })
    expect(byText(wrapper, 'Follow')).toBeUndefined()
    expect(byText(wrapper, 'Connect')).toBeUndefined()
    expect(wrapper.find('button[aria-label="Message"]').exists()).toBe(false)
    // …and you cannot report or block yourself.
    expect(wrapper.find('button[aria-label="More actions"]').exists()).toBe(false)
    // Avatar/banner uploads live in the profile editor, not as hero chips.
    expect(wrapper.find('button[aria-label="Banner"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Change"]').exists()).toBe(false)
  })

  it('offers no image editing on someone else\'s profile either', async () => {
    const wrapper = await mount()
    expect(wrapper.find('button[aria-label="Banner"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Change"]').exists()).toBe(false)
  })

  it('shows the report/block menu only to a signed-in visitor on someone else', async () => {
    const authed = await mount()
    expect(authed.find('button[aria-label="More actions"]').exists()).toBe(true)

    const anonymous = await mount({ authed: false })
    expect(anonymous.find('button[aria-label="More actions"]').exists()).toBe(false)
  })

  it('paints the banner when the profile has one', async () => {
    const wrapper = await mount({ profile: profile({ banner_url: 'https://cdn.test/b.jpg' }) })
    expect(wrapper.html()).toContain('https://cdn.test/b.jpg')
  })

  it('fills a missing banner with a seeded gradient placeholder', async () => {
    const wrapper = await mount({ profile: profile({ banner_url: null }) })
    expect(wrapper.html()).toContain('radial-gradient')
    expect(wrapper.html()).toContain('oklch(')
  })
})


describe('AccountPublicProfileHero — the stats row', () => {
  it('pluralizes each count', async () => {
    const many = await mount({ postsCount: 5, followersCount: 2, followingCount: 7 })
    expect(many.text()).toContain('5 posts')
    expect(many.text()).toContain('2 followers')
    expect(many.text()).toContain('7 following')

    const one = await mount({ postsCount: 1, followersCount: 1, followingCount: 1 })
    expect(one.text()).toContain('1 post')
    expect(one.text()).toContain('1 follower')
  })

  it('makes followers and following — but not posts — open the relations list', async () => {
    const wrapper = await mount()
    const buttons = wrapper.findAll('button').filter((b) => /followers|following/.test(b.text()))
    expect(buttons).toHaveLength(2)

    await buttons[0]!.trigger('click')
    await buttons[1]!.trigger('click')
    expect(wrapper.emitted('show-relations')).toEqual([['followers'], ['following']])
  })
})

// The hero is the same component in a 1200px page column and in a side panel the
// user can drag down to 240px, so the action row sizes itself from its OWN
// measured width. Below the width its labels need, every button becomes an icon
// that keeps the label as its accessible name — nothing is dropped, only spelled
// shorter.
describe('AccountPublicProfileHero — an action row in a thin panel', () => {
  let restoreWidth: (() => void) | null = null

  /** happy-dom measures every element as 0×0; pin the width the hero reads. */
  function heroWidth(px: number) {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => px })
    restoreWidth = () => {
      if (original) Object.defineProperty(HTMLElement.prototype, 'clientWidth', original)
      else Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth')
    }
    // No ResizeObserver here (the component guards for it); the mount measurement
    // is the one that decides.
    vi.stubGlobal('ResizeObserver', undefined)
  }

  afterEach(() => {
    restoreWidth?.()
    restoreWidth = null
    vi.unstubAllGlobals()
  })

  it('spells Connect and Follow out when the hero has the room', async () => {
    heroWidth(720)
    const wrapper = await mount()
    expect(byText(wrapper, 'Connect')).toBeTruthy()
    expect(byText(wrapper, 'Follow')).toBeTruthy()
  })

  it('collapses them to icons, keeping each label as the accessible name', async () => {
    heroWidth(260)
    const wrapper = await mount({ dense: true })
    expect(byText(wrapper, 'Connect')).toBeUndefined()
    expect(byText(wrapper, 'Follow')).toBeUndefined()
    expect(wrapper.find('button[aria-label="Connect"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Follow"]').exists()).toBe(true)
  })

  it('does the same to the owner\'s Edit profile button', async () => {
    heroWidth(260)
    const wrapper = await mount({ isSelf: true, canEdit: true, dense: true })
    expect(byText(wrapper, 'Edit profile')).toBeUndefined()
    const edit = wrapper.find('button[aria-label="Edit profile"]')
    expect(edit.exists()).toBe(true)

    await edit.trigger('click')
    expect(wrapper.emitted('edit')).toHaveLength(1)
  })

  it('opens the cover and the profile photo whole, in the lightbox', async () => {
    const wrapper = await mount({ profile: profile({ banner_url: 'https://cdn.test/b.jpg', avatar_url: 'https://cdn.test/a.jpg' }) })
    await wrapper.find('[data-testid="profile-banner"]').trigger('click')
    let box = wrapper.findComponent({ name: 'CommunityMediaLightbox' })
    expect(box.exists()).toBe(true)
    expect((box.props('media') as { url: string }[])[0]!.url).toBe('https://cdn.test/b.jpg')
    box.vm.$emit('close')
    await wrapper.vm.$nextTick()
    await wrapper.find('[data-testid="profile-avatar"]').trigger('click')
    box = wrapper.findComponent({ name: 'CommunityMediaLightbox' })
    expect((box.props('media') as { url: string }[])[0]!.url).toBe('https://cdn.test/a.jpg')
  })

  it('has nothing to open without a photo', async () => {
    const wrapper = await mount({ profile: profile({ banner_url: null, avatar_url: null }) })
    expect(wrapper.find('[data-testid="profile-avatar"]').exists()).toBe(false)
    await wrapper.find('[data-testid="profile-banner"]').trigger('click')
    expect(wrapper.findComponent({ name: 'CommunityMediaLightbox' }).exists()).toBe(false)
  })
})
