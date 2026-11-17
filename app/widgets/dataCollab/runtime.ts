import type { DataItem, DataSessionInfo, DataUpdate } from './contracts'
import { dataRpc, itemId, stateOf, stateUpdates } from './contracts'

/** One frame's observed revision set. Remote notifications never advance it:
 * that would silently approve writing over changes the widget has not read. */
export class WidgetDataRuntime {
  private observed = new Map<string, DataItem>()
  private pending: Promise<unknown> = Promise.resolve()
  private active = true
  constructor(private client: unknown, readonly sessionId: string, private fault: (error: Error) => void, private scopeValid: () => boolean = () => true,
    private persistence?: { info: () => Promise<DataSessionInfo>, commit: (updates: DataUpdate[]) => Promise<DataItem[]> }) {}
  dispose() { this.active = false }
  drain() { return this.pending }
  private ensure() { if (!this.active || !this.scopeValid()) throw new Error('access_revoked') }
  async info() {
    this.ensure()
    try { const info = await (this.persistence ? this.persistence.info() : dataRpc<DataSessionInfo>(this.client, 'widget_data_info', { p_session: this.sessionId })); this.ensure(); return info }
    catch (error) { this.fault(error instanceof Error ? error : new Error('access_revoked')); throw error }
  }
  async state() {
    const info = await this.info()
    for (const item of info.items.filter(i => i.kind === 'state')) this.observed.set(itemId(item), item)
    return stateOf(info.items)
  }
  async store(method: string, key: string, value?: unknown) {
    this.ensure()
    if (method === 'get' || method === 'list') {
      const info = await this.info()
      const rows = info.items.filter(i => i.kind === 'store' && (method === 'list' || i.key === key))
      for (const item of rows) this.observed.set(itemId(item), item)
      if (method === 'get') return rows.find(i => !i.deleted)?.value ?? null
      return rows.filter(i => !i.deleted).map(i => ({ key: i.key, value: i.value, updatedAt: Date.parse(i.updated_at) }))
    }
    if (!['put', 'delete'].includes(method)) throw new Error('Unknown store operation')
    if (!key || key.length > 200 || ['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('Invalid data key')
    await this.enqueue(() => this.commit([{ kind: 'store', key, value: method === 'delete' ? null : value, deleted: method === 'delete', expectedRev: this.observed.get('store:' + key)?.rev ?? 0 }]))
    return true
  }
  writeState(state: Record<string, unknown>) {
    // Compute against the previous successful write *inside* the queue.
    return this.enqueue(() => this.commit(stateUpdates([...this.observed.values()], state)))
  }
  write(updates: DataUpdate[]) { return this.enqueue(() => this.commit(updates)) }
  private enqueue(job: () => Promise<unknown>) {
    const result = this.pending.then(job)
    this.pending = result.catch(() => {})
    return result
  }
  private async commit(updates: DataUpdate[]) {
    this.ensure()
    if (!updates.length) return
    try {
      const rows = await (this.persistence ? this.persistence.commit(updates) : dataRpc<DataItem[]>(this.client, 'widget_data_write', { p_session: this.sessionId, p_updates: updates }))
      this.ensure()
      for (const item of rows) this.observed.set(itemId(item), item)
    } catch (error) { this.fault(error instanceof Error ? error : new Error('Could not save shared data')); throw error }
  }
}
