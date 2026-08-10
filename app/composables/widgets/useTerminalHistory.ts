// Up/Down command recall for the Logs tab's Terminal.
//
// One GLOBAL ring, not one per widget: per-widget keys would mint an unbounded
// number of persisted entries, and the commands worth recalling (`ctx.state`,
// `await ctx.data.http(...)`) are the same whichever widget you are poking at.
//
// Only the SOURCE lines are persisted, never results — terminal output routinely
// contains balances, positions and query rows, and this is device-local storage.
// For the same reason it is deliberately not registered in SETTINGS_DOC_KEYS: a
// command history has no business syncing to the account.

import { ref } from 'vue'
import { usePersistedJsonState } from '~/composables/ui-chrome/usePersistedState'

const KEY = 'nexow-widget-terminal-history'
const MAX = 50
const MAX_LEN = 500

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string')
}

export function useTerminalHistory() {
  const items = usePersistedJsonState<string[]>(KEY, () => [], isStringArray)

  // -1 means "at the live draft"; walking back moves towards index 0.
  const cursor = ref(-1)
  // The half-typed line, stashed on the first Up so Down can restore it.
  const stash = ref('')

  function push(cmd: string): void {
    cursor.value = -1
    const c = cmd.trim().slice(0, MAX_LEN)
    // Consecutive duplicates are noise when you are re-running one command.
    if (!c || items.value.at(-1) === c) return
    const next = items.value.concat(c)
    // REPLACE, never mutate: the persistence watch in usePersistedJsonState is
    // shallow, so an in-place push would never reach storage.
    items.value = next.length > MAX ? next.slice(next.length - MAX) : next
  }

  /** Previous command, or null when there is nothing older. */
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

  /** Next command, or the stashed draft once you walk off the end. */
  function next(): string | null {
    if (cursor.value === -1) return null
    if (cursor.value >= items.value.length - 1) {
      cursor.value = -1
      return stash.value
    }
    cursor.value += 1
    return items.value[cursor.value] ?? null
  }

  /** Drop back to the live draft (after a submit or an edit). */
  function rewind(): void {
    cursor.value = -1
  }

  return { items, push, prev, next, rewind }
}
