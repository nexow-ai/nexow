// The transcript's background picture — a device-local preference (localStorage), so a
// wallpaper is never replicated and never leaves the browser that chose it. One choice
// for every widget's chat: it is the room's decor, not the conversation's.

import { ref, watch } from 'vue'
import {
  CHAT_BACKGROUND_KEY,
  DEFAULT_BACKGROUND_DIM,
  parseBackgroundChoice,
  type BackgroundImage,
  type ChatBackgroundChoice
} from '~/widgets/chatBackgrounds'

let _choice: ReturnType<typeof ref<ChatBackgroundChoice>> | null = null

function read(): ChatBackgroundChoice {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CHAT_BACKGROUND_KEY) : null
    return parseBackgroundChoice(raw ? JSON.parse(raw) : null)
  } catch {
    return { mode: 'none' }
  }
}

function write(choice: ChatBackgroundChoice): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (choice.mode === 'none') localStorage.removeItem(CHAT_BACKGROUND_KEY)
    else localStorage.setItem(CHAT_BACKGROUND_KEY, JSON.stringify(choice))
  } catch {
    /* storage unavailable — the choice still applies for this session */
  }
}

export function useWidgetChatBackground() {
  if (!_choice) {
    _choice = ref<ChatBackgroundChoice>(read())
    watch(_choice, (c) => write(c), { deep: true })
  }
  const choice = _choice as ReturnType<typeof ref<ChatBackgroundChoice>> & { value: ChatBackgroundChoice }

  function set(next: ChatBackgroundChoice): void {
    choice.value = parseBackgroundChoice(next)
  }
  function pick(image: BackgroundImage, dim?: number): void {
    set({ mode: 'image', image, dim: dim ?? choice.value.dim ?? DEFAULT_BACKGROUND_DIM })
  }
  function setDim(dim: number): void {
    if (choice.value.mode !== 'image') return
    set({ ...choice.value, dim: Math.min(1, Math.max(0, dim)) })
  }
  function clear(): void {
    choice.value = { mode: 'none' }
  }

  return { choice, set, pick, setDim, clear }
}

/** Test hook: forget the shared choice so each case starts from storage. */
export function __resetWidgetChatBackground(): void {
  _choice = null
}
