// Client-side view of the signed-in user's PCs (virtual_machines), plus the callers for
// the /api/vms routes. A singleton shared by every PcEmbed on the canvas: one Realtime
// subscription mirrors the owner's rows (owner-select RLS is the delivery boundary), and
// PcEmbed resolves its own machine by the vmId stamped in its widget code (vm_key).
//
// Realtime is advisory (the user_docs / build-jobs precedent): any event triggers a
// refetch of the slim list rather than trusting the payload. Resubscribes on socket loss
// and refetches on wake so the status a widget shows never freezes.

import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { VmConsole, VmOs, VmSize, VmSuspendMode } from '~/widgets/vm/types'
import { VM_TERMS_VERSION } from '~/widgets/vm/terms'
import { onWake } from '~/sync/wake'
import { InsufficientCreditsError } from '~/codegen/credits'

export type VmRow = Database['public']['Tables']['virtual_machines']['Row']

const vms = ref<VmRow[]>([])
const loaded = ref(false)
let channel: RealtimeChannel | null = null
let channelUserId: string | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null
let started = false

function scheduleRefresh(): void {
  if (refreshTimer) return
  refreshTimer = setTimeout(() => {
    refreshTimer = null
    void refresh()
  }, 250)
}

async function refresh(): Promise<void> {
  try {
    const { vms: rows } = await $fetch<{ vms: VmRow[] }>('/api/vms')
    vms.value = rows
    loaded.value = true
  } catch {
    // leave the last good list in place on a transient error
  }
}

function mapError(err: unknown): never {
  const e = err as { statusCode?: number; data?: { data?: { error?: string } } ; response?: { status?: number; _data?: { data?: { error?: string } } } }
  const status = e?.statusCode ?? e?.response?.status
  const code = e?.data?.data?.error ?? e?.response?._data?.data?.error
  if (status === 402 || code === 'insufficient_credits') {
    void useCredits().refresh()
    throw new InsufficientCreditsError()
  }
  throw err as Error
}

export function useVirtualMachines() {
  const supabase = useSupabaseClient<Database>()
  const user = useSupabaseUser()

  function subscribe(userId: string): void {
    channelUserId = userId
    const ch = supabase
      .channel(`virtual-machines:${userId}:${Date.now()}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'virtual_machines', filter: `user_id=eq.${userId}` },
        () => scheduleRefresh()
      )
    channel = ch
    ch.subscribe((status) => {
      if (channel !== ch) return
      if (status === 'SUBSCRIBED') void refresh()
    })
  }

  /** Begin mirroring the current user's PCs. Idempotent; safe to call from every PcEmbed. */
  function start(): void {
    const userId = user.value?.id
    if (!userId || started) return
    started = true
    subscribe(userId)
    void refresh()
    onWake(() => {
      if (channelUserId) void refresh()
    })
  }

  function byKey(vmKey: string): VmRow | undefined {
    return vms.value.find((v) => v.vm_key === vmKey && v.status !== 'removed')
  }

  async function launch(input: { os: VmOs; size: VmSize; suspendMode: VmSuspendMode; username?: string; password?: string }): Promise<VmRow> {
    try {
      const { vm } = await $fetch<{ vm: VmRow }>('/api/vms', { method: 'POST', body: input })
      await refresh()
      return vm
    } catch (err) {
      mapError(err)
    }
  }

  async function openConsole(id: string): Promise<VmConsole> {
    const { console: c } = await $fetch<{ console: VmConsole }>('/api/vms/console', { method: 'POST', body: { id } })
    return c
  }

  async function power(id: string, action: 'stop' | 'start'): Promise<VmRow> {
    try {
      const { vm } = await $fetch<{ vm: VmRow }>('/api/vms/power', { method: 'POST', body: { id, action } })
      await refresh()
      return vm
    } catch (err) {
      mapError(err)
    }
  }

  async function setMode(id: string, suspendMode: VmSuspendMode): Promise<VmRow> {
    const { vm } = await $fetch<{ vm: VmRow }>('/api/vms/mode', { method: 'POST', body: { id, suspendMode } })
    await refresh()
    return vm
  }

  async function remove(id: string): Promise<void> {
    await $fetch<unknown>('/api/vms/remove', { method: 'POST', body: { id } })
    await refresh()
  }

  async function acceptTerms(): Promise<void> {
    await $fetch<unknown>('/api/vms/terms', { method: 'POST', body: { version: VM_TERMS_VERSION } })
  }

  /** Permanently remove the PC backing a widget, resolved by the vmId in its code. Used by
   *  the Library-entry delete hook, which has the widget code but not the DB id. No-op if
   *  no live machine matches (already gone). */
  async function removeByKey(vmKey: string): Promise<void> {
    let row = byKey(vmKey)
    if (!row) {
      await refresh()
      row = byKey(vmKey)
    }
    if (row) await remove(row.id)
  }

  return { vms, loaded, start, byKey, refresh, launch, openConsole, power, setMode, remove, removeByKey, acceptTerms }
}
