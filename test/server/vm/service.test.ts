// @vitest-environment node
//
// Exercises the VM state machine end to end against the in-memory stub provider and a
// tiny fake of the Supabase query builder (only the chains service.ts actually uses).
// Proves: launch → running, time metering debits credits (clamped, ceil-once), hibernate
// = snapshot + delete, resume = rebuild from snapshot + drop it, remove = destroy both,
// ownership is enforced, and an exhausted balance can't afford the next minute.

import { beforeEach, describe, expect, it, vi } from 'vitest'

// The widget Stats tab's activity log (0206): asserted on, never written.
const activity = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }))
vi.mock('../../../server/utils/widgetActivity', () => ({
  logWidgetActivity: (row: Record<string, unknown>) => { activity.rows.push(row) },
  flushWidgetActivity: async () => {}
}))

// service.ts uses the Nitro auto-imports createError + useRuntimeConfig at runtime.
;(globalThis as unknown as { createError: unknown }).createError = (e: { statusCode?: number; statusMessage?: string }) =>
  Object.assign(new Error(e?.statusMessage || 'error'), e)
;(globalThis as unknown as { useRuntimeConfig: unknown }).useRuntimeConfig = () => ({ public: {} })

const {
  launchVm, meterRunningVm, suspendVm, resumeVm, removeVm, removeVmByKey, getOwnedVm, listVms, vmConsole, setSuspendMode
} = await import('../../../server/utils/vm/service')
const { stubProvider } = await import('../../../server/utils/vm/providers/stub')

interface Row { [k: string]: unknown; id: string; user_id: string; status: string }

function fakeDb(balance = 100_000) {
  const vms: Row[] = []
  const accounts = new Map<string, number>()
  let seq = 0
  const usedKeys = new Set<string>()

  function matcher(filters: Array<[string, unknown]>) {
    return (r: Row) => filters.every(([c, v]) => (c.startsWith('!') ? r[c.slice(1)] !== v : r[c] === v))
  }

  function from(table: string) {
    const filters: Array<[string, unknown]> = []
    let op: 'select' | 'insert' | 'update' = 'select'
    let payload: Record<string, unknown> | null = null
    let countMode = false
    const rowsFor = () => (table === 'virtual_machines' ? vms : [])

    const settle = (mode: 'single' | 'maybe' | 'list') => {
      if (table === 'credit_accounts') {
        const uid = filters.find((f) => f[0] === 'user_id')?.[1] as string
        return { data: { balance: accounts.get(uid) ?? 0 }, error: null }
      }
      if (op === 'insert') {
        const row: Row = { id: `vm-${++seq}`, status: 'provisioning', session_charged: 0, attempts: 0, ...(payload as object) } as unknown as Row
        vms.push(row)
        return { data: row, error: null }
      }
      if (op === 'update') {
        const r = vms.find(matcher(filters))
        if (r && payload) Object.assign(r, payload)
        return { data: r ?? null, error: null }
      }
      const found = rowsFor().filter(matcher(filters))
      if (mode === 'list') return { data: found, error: null }
      return { data: found[0] ?? null, error: null }
    }

    const builder: Record<string, unknown> = {
      select(_cols?: unknown, opts?: { count?: string; head?: boolean }) { if (opts?.count) countMode = true; return builder },
      insert(row: Record<string, unknown>) { op = 'insert'; payload = row; return builder },
      update(row: Record<string, unknown>) { op = 'update'; payload = row; return builder },
      eq(c: string, v: unknown) { filters.push([c, v]); return builder },
      neq(c: string, v: unknown) { filters.push([`!${c}`, v]); return builder },
      order() { return builder },
      limit() { return builder },
      single: async () => settle('single'),
      maybeSingle: async () => settle('maybe'),
      then(resolve: (v: unknown) => void) {
        resolve(countMode ? { count: rowsFor().filter(matcher(filters)).length, error: null } : settle('list'))
      }
    }
    return builder
  }

  async function rpc(name: string, args: Record<string, unknown>) {
    if (name === 'debit_credits') {
      const uid = args.p_user_id as string
      const key = args.p_idempotency_key as string
      if (usedKeys.has(key)) return { data: accounts.get(uid) ?? 0, error: null }
      usedKeys.add(key)
      const bal = accounts.get(uid) ?? 0
      const charge = Math.min(Math.max(Number(args.p_amount) || 0, 0), bal)
      accounts.set(uid, bal - charge)
      return { data: bal - charge, error: null }
    }
    return { data: null, error: null }
  }

  accounts.set('u1', balance)
  return { from, rpc, _vms: vms, _accounts: accounts } as unknown as import('@supabase/supabase-js').SupabaseClient<import('~/types/database.types').Database> & { _vms: Row[]; _accounts: Map<string, number> }
}

