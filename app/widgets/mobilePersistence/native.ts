import { jsonCopy, validateJournalRecord, type JournalRecord, type JournalStorage } from './journal'
import { nativePersistencePort, type NativePort } from './capability'
export { hasNativePersistence } from './capability'

interface Pending { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }
const brokers = new WeakMap<NativePort, Map<string, Pending>>()

/** Only the trusted top-level embed uses this object. Native checks the origin,
 * main-frame identity, authenticated account and widget scope independently. */
export function requestNativePersistence<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const port = nativePersistencePort()
  if (!port) return Promise.reject(new Error('Native widget storage is unavailable.'))
  let pending = brokers.get(port)
  if (!pending) {
    pending = new Map()
    brokers.set(port, pending)
    port.onmessage = (event: { data: string }) => {
      let message: { requestId?: string; result?: unknown; error?: string }
      try { message = JSON.parse(event.data) } catch { return }
      if (!message.requestId) return
      const request = pending!.get(message.requestId)
      if (!request) return
      pending!.delete(message.requestId)
      clearTimeout(request.timer)
      if (message.error) request.reject(new Error(message.error))
      else request.resolve(message.result)
    }
  }
  const requestId = crypto.randomUUID()
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending!.delete(requestId)
      reject(new Error('The widget storage did not confirm the save. Please retry.'))
    }, method === 'sync' || method === 'loadModule' ? 60_000 : method === 'loadPayload' ? 30_000 : 15_000)
    pending!.set(requestId, { resolve: value => resolve(value as T), reject, timer })
    try { port.postMessage(JSON.stringify({ ...params, requestId, method })) }
    catch (error) {
      clearTimeout(timer)
      pending!.delete(requestId)
      reject(error)
    }
  })
}
export const nativeJournalStorage: JournalStorage = {
  async read(ownerId, widgetId) {
    const record = await requestNativePersistence<JournalRecord | null>('read', { ownerId, widgetId })
    return record === null ? null : validateJournalRecord(record, ownerId, widgetId)
  },
  async compareAndSet(ownerId, widgetId, expectedSequence, record) {
    validateJournalRecord(record, ownerId, widgetId)
    return requestNativePersistence<boolean>('cas', { ownerId, widgetId, expectedSequence, record: jsonCopy(record) })
  }
}
