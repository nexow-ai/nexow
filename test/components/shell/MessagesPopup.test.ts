// The floating Messages card above the dock's bubble. Unlike the notifications
// shell, this one OWNS the heavy DM wiring while it is open — full relation
// lists, the conversation inbox, and presence.
//
// Presence is the reason the scoping matters: starting it tells friends you are
// online, so it has to follow the popup being open rather than the app being
// loaded. Closing the card, or signing out with it open, must tear it back down.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import MessagesPopup from '~/components/shell/MessagesPopup.vue'

interface PopupState {
  open: Ref<boolean>
  authed: Ref<boolean>
  popupRight: ReturnType<typeof vi.fn>
  loadAll: ReturnType<typeof vi.fn>
  loadConversations: ReturnType<typeof vi.fn>
  startRealtime: ReturnType<typeof vi.fn>
  stopRealtime: ReturnType<typeof vi.fn>
  startPresence: ReturnType<typeof vi.fn>
  stopPresence: ReturnType<typeof vi.fn>
}

const { state } = vi.hoisted(() => ({
  state: {
    popupRight: vi.fn(() => 24),
    loadAll: vi.fn(async () => {}),
    loadConversations: vi.fn(async () => {}),
    startRealtime: vi.fn(),
    stopRealtime: vi.fn(),
    startPresence: vi.fn(),
    stopPresence: vi.fn()
  } as unknown as PopupState
}))
state.open = ref(true)
state.authed = ref(true)

mockNuxtImport('useMessagesPopup', () => () => ({ messagesOpen: state.open }))
mockNuxtImport('useAuth', () => () => ({ isAuthenticated: state.authed }))
mockNuxtImport('useDock', () => () => ({ popupRight: state.popupRight }))
mockNuxtImport('useCommunityFriends', () => () => ({ loadAll: state.loadAll }))
mockNuxtImport('useDirectConversations', () => () => ({
  load: state.loadConversations,
  startRealtime: state.startRealtime,
  stopRealtime: state.stopRealtime
}))
mockNuxtImport('useDmPresence', () => () => ({
  start: state.startPresence,
  stop: state.stopPresence
}))

beforeEach(() => {
  document.body.innerHTML = ''
  state.open.value = true
  state.authed.value = true
  vi.clearAllMocks()
  state.popupRight.mockReturnValue(24)
})

// The DM tab has its own suite and its own store wiring; the shell is what is
// under test here.
// Instances share the store refs, so one left mounted would keep reacting to the
// next case's state changes.
const mounted: { unmount: () => void }[] = []

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
})

async function mount() {
  const wrapper = await mountSuspended(MessagesPopup, {
    attachTo: document.body,
    global: { stubs: { AccountMessagesTab: true } }
  })
  mounted.push(wrapper)
  return wrapper
}
// Teleported to <body>, so assert against the document, not the wrapper tree.
const card = () => document.body.querySelector('[role="dialog"]') as HTMLElement | null

describe('MessagesPopup', () => {
  describe('what it shows', () => {
    it('renders the DM surface when open and signed in', async () => {
      const wrapper = await mount()

      expect(card()).not.toBeNull()
      expect(wrapper.findComponent({ name: 'AccountMessagesTab' }).exists()).toBe(true)
    })

    it('renders nothing while closed', async () => {
      state.open.value = false
      await mount()

      expect(card()).toBeNull()
    })

    it('renders nothing for a signed-out viewer', async () => {
      state.authed.value = false
      await mount()

      expect(card()).toBeNull()
    })

    // The pill is draggable; the card follows it.
    it('anchors to the dock, sized to its own width cap', async () => {
      state.popupRight.mockReturnValue(210)
      await mount()

      expect(state.popupRight).toHaveBeenCalledWith(400)
      expect(card()?.getAttribute('style')).toContain('right: 210px')
    })

    it('floats above the side panels so a left-shift can overflow them', async () => {
      await mount()
      expect(card()?.className).toContain('z-[90]')
    })

    // The DM tab has no header of its own here, so the shell supplies one.
    it('carries its own titled header with a close button', async () => {
      await mount()

      expect(document.body.textContent).toContain('Messages')
      const close = document.body.querySelector('button[aria-label="Close messages"]') as HTMLButtonElement
      close.click()
      expect(state.open.value).toBe(false)
    })

    it('announces itself as a labelled dialog', async () => {
      await mount()

      expect(card()?.getAttribute('aria-label')).toBe('Messages')
    })
  })

  describe('the DM wiring', () => {
    it('loads friends and conversations and joins realtime when opened', async () => {
      await mount()

      expect(state.loadAll).toHaveBeenCalled()
      expect(state.loadConversations).toHaveBeenCalled()
      expect(state.startRealtime).toHaveBeenCalled()
    })

    // Presence tells friends you are online — it must be scoped to the popup
    // being open, not to the app being loaded.
    it('goes online only while the card is up', async () => {
      const wrapper = await mount()
      expect(state.startPresence).toHaveBeenCalled()

      state.open.value = false
      await wrapper.vm.$nextTick()

      expect(state.stopPresence).toHaveBeenCalled()
      expect(state.stopRealtime).toHaveBeenCalled()
    })

    it('starts nothing for a signed-out viewer', async () => {
      state.authed.value = false
      await mount()

      expect(state.loadAll).not.toHaveBeenCalled()
      expect(state.startPresence).not.toHaveBeenCalled()
      // Refcounted: releasing what it never took would drop an Inbox hub's hold.
      expect(state.stopPresence).not.toHaveBeenCalled()
    })

    // Signing out with the card open must not leave presence broadcasting for an
    // account that is gone.
    it('goes offline when the session ends under an open card', async () => {
      const wrapper = await mount()
      state.startPresence.mockClear()

      state.authed.value = false
      await wrapper.vm.$nextTick()

      expect(state.stopPresence).toHaveBeenCalled()
      expect(state.startPresence).not.toHaveBeenCalled()
    })

    it('comes back online when the card is reopened', async () => {
      const wrapper = await mount()
      state.open.value = false
      await wrapper.vm.$nextTick()
      state.startPresence.mockClear()

      state.open.value = true
      await wrapper.vm.$nextTick()

      expect(state.startPresence).toHaveBeenCalled()
      expect(state.startRealtime).toHaveBeenCalled()
    })
  })
})