describe('VM service state machine', () => {
  let stub: ReturnType<typeof stubProvider>
  let db: ReturnType<typeof fakeDb>
  let deps: { supabase: ReturnType<typeof fakeDb>; resolveProvider: () => ReturnType<typeof stubProvider> }

  beforeEach(() => {
    stub = stubProvider()
    db = fakeDb(100_000)
    deps = { supabase: db, resolveProvider: () => stub } as never
  })

  it('launches a PC to running with a server and a priced rate', async () => {
    const vm = await launchVm(deps as never, { userId: 'u1', vmKey: 'k1', os: 'ubuntu', size: 'small', suspendMode: 'hibernate' })
    expect(vm.status).toBe('running')
    expect(vm.server_id).toBeTruthy()
    expect(vm.price_cents_per_hour).toBeGreaterThan(0)
    expect(stub.machines.size).toBe(1)
    expect((await listVms(deps as never, 'u1')).length).toBe(1)
  })

  it('hibernate → snapshot kept + server deleted; resume → rebuilt from snapshot + snapshot dropped', async () => {
    const vm = await launchVm(deps as never, { userId: 'u1', vmKey: 'k1', os: 'ubuntu', size: 'small', suspendMode: 'hibernate' })
    await suspendVm(deps as never, 'u1', vm.id)
    let row = await getOwnedVm(deps as never, 'u1', vm.id)
    expect(row.status).toBe('off')
    expect(row.server_id).toBeNull()
    expect(row.snapshot_id).toBeTruthy()
    expect(stub.machines.size).toBe(0)
    expect(stub.snapshots.size).toBe(1)

    await resumeVm(deps as never, 'u1', vm.id)
    row = await getOwnedVm(deps as never, 'u1', vm.id)
    expect(row.status).toBe('running')
    expect(row.server_id).toBeTruthy()
    expect(row.snapshot_id).toBeNull()
    expect(stub.machines.size).toBe(1)
    expect(stub.snapshots.size).toBe(0) // running disk holds the state; idle storage stops
  })

  it('keep_alive stop powers off but keeps the server', async () => {
    const vm = await launchVm(deps as never, { userId: 'u1', vmKey: 'k2', os: 'ubuntu', size: 'small', suspendMode: 'keep_alive' })
    await suspendVm(deps as never, 'u1', vm.id)
    const row = await getOwnedVm(deps as never, 'u1', vm.id)
    expect(row.status).toBe('off')
    expect(row.server_id).toBeTruthy() // kept
    expect(stub.machines.size).toBe(1)
  })

  it('meters running time: debits the balance and advances session_charged', async () => {
    const vm = await launchVm(deps as never, { userId: 'u1', vmKey: 'k1', os: 'ubuntu', size: 'small', suspendMode: 'hibernate' })
    // Pretend it has been running 30 minutes.
    const row = await getOwnedVm(deps as never, 'u1', vm.id)
    row.running_since = new Date(Date.now() - 30 * 60_000).toISOString()
    const { balance, affordNext } = await meterRunningVm(deps as never, row)
    expect(balance).toBeLessThan(100_000)
    expect(affordNext).toBe(true)
    const after = await getOwnedVm(deps as never, 'u1', vm.id)
    expect(Number(after.session_charged)).toBeGreaterThan(0)
  })

  it('files each metered charge under the PC\'s vm key for its widget\'s Stats tab', async () => {
    activity.rows = []
    const vm = await launchVm(deps as never, { userId: 'u1', vmKey: 'k1', os: 'ubuntu', size: 'small', suspendMode: 'hibernate' })
    const row = await getOwnedVm(deps as never, 'u1', vm.id)
    row.running_since = new Date(Date.now() - 30 * 60_000).toISOString()
    row.last_metered_at = row.running_since
    await meterRunningVm(deps as never, row)
    const after = await getOwnedVm(deps as never, 'u1', vm.id)
    const charge = activity.rows.find((r) => r.kind === 'vm-run')!
    expect(charge).toMatchObject({ userId: 'u1', scopeKey: 'vm:k1', category: 'compute', status: 'ok', credits: Number(after.session_charged) })
    // A 30-minute catch-up is always listed, not just counted.
    expect(charge.detail).toBe(true)
    expect(charge.details).toMatchObject({ vmId: vm.id, os: 'ubuntu', size: 'small', sessionMinutes: 30 })
  })

  it('clamps the charge and reports it cannot afford the next minute when drained', async () => {
    db = fakeDb(1)
    deps = { supabase: db, resolveProvider: () => stub } as never
    const vm = await launchVm(deps as never, { userId: 'u1', vmKey: 'k1', os: 'ubuntu', size: 'large', suspendMode: 'hibernate' })
    const row = await getOwnedVm(deps as never, 'u1', vm.id)
    row.running_since = new Date(Date.now() - 120 * 60_000).toISOString()
    const { balance, affordNext } = await meterRunningVm(deps as never, row)
    expect(balance).toBe(0) // clamped, never negative
    expect(affordNext).toBe(false)
  })

  it('remove destroys the server and snapshot and tombstones the row', async () => {
    const vm = await launchVm(deps as never, { userId: 'u1', vmKey: 'k1', os: 'ubuntu', size: 'small', suspendMode: 'hibernate' })
    await suspendVm(deps as never, 'u1', vm.id) // creates a snapshot, deletes server
    await removeVm(deps as never, 'u1', vm.id)
    const row = (db._vms.find((r) => r.id === vm.id))!
    expect(row.status).toBe('removed')
    expect(stub.machines.size).toBe(0)
    expect(stub.snapshots.size).toBe(0)
  })

  it('enforces ownership', async () => {
    const vm = await launchVm(deps as never, { userId: 'u1', vmKey: 'k1', os: 'ubuntu', size: 'small', suspendMode: 'hibernate' })
    await expect(getOwnedVm(deps as never, 'someone-else', vm.id)).rejects.toThrow()
    const before = JSON.stringify(db._vms)
    for (const [name, run] of Object.entries({
      vmConsole: () => vmConsole(deps as never, 'someone-else', vm.id),
      setSuspendMode: () => setSuspendMode(deps as never, 'someone-else', vm.id, 'keep_alive'),
      suspendVm: () => suspendVm(deps as never, 'someone-else', vm.id),
      resumeVm: () => resumeVm(deps as never, 'someone-else', vm.id),
      removeVm: () => removeVm(deps as never, 'someone-else', vm.id)
    })) {
      await expect(run(), name).rejects.toThrow()
    }
    expect(await removeVmByKey(deps as never, 'someone-else', 'k1')).toBeNull()
    expect(await listVms(deps as never, 'someone-else')).toEqual([])
    // Nothing about the owner's PC moved, and its machine still exists.
    expect(JSON.stringify(db._vms)).toBe(before)
    expect(stub.machines.size).toBe(1)
  })
})
