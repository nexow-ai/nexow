// @vitest-environment happy-dom
//
// Detection is the load-bearing part of the native layer: every control in
// Settings → Device, and every mic/camera/scan button in the app, renders or
// doesn't based on these probes. The two properties that matter are that a probe
// NEVER throws (a hardened browser can throw on a plain property read, and one
// throw would take out the whole settings panel) and that a missing API reads as
// false rather than undefined.
import { describe, it, expect, afterEach } from 'vitest'
import {
  NATIVE_CAPABILITIES,
  NATIVE_GROUP_ORDER,
  detectNativeSupport,
  isIos,
  isStandalonePwa,
  nativeCapabilitiesByGroup,
  nativeCapability,
  supportsNative
} from '~/native/capabilities'

/** Track what we bolt onto the happy-dom globals so each test can undo it. */
const added: { target: Record<string, unknown>, key: string }[] = []

function stub(target: object, key: string, value: unknown) {
  added.push({ target: target as Record<string, unknown>, key })
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
}

afterEach(() => {
  while (added.length) {
    const { target, key } = added.pop()!
    delete target[key]
  }
})

describe('the registry itself', () => {
  it('has a unique id, a group and an icon for every capability', () => {
    const ids = NATIVE_CAPABILITIES.map(c => c.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const cap of NATIVE_CAPABILITIES) {
      expect(cap.icon).toMatch(/^i-/)
      expect(NATIVE_GROUP_ORDER).toContain(cap.group)
    }
  })

  it('places every capability in exactly one rendered group', () => {
    // The Device tab renders group by group; a capability in no group would be
    // silently invisible there.
    const grouped = NATIVE_GROUP_ORDER.flatMap(g => nativeCapabilitiesByGroup(g))
    expect(grouped).toHaveLength(NATIVE_CAPABILITIES.length)
  })

  it('resolves a capability by id', () => {
    expect(nativeCapability('push')?.group).toBe('alerts')
    expect(nativeCapability('nope' as never)).toBeUndefined()
  })
})

describe('detectNativeSupport', () => {
  it('answers for every capability, always as a boolean', () => {
    const support = detectNativeSupport()
    for (const cap of NATIVE_CAPABILITIES) {
      expect(typeof support[cap.id]).toBe('boolean')
    }
  })

  it('reports false for an API this environment does not have', () => {
    // happy-dom has no NDEFReader, and that must read as false — not undefined,
    // which would make `v-if="isSupported('nfc')"` accidentally work.
    expect(supportsNative('nfc')).toBe(false)
  })

  it('picks up an API once it exists', () => {
    expect(supportsNative('badge')).toBe(false)
    stub(navigator, 'setAppBadge', () => Promise.resolve())
    expect(supportsNative('badge')).toBe(true)
  })

  it('detects wake lock, haptics and speech from their globals', () => {
    stub(navigator, 'wakeLock', { request: () => Promise.resolve({}) })
    stub(navigator, 'vibrate', () => true)
    stub(window, 'webkitSpeechRecognition', class {})
    expect(supportsNative('wakeLock')).toBe(true)
    expect(supportsNative('haptics')).toBe(true)
    // The prefixed constructor alone is enough — it's the only one Safari has.
    expect(supportsNative('speech')).toBe(true)
  })

  it('requires all three halves of push before claiming support', () => {
    // PushManager without a service worker (or without Notification) is a
    // browser that can subscribe and never show anything.
    stub(window, 'PushManager', class {})
    expect(supportsNative('push')).toBe(false)
    stub(navigator, 'serviceWorker', {})
    stub(window, 'Notification', class {})
    expect(supportsNative('push')).toBe(true)
  })

  it('never throws when a property read blows up', () => {
    // A cross-origin iframe or hardened browser can throw on plain access; an
    // unreadable capability must come back as an unusable one.
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      get() { throw new Error('blocked by policy') }
    })
    added.push({ target: navigator as unknown as Record<string, unknown>, key: 'storage' })
    expect(() => detectNativeSupport()).not.toThrow()
    expect(supportsNative('storagePersist')).toBe(false)
  })
})

describe('isStandalonePwa', () => {
  it('is false in a plain browser tab', () => {
    expect(isStandalonePwa()).toBe(false)
  })

  it('is true when the display mode says standalone', () => {
    stub(window, 'matchMedia', (q: string) => ({ matches: q.includes('standalone'), media: q }))
    expect(isStandalonePwa()).toBe(true)
  })

  it('falls back to navigator.standalone for iOS, which has no display-mode', () => {
    stub(window, 'matchMedia', () => ({ matches: false }))
    stub(navigator, 'standalone', true)
    expect(isStandalonePwa()).toBe(true)
  })
})

describe('isIos', () => {
  it('recognises an iPhone user agent', () => {
    stub(navigator, 'userAgent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')
    expect(isIos()).toBe(true)
  })

  it('recognises iPadOS, which reports itself as a Mac', () => {
    // The give-away is touch points: a real Mac reports 0.
    stub(navigator, 'userAgent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
    stub(navigator, 'platform', 'MacIntel')
    stub(navigator, 'maxTouchPoints', 5)
    expect(isIos()).toBe(true)
  })

  it('does not mistake a desktop Mac for iOS', () => {
    stub(navigator, 'userAgent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
    stub(navigator, 'platform', 'MacIntel')
    stub(navigator, 'maxTouchPoints', 0)
    expect(isIos()).toBe(false)
  })
})
