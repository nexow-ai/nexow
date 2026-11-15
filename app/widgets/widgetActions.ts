/** Structured operations on an existing live widget. No arbitrary code execution. */
export interface WidgetActionDescriptor {
  name: string
  title: string
  description: string
}
export interface WidgetActionReadout {
  observedAt: number
  data: unknown
  actions: WidgetActionDescriptor[]
}
export function boundedWidgetJson(value: unknown, limit = 12_000): unknown {
  const text = JSON.stringify(value ?? null)
  if (text.length > limit) throw new Error('Widget action data is too large')
  return JSON.parse(text)
}
export interface WidgetActionRuntime {
  request: (action?: string, input?: unknown, signal?: AbortSignal) => Promise<unknown>
}
const runtimes = new Map<string, WidgetActionRuntime>()
export function registerWidgetActions(id: string, runtime: WidgetActionRuntime): void { runtimes.set(id, runtime) }
export function unregisterWidgetActions(id: string, runtime: WidgetActionRuntime): void {
  if (runtimes.get(id) === runtime) runtimes.delete(id)
}
export async function requestWidgetAction(id: string, action?: string, input?: unknown, signal?: AbortSignal): Promise<unknown> {
  if (signal?.aborted) throw new DOMException('Action cancelled', 'AbortError')
  const runtime = runtimes.get(id)
  if (!runtime) throw new Error('Open the widget first. It has no running action interface.')
  return await runtime.request(action, input, signal)
}
