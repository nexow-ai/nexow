// Which transcript rows are expanded — shared by the transcript and its rows through
// provide/inject so one keyboard shortcut (ctrl/cmd+o) can toggle the row in focus, and
// so a row's state survives the list re-rendering around it. Per transcript instance,
// never persisted: expansion is a reading position, not a fact about the turn.

import { inject, provide, reactive, type InjectionKey } from 'vue'

export interface ChatExpansion {
  isOpen: (id: string, fallback?: boolean) => boolean
  toggle: (id: string, fallback?: boolean) => void
  set: (id: string, open: boolean) => void
}

export const CHAT_EXPANSION_KEY: InjectionKey<ChatExpansion> = Symbol('widget-chat-expansion')

export function createChatExpansion(): ChatExpansion {
  const open = reactive(new Map<string, boolean>())
  const isOpen = (id: string, fallback = false) => open.get(id) ?? fallback
  const set = (id: string, value: boolean) => { open.set(id, value) }
  const toggle = (id: string, fallback = false) => { open.set(id, !isOpen(id, fallback)) }
  return { isOpen, toggle, set }
}

export function provideChatExpansion(): ChatExpansion {
  const api = createChatExpansion()
  provide(CHAT_EXPANSION_KEY, api)
  return api
}

/** A row's handle on the shared state — or its own when rendered alone (tests). */
export function useChatExpansion(): ChatExpansion {
  return inject(CHAT_EXPANSION_KEY, null) ?? createChatExpansion()
}
