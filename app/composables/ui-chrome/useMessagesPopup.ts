// The floating Messages popup (Messenger-style card anchored to the dock
// bubble, bottom-right). DMs are decoupled from the Community panel: the popup
// works on any page — dashboard, profile pages, /community — for signed-in
// users.

/** Bare profile shape a chat can be opened with (matches ConversationPeer). */
export interface MessagesPeer {
  id: string
  username: string | null
  display_name: string | null
  avatar_url: string | null
}

export function useMessagesPopup() {
  const messagesOpen = useState('nexow-messages-popup-open', () => false)
  // The Notifications popup shares the bottom-right corner — opening Messages
  // closes it (same key as useNotificationsPopup; read directly to avoid a
  // circular import between the two popup composables).
  const notificationsOpen = useState('nexow-notifications-popup-open', () => false)
  // "Open the chat with this person" intent (e.g. a profile's Message button);
  // MessagesTab watches this (nonce so repeat requests re-fire).
  const chatRequest = useState<{ peer: MessagesPeer, nonce: number } | null>(
    'nexow-messages-chat-request',
    () => null
  )

  function toggleMessages() {
    messagesOpen.value = !messagesOpen.value
    if (messagesOpen.value) notificationsOpen.value = false
  }

  function openMessages() {
    messagesOpen.value = true
    notificationsOpen.value = false
  }

  // "Open this group chat" intent — the group twin of chatRequest (the Copilot's
  // `messages op:"open" group:"…"`). MessagesTab watches it; nonce so repeats re-fire.
  const groupRequest = useState<{ groupId: string, nonce: number } | null>(
    'nexow-messages-group-request',
    () => null
  )

  function openMessagesWith(peer: MessagesPeer) {
    openMessages()
    chatRequest.value = { peer, nonce: Date.now() }
  }

  function openMessagesWithGroup(groupId: string) {
    openMessages()
    groupRequest.value = { groupId, nonce: Date.now() }
  }

  return {
    messagesOpen,
    chatRequest: readonly(chatRequest),
    groupRequest: readonly(groupRequest),
    toggleMessages,
    openMessages,
    openMessagesWith,
    openMessagesWithGroup
  }
}
