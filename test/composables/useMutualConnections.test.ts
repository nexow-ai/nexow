import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useMutualConnections } from '~/composables/community/useMutualConnections'
const state = vi.hoisted(() => ({ owner: null as unknown as { value: string | null }, rpc: vi.fn() }))
mockNuxtImport('useAuth', () => () => ({ userId: state.owner }))
mockNuxtImport('useSupabaseClient', () => () => ({ rpc: state.rpc }))
const connection = { profile_id: 'target', friends: [{ id: 'friend', username: 'friend' }], friends_count: 1, followed_by: [], followed_by_count: 0 }
beforeEach(() => {
  state.owner = ref<string | null>('alice')
  state.rpc.mockReset().mockResolvedValue({ data: [connection], error: null })
})
describe('mutual connections', () => {
  it('batches and bounds all cards in one viewer-relative request', async () => {
    const scope = effectScope(); const api = scope.run(() => useMutualConnections())!
    await api.load(['alice', ...Array.from({ length: 35 }, (_, i) => `person-${i}`), 'person-1'])
    expect(state.rpc).toHaveBeenCalledTimes(1)
    expect(state.rpc.mock.calls[0]![1].p_profiles).toHaveLength(24)
    expect(api.connections.value.target!.friendsCount).toBe(1)
    scope.stop()
  })
  it('drops an in-flight previous account result and clears visible context at account switch', async () => {
    let resolve!: (v: unknown) => void
    state.rpc.mockReturnValue(new Promise(r => { resolve = r }))
    const scope = effectScope(); const api = scope.run(() => useMutualConnections())!
    const pending = api.load(['target'])
    state.owner.value = 'bob'; await nextTick()
    resolve({ data: [connection], error: null }); await pending
    expect(api.connections.value).toEqual({})
    state.owner.value = null; await nextTick(); await api.load(['target'])
    expect(state.rpc).toHaveBeenCalledTimes(1)
    scope.stop()
  })
})
