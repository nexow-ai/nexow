// useProfileRealtime: the live `profiles` row behind the public /<username>
// page.
//
// It is small, and every one of its branches is a bug that has a face: patching
// must MERGE (a partial UPDATE payload must not blank the fields it omits),
// re-seeding with the same id must NOT clobber fields already patched live (the
// SSR snapshot is older than the socket), a genuine id change must resubscribe
// under a new filter, and null must both clear and unsubscribe. The unmount case
// is here too — a leaked channel per visited profile is invisible until the tab
// has been open a while.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent, nextTick, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { useProfileRealtime } from '~/composables/account/useProfileRealtime'
import type { PublicProfile } from '~/types/profileFeed'

type Payload = Record<string, unknown>

const state = {
  channels: [] as string[],
  bindings: [] as Array<{ opts: Record<string, unknown>, cb: (payload: Payload) => void }>
}

const channelMock = {
  on: (_event: string, opts: Record<string, unknown>, cb: (payload: Payload) => void) => {
    state.bindings.push({ opts, cb })
    return channelMock
  },
  subscribe: () => channelMock
}

const removeChannel = vi.fn((_channel: unknown) => Promise.resolve('ok'))

const client = {
  channel: (topic: string) => {
    state.channels.push(topic)
    return channelMock
  },
  removeChannel
}

mockNuxtImport('useSupabaseClient', () => () => client)

function profile(over: Record<string, unknown> = {}): PublicProfile {
  return {
    id: 'p1',
    username: 'ada',
    display_name: 'Ada',
    avatar_url: null,
    description: 'hello',
    accent_color: null,
    ...over
  } as unknown as PublicProfile
}

const last = () => state.bindings[state.bindings.length - 1]!

describe('useProfileRealtime', () => {
  beforeEach(() => {
    state.channels = []
    state.bindings = []
    removeChannel.mockClear()
  })

  it('seeds from the SSR value and subscribes filtered on that id', () => {
    const source = ref<PublicProfile | null>(profile())
    const { profile: live } = useProfileRealtime(source)

    expect(live.value?.username).toBe('ada')
    expect(state.channels[0]).toMatch(/^profile-row-\d+$/)
    expect(last().opts).toEqual({
      event: 'UPDATE', schema: 'public', table: 'profiles', filter: 'id=eq.p1'
    })
  })

  it('starts subscribing once the SSR profile resolves from null', async () => {
    const source = ref<PublicProfile | null>(null)
    const { profile: live } = useProfileRealtime(source)
    expect(live.value).toBeNull()
    expect(state.channels).toEqual([])

    source.value = profile()
    await nextTick()
    expect(live.value?.id).toBe('p1')
    expect(state.channels).toHaveLength(1)
    expect(last().opts).toMatchObject({ filter: 'id=eq.p1' })
  })

  it('a partial UPDATE merges rather than replacing the row', () => {
    const source = ref<PublicProfile | null>(profile())
    const { profile: live } = useProfileRealtime(source)

    last().cb({ new: { id: 'p1', avatar_url: 'https://cdn.test/a.png' } })
    expect(live.value?.avatar_url).toBe('https://cdn.test/a.png')
    // Fields the payload omitted survive — this is the whole point of the merge.
    expect(live.value?.description).toBe('hello')
    expect(live.value?.username).toBe('ada')
  })

  it('re-seeding with the same id keeps fields the socket already patched', async () => {
    const source = ref<PublicProfile | null>(profile())
    const { profile: live } = useProfileRealtime(source)

    last().cb({ new: { id: 'p1', display_name: 'Ada L.' } })
    expect(live.value?.display_name).toBe('Ada L.')

    // A later SSR/navigation snapshot of the SAME profile is older than the
    // socket — adopting it wholesale would visibly revert the edit.
    source.value = profile({ display_name: 'Ada' })
    await nextTick()
    expect(live.value?.display_name).toBe('Ada L.')
    expect(state.channels).toHaveLength(1)
    expect(removeChannel).not.toHaveBeenCalled()
  })

  it('a different id replaces the profile and resubscribes under the new filter', async () => {
    const source = ref<PublicProfile | null>(profile())
    const { profile: live } = useProfileRealtime(source)

    source.value = profile({ id: 'p2', username: 'bob', description: null })
    await nextTick()

    expect(live.value?.id).toBe('p2')
    expect(live.value?.username).toBe('bob')
    expect(removeChannel).toHaveBeenCalledTimes(1)
    expect(state.channels).toHaveLength(2)
    expect(last().opts).toMatchObject({ filter: 'id=eq.p2' })

    // The new subscription drives the new row.
    last().cb({ new: { id: 'p2', accent_color: '#0f0' } })
    expect(live.value?.accent_color).toBe('#0f0')
  })

  it('clearing the source drops the profile and the channel', async () => {
    const source = ref<PublicProfile | null>(profile())
    const { profile: live } = useProfileRealtime(source)

    source.value = null
    await nextTick()
    expect(live.value).toBeNull()
    expect(removeChannel).toHaveBeenCalledTimes(1)

    // And coming back re-subscribes rather than reusing the dead channel.
    source.value = profile()
    await nextTick()
    expect(state.channels).toHaveLength(2)
  })

  it('accepts a getter as well as a ref', () => {
    const source = ref<PublicProfile | null>(profile({ id: 'p9' }))
    const { profile: live } = useProfileRealtime(() => source.value)
    expect(live.value?.id).toBe('p9')
    expect(last().opts).toMatchObject({ filter: 'id=eq.p9' })
  })

  it('unmounting removes the channel', async () => {
    const Harness = defineComponent({
      setup() {
        useProfileRealtime(ref<PublicProfile | null>(profile()))
        return () => null
      }
    })
    const wrapper = await mountSuspended(Harness)
    expect(state.channels).toHaveLength(1)
    wrapper.unmount()
    expect(removeChannel).toHaveBeenCalledTimes(1)
  })
})
