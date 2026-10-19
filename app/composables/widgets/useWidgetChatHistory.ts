// ↑ in an empty composer recalls the prompts you sent before — the terminal's history
// ring, for the builder's chat. One global ring (prompts are reusable across widgets),
// 50 deep, persisted like the Logs terminal's (see useTerminalHistory).

import { ref } from 'vue'
import { usePersistedJsonState } from '~/composables/ui-chrome/usePersistedState'

const KEY = 'nexow-widget-prompt-history'
const MAX = 50
const MAX_LEN = 4000

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string')
}

export function useWidgetChatHistory() {
  const items = usePersistedJsonState<string[]>(KEY, () => [], isStringArray)
  // -1 means "at the live draft"; walking back moves towards index 0.
  const cursor = ref(-1)
  const stash = ref('')

  function push(text: string): void {
    cursor.value = -1
    const c = text.trim().slice(0, MAX_LEN)
    if (!c || items.value.at(-1) === c) return
    const next = items.value.concat(c)
    // REPLACE, never mutate: the persistence watch is shallow.
    items.value = next.length > MAX ? next.slice(next.length - MAX) : next
  }

  /** The previous prompt, or null when there is nothing older. */
  function prev(draft: string): string | null {
    if (!items.value.length) return null
    if (cursor.value === -1) {
      stash.value = draft
      cursor.value = items.value.length - 1
    } else if (cursor.value > 0) {
      cursor.value -= 1
    } else {
      return null
    }
    return items.value[cursor.value] ?? null
  }

  /** The next prompt, or the stashed draft once you walk off the end. */
  function next(): string | null {
    if (cursor.value === -1) return null
    if (cursor.value >= items.value.length - 1) {
      cursor.value = -1
      return stash.value
    }
    cursor.value += 1
    return items.value[cursor.value] ?? null
  }

  function reset(): void {
    cursor.value = -1
    stash.value = ''
  }

  return { items, push, prev, next, reset }
}
