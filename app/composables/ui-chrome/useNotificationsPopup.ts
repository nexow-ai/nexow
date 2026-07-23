// The floating Notifications popup (bell in the dock, bottom-right). Same
// decoupling as the Messages popup: notifications are personal alerts, visible
// on any page for signed-in users — not a Community-panel view. The two popups
// share the corner, so opening one closes the other.

import { useMessagesPopup } from '~/composables/ui-chrome/useMessagesPopup'

export function useNotificationsPopup() {
  const { messagesOpen } = useMessagesPopup()
  const notificationsOpen = useState('nexow-notifications-popup-open', () => false)

  function toggleNotifications() {
    notificationsOpen.value = !notificationsOpen.value
    if (notificationsOpen.value) messagesOpen.value = false
  }

  function openNotifications() {
    notificationsOpen.value = true
    messagesOpen.value = false
  }

  return { notificationsOpen, toggleNotifications, openNotifications }
}
