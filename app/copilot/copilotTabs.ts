// The Copilot's open-thread tab strip: which conversations are "open", and what
// happens when one is opened or closed. Pure and DOM-free (the same split as
// copilotSessions — useCopilot owns the persisted id list, this owns the rules), so
// the ordering/focus behaviour is unit-tested without a component.
//
// Tabs are a VIEW over conversations, never storage. Closing a tab does not delete
// anything: the conversation stays in History and reopens with its full transcript.
// A run already in flight is likewise untouched — sessions live in the registry, not
// in this list, so a backgrounded conversation keeps streaming with no tab on screen
// (the header pulse and the History badge are what report it).

/** Order-preserving dedupe of a list that may have come back from storage as junk. */
export function sanitizeTabIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/** Shape guard for the persisted value (usePersistedJsonState's validator). */
export function isTabIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string')
}

/**
 * Open `id` as a tab. Reopening a thread that is already open FOCUSES it rather than
 * adding a second tab, and leaves the strip's order alone — tabs that jumped to the
 * front on every visit would shuffle under the pointer mid-click.
 */
export function withTab(ids: readonly string[], id: string): string[] {
  const list = sanitizeTabIds(ids)
  return list.includes(id) ? list : [...list, id]
}

/**
 * Close `id` and say what to focus next.
 *
 * Closing the ACTIVE tab hands focus to its right-hand neighbour, falling back to the
 * left when it was last — the direction every tabbed editor uses, and the one that
 * keeps a left-to-right close-sweep on the same spot. Closing any other tab leaves
 * focus where it is. `activeId: null` means nothing is left to focus and the caller
 * should start a fresh thread.
 */
export function closeTab(
  ids: readonly string[],
  id: string,
  activeId: string | null
): { ids: string[], activeId: string | null } {
  const list = sanitizeTabIds(ids)
  const index = list.indexOf(id)
  if (index < 0) return { ids: list, activeId }

  const next = list.filter((x) => x !== id)
  if (activeId !== id) return { ids: next, activeId }

  return { ids: next, activeId: next[index] ?? next[index - 1] ?? null }
}
