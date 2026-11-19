// The notifications inbox. Every row is a link to somewhere, and WHERE it goes is
// the whole design:
//
//   * A connection request can only be answered in Account → Inbox → Requests, so
//     it must go there — opening the actor's profile would leave the user hunting
//     for the Accept button.
//   * Anything post-scoped opens the post in place.
//   * Everything else opens the actor.
//
// Clicking a row also marks it read on the way, including the paths that navigate
// away — a row that stayed unread after being opened would keep the badge lit.
//
// Widgets sent privately to the viewer sit on top as invitations answered in
// place. They are the pending shares themselves, not notification rows, so they
// keep the inbox from reading "empty", count toward mark-all-read, and survive
// clear-all (an invitation goes away by being answered). The row itself is
// ShareWidgetInviteNotification's promise (test/components/share).
//
// Clear-all is destructive and has no modal; it is a two-step button that reverts
// itself after three seconds, so a stale "Sure?" can never be hit by accident.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import CommunityNotifications from '~/components/community/CommunityNotifications.vue'
import type { CommunityNotification } from '~/types/profileFeed'

const { store } = vi.hoisted(() => ({
  store: {
    items: [] as CommunityNotification[],
    loading: false,
    loadingMore: false,
    hasMore: false,
    unreadCount: 0,
    osSupported: true,
    osEnabled: false,
    loadMore: vi.fn(),
    markAllRead: vi.fn(),
    markOneRead: vi.fn(async () => {}),
    removeOne: vi.fn(async () => {}),
    clearAll: vi.fn(async () => {}),
    toggleOs: vi.fn(),
    openCommunityProfile: vi.fn(),
    openInboxSection: vi.fn(),
    inviteIds: [] as string[],
    invitesUnseen: 0,
    inviteArrival: null as { shareId: string, nonce: number } | null,
    loadIncoming: vi.fn(async () => {}),
    markAllSeen: vi.fn()
  }
}))

mockNuxtImport('useCommunityNotifications', () => () => ({
  items: ref(store.items),
  loading: ref(store.loading),
  loadingMore: ref(store.loadingMore),
  hasMore: ref(store.hasMore),
  unreadCount: ref(store.unreadCount),
  loadMore: store.loadMore,
  markAllRead: store.markAllRead,
  markOneRead: store.markOneRead,
  removeOne: store.removeOne,
  clearAll: store.clearAll
}))
mockNuxtImport('useWidgetShareInvites', () => () => ({
  incomingIds: ref(store.inviteIds),
  unseenCount: ref(store.invitesUnseen),
  arrival: ref(store.inviteArrival),
  loadIncoming: store.loadIncoming,
  markAllSeen: store.markAllSeen
}))
mockNuxtImport('useOsNotifications', () => () => ({
  supported: store.osSupported,
  enabled: ref(store.osEnabled),
  toggle: store.toggleOs
}))
mockNuxtImport('useCommunity', () => () => ({
  openCommunityProfile: store.openCommunityProfile
}))
mockNuxtImport('useAccount', () => () => ({
  openInboxSection: store.openInboxSection
}))

function notif(over: Partial<CommunityNotification> = {}): CommunityNotification {
  return {
    id: 'n1',
    type: 'like',
    post_id: 'p1',
    read: false,
    created_at: new Date().toISOString(),
    actor: { username: 'bob', display_name: 'Bob', avatar_url: null },
    ...over
  } as CommunityNotification
}

beforeEach(() => {
  store.items = []
  store.loading = false
  store.loadingMore = false
  store.hasMore = false
  store.unreadCount = 0
  store.osSupported = true
  store.osEnabled = false
  store.inviteIds = []
  store.invitesUnseen = 0
  store.inviteArrival = null
  vi.clearAllMocks()
})

afterEach(() => {
  vi.useRealTimers()
})

const InviteRowStub = {
  props: ['shareId', 'highlighted'],
  emits: ['close'],
  template: '<li data-invite :data-share="shareId" :data-highlighted="String(!!highlighted)" @click="$emit(\'close\')" />'
}

const mount = (props: Record<string, unknown> = {}) =>
  mountSuspended(CommunityNotifications, {
    props,
    global: { stubs: { ShareWidgetInviteNotification: InviteRowStub } }
  })

const rows = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('li.group\\/notif')

