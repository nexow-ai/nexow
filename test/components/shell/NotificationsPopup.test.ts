// The floating Notifications card above the dock's bell. A thin shell — the inbox
// inside owns its own header and actions — so what it is actually responsible for
// is: never render for a signed-out viewer, and follow the dock pill wherever it
// was dragged.
//
// Data loading and realtime deliberately live with the DOCK, not here, so the
// bell badge stays fresh while the popup is closed. That is why this component
// starts nothing.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import NotificationsPopup from '~/components/shell/NotificationsPopup.vue'

interface PopupState {
  open: Ref<boolean>
  authed: Ref<boolean>
  popupRight: ReturnType<typeof vi.fn>
}

const { state } = vi.hoisted(() => ({
  state: { popupRight: vi.fn(() => 24) } as unknown as PopupState
}))
state.open = ref(true)
state.authed = ref(true)

mockNuxtImport('useNotificationsPopup', () => () => ({ notificationsOpen: state.open }))
mockNuxtImport('useAuth', () => () => ({ isAuthenticated: state.authed }))
mockNuxtImport('useDock', () => () => ({ popupRight: state.popupRight }))

beforeEach(() => {
  document.body.innerHTML = ''
  state.open.value = true
  state.authed.value = true
  vi.clearAllMocks()
  state.popupRight.mockReturnValue(24)
})

// The inbox has its own suite and its own store wiring; the shell is what is
// under test here.
// Instances share the store refs, so one left mounted would keep reacting to the
// next case's state changes.
const mounted: { unmount: () => void }[] = []

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
})

async function mount() {
  const wrapper = await mountSuspended(NotificationsPopup, {
    attachTo: document.body,
    global: { stubs: { CommunityNotifications: true } }
  })
  mounted.push(wrapper)
  return wrapper
}
// Teleported to <body>, so assert against the document, not the wrapper tree.
const card = () => document.body.querySelector('[role="dialog"]') as HTMLElement | null

describe('NotificationsPopup', () => {
  it('shows the inbox when it is open and the viewer is signed in', async () => {
    const wrapper = await mount()

    expect(card()).not.toBeNull()
    expect(wrapper.findComponent({ name: 'CommunityNotifications' }).exists()).toBe(true)
  })

  it('renders nothing while closed', async () => {
    state.open.value = false
    await mount()

    expect(card()).toBeNull()
  })

  // Notifications are per-account; a signed-out viewer has no inbox to show, and
  // mounting one would fire an unauthenticated query.
  it('renders nothing for a signed-out viewer, even when open', async () => {
    state.authed.value = false
    const wrapper = await mount()

    expect(card()).toBeNull()
    expect(wrapper.findComponent({ name: 'CommunityNotifications' }).exists()).toBe(false)
  })

  // The dock pill is draggable; the card has to sit above wherever it ended up.
  it('anchors to the dock, sized to its own width cap', async () => {
    state.popupRight.mockReturnValue(180)
    await mount()

    expect(state.popupRight).toHaveBeenCalledWith(384)
    expect(card()?.getAttribute('style')).toContain('right: 180px')
  })

  it('floats above the side panels so a left-shift can overflow them', async () => {
    await mount()
    expect(card()?.className).toContain('z-[90]')
  })

  it('adds the close affordance the inbox does not have on its own', async () => {
    const wrapper = await mount()
    const inbox = wrapper.findComponent({ name: 'CommunityNotifications' })

    expect(inbox.props('closable')).toBe(true)
    inbox.vm.$emit('close')
    expect(state.open.value).toBe(false)
  })

  it('announces itself as a labelled dialog', async () => {
    await mount()

    expect(card()?.getAttribute('aria-label')).toBe('Notifications')
  })
})
