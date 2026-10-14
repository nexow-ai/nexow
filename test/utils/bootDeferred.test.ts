// @vitest-environment happy-dom
//
// startWhenBooted — account-scoped background services start AFTER the workspace is up,
// not the instant the session claims appear (which is the start of the cloud pull).
// The contract it must keep from the `watch(userId, ...)` it replaces: sign-out stops,
// a different account starts, and re-hydrating the SAME account never restarts.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import { startWhenBooted, BOOT_DEFER_DEADLINE_MS } from '~/utils/bootDeferred'
import { setBootState, __resetAppBoot } from '~/composables/account/useAppBoot'

const settle = () => vi.advanceTimersByTimeAsync(BOOT_DEFER_DEADLINE_MS + 50)

let userId = ref<string | null>(null)
let start = vi.fn<(id: string) => void>()
let stop = vi.fn<() => void>()
let unwatch: (() => void) | null = null

beforeEach(() => {
  vi.useFakeTimers()
  __resetAppBoot()
  userId = ref<string | null>(null)
  start = vi.fn()
  stop = vi.fn()
})

afterEach(() => {
  unwatch?.()
  unwatch = null
  vi.useRealTimers()
})

const run = () => { unwatch = startWhenBooted(userId, start, stop) }

describe('startWhenBooted', () => {
  it('does not start while the app is still booting, however long that takes', async () => {
    userId.value = 'u1'
    setBootState('hydrating')
    run()
    await settle()
    expect(start).not.toHaveBeenCalled()
  })

  it('starts once the boot is ready and an idle slice (or the deadline) passes — not before', async () => {
    userId.value = 'u1'
    setBootState('hydrating')
    run()

    setBootState('ready')
    await Promise.resolve()
    expect(start).not.toHaveBeenCalled() // waits for idle: it must not join the mount burst

    await settle()
    expect(start).toHaveBeenCalledTimes(1)
    expect(start).toHaveBeenCalledWith('u1')
  })

  it('starts for an account that signs in after the app is already ready', async () => {
    setBootState('ready')
    run()
    userId.value = 'u1'
    await settle()
    expect(start).toHaveBeenCalledWith('u1')
  })

  it('stops immediately when signed out, and cancels a start still waiting for idle', async () => {
    userId.value = 'u1'
    setBootState('ready')
    run()
    stop.mockClear()

    userId.value = null
    await Promise.resolve()
    expect(stop).toHaveBeenCalledTimes(1)

    await settle()
    expect(start).not.toHaveBeenCalled()
  })

  it('does not start for an id that was replaced while it waited', async () => {
    userId.value = 'u1'
    setBootState('ready')
    run()
    userId.value = 'u2'
    await settle()
    expect(start.mock.calls).toEqual([['u2']])
  })

  it('starts the new account when the account changes after the first start', async () => {
    userId.value = 'u1'
    setBootState('ready')
    run()
    await settle()

    userId.value = 'u2'
    await settle()
    expect(start.mock.calls).toEqual([['u1'], ['u2']])
  })

  it('does not restart the same account when the boot re-hydrates (reload-free switch)', async () => {
    userId.value = 'u1'
    setBootState('ready')
    run()
    await settle()

    setBootState('hydrating')
    await settle()
    setBootState('ready')
    await settle()
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('starts again when the same account signs out and back in', async () => {
    userId.value = 'u1'
    setBootState('ready')
    run()
    await settle()

    userId.value = null
    await Promise.resolve()
    userId.value = 'u1'
    await settle()
    expect(start).toHaveBeenCalledTimes(2)
  })

  it('calls stop straight away when there is no account yet, like the watch it replaces', () => {
    run()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(start).not.toHaveBeenCalled()
  })
})
