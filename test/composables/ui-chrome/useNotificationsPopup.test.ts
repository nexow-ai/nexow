// The dock's Notifications bubble. It is two lines of state, but those two lines
// carry the whole contract with the Messages bubble: the pair share the bottom-right
// corner, so whichever one opens must push the other shut — and closing one must NOT
// drag the other open or shut with it. That asymmetry is the part that regresses (a
// naive "toggle the pair" makes closing Notifications resurrect Messages), so it is
// what this file pins down, along with the state being genuinely SHARED so the dock
// button, a `?notifications` deep link and the popup itself always agree.

import { describe, it, expect } from 'vitest'
import { useNotificationsPopup } from '~/composables/ui-chrome/useNotificationsPopup'
import { useMessagesPopup } from '~/composables/ui-chrome/useMessagesPopup'

describe('useNotificationsPopup', () => {
  // Must stay first: useState is file-global, so this is the only point at which the
  // pristine default is observable.
  it('starts closed — a bubble that reopens itself on every load is noise', () => {
    expect(useNotificationsPopup().notificationsOpen.value).toBe(false)
  })

  it('shares one piece of state across every call site', () => {
    const a = useNotificationsPopup()
    const b = useNotificationsPopup()
    a.notificationsOpen.value = true
    expect(b.notificationsOpen.value).toBe(true)
    a.notificationsOpen.value = false
  })

  it('closes Messages when it opens — the two bubbles share the corner', () => {
    const { notificationsOpen, toggleNotifications } = useNotificationsPopup()
    const { messagesOpen } = useMessagesPopup()

    notificationsOpen.value = false
    messagesOpen.value = true

    toggleNotifications()
    expect(notificationsOpen.value).toBe(true)
    expect(messagesOpen.value).toBe(false)
  })

  it('leaves Messages exactly as it found it when it CLOSES', () => {
    const { notificationsOpen, toggleNotifications } = useNotificationsPopup()
    const { messagesOpen } = useMessagesPopup()

    notificationsOpen.value = true
    messagesOpen.value = true

    toggleNotifications()
    expect(notificationsOpen.value).toBe(false)
    // Closing is not a toggle of the pair: Messages is none of its business here.
    expect(messagesOpen.value).toBe(true)
  })

  it('openNotifications is idempotent and always wins the corner', () => {
    const { notificationsOpen, openNotifications } = useNotificationsPopup()
    const { messagesOpen } = useMessagesPopup()

    notificationsOpen.value = false
    messagesOpen.value = false
    openNotifications()
    expect(notificationsOpen.value).toBe(true)

    // Already open, and Messages has since taken the corner from another surface.
    messagesOpen.value = true
    openNotifications()
    expect(notificationsOpen.value).toBe(true)
    expect(messagesOpen.value).toBe(false)
  })

  it('gives the corner back when Messages opens', () => {
    const { notificationsOpen, openNotifications } = useNotificationsPopup()
    const { messagesOpen, openMessages, toggleMessages } = useMessagesPopup()

    openNotifications()
    expect(notificationsOpen.value).toBe(true)

    openMessages()
    expect(messagesOpen.value).toBe(true)
    expect(notificationsOpen.value).toBe(false)

    // …and the toggle path enforces it too, not just the explicit opener.
    messagesOpen.value = false
    openNotifications()
    toggleMessages()
    expect(messagesOpen.value).toBe(true)
    expect(notificationsOpen.value).toBe(false)
  })
})
