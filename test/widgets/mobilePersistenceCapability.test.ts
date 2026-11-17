// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hasNativePersistence, nativePersistencePort, type NativePort } from '~/widgets/mobilePersistence/capability'

// Detection sits on the first-visit runtime path. These sentinels make a future
// accidental dependency on either lazy implementation fail during collection.
vi.mock('~/widgets/mobilePersistence/native', () => { throw new Error('Port detection must not load the native broker') })
vi.mock('~/widgets/mobilePersistence/journal', () => { throw new Error('Port detection must not load the journal') })

afterEach(() => vi.unstubAllGlobals())

describe('lightweight native persistence detection', () => {
  it('supports server evaluation and an ordinary browser without a native port', () => {
    vi.stubGlobal('window', undefined)
    expect(nativePersistencePort()).toBeUndefined()
    expect(hasNativePersistence()).toBe(false)
    vi.stubGlobal('window', {})
    expect(hasNativePersistence()).toBe(false)
  })

  it('reads the current injected port without installing broker handlers or caching an earlier launch', () => {
    const first: NativePort = { postMessage: vi.fn(), onmessage: vi.fn() }
    const second: NativePort = { postMessage: vi.fn(), onmessage: null }
    const host: { nexowPersistence?: NativePort } = {}
    vi.stubGlobal('window', host)
    expect(hasNativePersistence()).toBe(false)
    host.nexowPersistence = first
    const listener = first.onmessage
    expect(nativePersistencePort()).toBe(first)
    expect(hasNativePersistence()).toBe(true)
    expect(first.onmessage).toBe(listener)
    expect(first.postMessage).not.toHaveBeenCalled()
    host.nexowPersistence = second
    expect(nativePersistencePort()).toBe(second)
    expect(hasNativePersistence()).toBe(true)
    expect(second.onmessage).toBeNull()
    delete host.nexowPersistence
    expect(hasNativePersistence()).toBe(false)
  })
})
