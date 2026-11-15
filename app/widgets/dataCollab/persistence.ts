type Flush = () => Promise<unknown> | undefined
const frames = new Map<string, Set<Flush>>()

/** Several live surfaces may show one source widget. Drain every mounted frame
 * before ending its session, so the final snapshot includes debounced edits. */
export function registerWidgetDataFlush(id: string, flush: Flush) {
  const entries = frames.get(id) ?? new Set<Flush>()
  entries.add(flush); frames.set(id, entries)
  return () => { entries.delete(flush); if (!entries.size) frames.delete(id) }
}
export async function drainWidgetData(id: string) {
  await Promise.all([...(frames.get(id) ?? [])].map(flush => flush()))
}