describe('CommunityNotifications', () => {
  describe('the list', () => {
    it('says so when the inbox is empty', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('No notifications yet.')
      expect(rows(wrapper)).toHaveLength(0)
    })

    // The spinner is for the first load only; showing it over a rendered list on
    // every realtime tick would make the inbox flicker.
    it('spins only while the first load is in flight', async () => {
      store.loading = true
      const wrapper = await mount()
      expect(wrapper.find('[aria-busy="true"]').exists()).toBe(true)

      store.items = [notif()]
      const withItems = await mount()
      expect(withItems.find('[aria-busy="true"]').exists()).toBe(false)
    })

    it('names the actor and what they did', async () => {
      store.items = [notif()]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Bob')
      expect(wrapper.text()).toContain('liked your post')
    })

    it('falls back to the username, then to a placeholder name', async () => {
      store.items = [
        notif({ id: 'a', actor: { username: 'bob', display_name: null, avatar_url: null } }),
        notif({ id: 'b', actor: null })
      ]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.text()).toContain('bob')
      expect(rows(wrapper)[1]!.text()).toContain('Nexow user')
    })

    it.each([
      ['like', 'i-lucide-heart'],
      ['comment', 'i-lucide-message-circle'],
      ['reply', 'i-lucide-reply'],
      ['mention', 'i-lucide-at-sign'],
      ['install', 'i-lucide-package-plus'],
      ['connection_request', 'i-lucide-user-round-plus'],
      ['connection_accepted', 'i-lucide-handshake'],
      ['follow', 'i-lucide-user-plus']
    ] as const)('badges a %s with %s', async (type, icon) => {
      store.items = [notif({ type })]
      const wrapper = await mount()

      expect(wrapper.find(`[name="${icon}"]`).exists()).toBe(true)
    })

    it('tints an unread row and marks it with a dot', async () => {
      store.items = [notif({ id: 'a', read: false }), notif({ id: 'b', read: true })]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.classes()).toContain('bg-primary/5')
      expect(rows(wrapper)[1]!.classes()).not.toContain('bg-primary/5')
      expect(wrapper.findAll('.bg-primary.rounded-full')).toHaveLength(1)
    })

    it('pages back only when there is more', async () => {
      store.items = [notif()]
      const wrapper = await mount()
      expect(wrapper.text()).not.toContain('Show older notifications')

      store.hasMore = true
      const more = await mount()
      await more.findAll('button').find(b => b.text().includes('Show older'))!.trigger('click')
      expect(store.loadMore).toHaveBeenCalled()
    })
  })

  describe('where a row goes', () => {
    it('opens a post-scoped notification in place', async () => {
      store.items = [notif({ post_id: 'p9' })]
      const wrapper = await mount()
      await rows(wrapper)[0]!.trigger('click')

      expect(wrapper.findComponent({ name: 'CommunityPostModal' }).props('postId')).toBe('p9')
      expect(store.openCommunityProfile).not.toHaveBeenCalled()
    })

    it('opens the actor for a follow', async () => {
      store.items = [notif({ type: 'follow', post_id: null })]
      const wrapper = await mount()
      await rows(wrapper)[0]!.trigger('click')

      expect(store.openCommunityProfile).toHaveBeenCalledWith('bob')
    })

    // Requests are answered in Account → Inbox → Requests and nowhere else; the
    // public profile has no Accept button.
    it('sends a connection request to the Requests tab and closes the popup', async () => {
      store.items = [notif({ type: 'connection_request', post_id: null })]
      const wrapper = await mount()
      await rows(wrapper)[0]!.trigger('click')

      expect(store.openInboxSection).toHaveBeenCalledWith('requests')
      expect(wrapper.emitted('close')).toHaveLength(1)
      expect(store.openCommunityProfile).not.toHaveBeenCalled()
    })

    // A request that somehow carries a post id still has to be answerable.
    it('routes a connection request to Requests even when it has a post', async () => {
      store.items = [notif({ type: 'connection_request', post_id: 'p1' })]
      const wrapper = await mount()
      await rows(wrapper)[0]!.trigger('click')

      expect(store.openInboxSection).toHaveBeenCalledWith('requests')
      expect(wrapper.findComponent({ name: 'CommunityPostModal' }).props('postId')).toBeNull()
    })

    it.each([
      ['a post row', 'p1'],
      ['a profile row', null]
    ])('marks %s read on the way', async (_label, postId) => {
      const n = notif({ type: postId ? 'like' : 'follow', post_id: postId })
      store.items = [n]
      const wrapper = await mount()
      await rows(wrapper)[0]!.trigger('click')

      expect(store.markOneRead).toHaveBeenCalledWith(n)
    })

    // The avatar and the name are a shortcut to the person, not to the post.
    it('opens the actor from the avatar without opening the post', async () => {
      store.items = [notif({ post_id: 'p9' })]
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Bob"]').trigger('click')

      expect(store.openCommunityProfile).toHaveBeenCalledWith('bob')
      expect(store.markOneRead).toHaveBeenCalled()
      expect(wrapper.findComponent({ name: 'CommunityPostModal' }).props('postId')).toBeNull()
    })
  })

  describe('row actions', () => {
    // Deleting must not also open whatever the row pointed at.
    it('deletes a row without following it', async () => {
      const n = notif()
      store.items = [n]
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Delete notification"]').trigger('click')

      expect(store.removeOne).toHaveBeenCalledWith(n)
      expect(store.markOneRead).not.toHaveBeenCalled()
      expect(wrapper.findComponent({ name: 'CommunityPostModal' }).props('postId')).toBeNull()
    })
  })

  describe('widget invitations', () => {
    it('lists them above the notifications, and re-reads them when the inbox opens', async () => {
      store.inviteIds = ['s1', 's2']
      store.items = [notif()]
      const wrapper = await mount()
      const items = wrapper.findAll('ul > li')
      expect(items[0]!.attributes('data-share')).toBe('s1')
      expect(items[1]!.attributes('data-share')).toBe('s2')
      expect(rows(wrapper)).toHaveLength(1)
      expect(store.loadIncoming).toHaveBeenCalledTimes(1)
    })

    it('is not an empty inbox when an invitation is all there is', async () => {
      store.inviteIds = ['s1']
      const wrapper = await mount()
      expect(wrapper.text()).not.toContain('No notifications yet.')
      expect(wrapper.findAll('[data-invite]')).toHaveLength(1)
    })

    it('points at the invitation the arrival toast was about', async () => {
      store.inviteIds = ['s1', 's2']
      store.inviteArrival = { shareId: 's2', nonce: 1 }
      const wrapper = await mount()
      expect(wrapper.find('[data-share="s1"]').attributes('data-highlighted')).toBe('false')
      expect(wrapper.find('[data-share="s2"]').attributes('data-highlighted')).toBe('true')
    })

    it('marks invitations looked at with mark-all-read, even with no unread notification', async () => {
      store.inviteIds = ['s1']
      store.invitesUnseen = 1
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Mark all read"]').trigger('click')
      expect(store.markAllSeen).toHaveBeenCalled()
      expect(store.markAllRead).toHaveBeenCalled()
    })

    it('closes the popup when a row asks to (the widget is now on the canvas behind it)', async () => {
      store.inviteIds = ['s1']
      const wrapper = await mount({ closable: true })
      await wrapper.find('[data-invite]').trigger('click')
      expect(wrapper.emitted('close')).toHaveLength(1)
    })
  })

  describe('the header', () => {
    it('offers mark-all-read only when something is unread', async () => {
      store.items = [notif()]
      const wrapper = await mount()
      expect(wrapper.find('button[aria-label="Mark all read"]').exists()).toBe(false)

      store.unreadCount = 3
      const unread = await mount()
      await unread.find('button[aria-label="Mark all read"]').trigger('click')
      expect(store.markAllRead).toHaveBeenCalled()
    })

    it('offers clear-all only when there is anything to clear', async () => {
      const wrapper = await mount()

      expect(wrapper.find('button[aria-label="Clear all"]').exists()).toBe(false)
    })

    // Clearing the whole inbox is unrecoverable and has no modal — the button
    // itself is the confirm.
    it('asks once before clearing everything', async () => {
      store.items = [notif()]
      const wrapper = await mount()
      const clear = () => wrapper.find('button[aria-label="Clear all"]')

      await clear().trigger('click')
      expect(store.clearAll).not.toHaveBeenCalled()
      expect(clear().text()).toContain('Sure?')

      await clear().trigger('click')
      expect(store.clearAll).toHaveBeenCalled()
    })

    // A "Sure?" left sitting from minutes ago must not be armed when the user
    // comes back and clicks what they think is the plain trash button.
    it('disarms itself after three seconds', async () => {
      vi.useFakeTimers()
      store.items = [notif()]
      const wrapper = await mount()
      const clear = () => wrapper.find('button[aria-label="Clear all"]')

      await clear().trigger('click')
      vi.advanceTimersByTime(3_000)
      await wrapper.vm.$nextTick()

      expect(clear().text()).not.toContain('Sure?')
      await clear().trigger('click')
      expect(store.clearAll).not.toHaveBeenCalled()
    })

    // A confirmed clear cancels its own timer; a stray fire afterwards would
    // re-arm a button the user is no longer looking at.
    it('does not re-arm after a confirmed clear', async () => {
      vi.useFakeTimers()
      store.items = [notif()]
      const wrapper = await mount()
      const clear = () => wrapper.find('button[aria-label="Clear all"]')

      await clear().trigger('click')
      await clear().trigger('click')
      vi.advanceTimersByTime(5_000)
      await wrapper.vm.$nextTick()

      expect(clear().text()).not.toContain('Sure?')
      expect(store.clearAll).toHaveBeenCalledTimes(1)
    })

    it('closes only when the shell asked for a close button', async () => {
      store.items = [notif()]
      const plain = await mount()
      expect(plain.find('button[aria-label="Close notifications"]').exists()).toBe(false)

      const closable = await mount({ closable: true })
      await closable.find('button[aria-label="Close notifications"]').trigger('click')
      expect(closable.emitted('close')).toHaveLength(1)
    })
  })

  describe('desktop notifications', () => {
    it('offers the toggle only where the platform supports them', async () => {
      const wrapper = await mount()
      expect(wrapper.find('button[aria-label="Enable desktop notifications"]').exists()).toBe(true)

      store.osSupported = false
      const unsupported = await mount()
      expect(unsupported.find('button[aria-label="Enable desktop notifications"]').exists()).toBe(false)
    })

    it('labels the toggle by its current state', async () => {
      store.osEnabled = true
      const wrapper = await mount()

      expect(wrapper.find('button[aria-label="Desktop notifications on"]').exists()).toBe(true)
    })

    it('toggles them', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Enable desktop notifications"]').trigger('click')

      expect(store.toggleOs).toHaveBeenCalled()
    })
  })
})
