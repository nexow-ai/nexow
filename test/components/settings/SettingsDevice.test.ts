// Settings → This device. "The API exists" is not the same as "this makes sense
// here": desktop Chrome exposes navigator.vibrate, DeviceMotionEvent and
// screen.orientation.lock, so a laptop used to be offered "shake to report a bug",
// vibration, and a landscape lock that only installed apps honour. These tests pin
// the extra gates — a touch-first device (coarse pointer) for the phone-only rows,
// plus the installed app for the orientation lock — and that the capability
// inventory is folded away rather than spread across the page.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, computed } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import SettingsDevice from '~/components/settings/SettingsDevice.vue'

const caps = {
  haptics: ref(true),
  motion: ref(true),
  orientationLock: ref(true),
  standalone: ref(false)
}

mockNuxtImport('useHaptics', () => () => ({
  hapticsEnabled: ref(true),
  hapticsAvailable: computed(() => caps.haptics.value),
  haptic: vi.fn(),
  silence: vi.fn()
}))

mockNuxtImport('useShakeGesture', () => () => ({
  shakeEnabled: ref(false),
  shakeSupported: computed(() => caps.motion.value),
  shakePermission: ref('prompt'),
  requestShakePermission: vi.fn(async () => true),
  startShakeWatch: vi.fn(),
  stopShakeWatch: vi.fn()
}))

mockNuxtImport('useDeviceSensors', () => () => ({
  orientationLockSupported: computed(() => caps.orientationLock.value),
  orientationLocked: ref(false),
  lockOrientation: vi.fn(async () => true),
  unlockOrientation: vi.fn(),
  startNetworkWatch: vi.fn()
}))

mockNuxtImport('useWakeLock', () => () => ({
  keepAwake: ref(false),
  wakeLockActive: ref(false),
  wakeLockSupported: ref(true),
  startWakeLockManager: vi.fn()
}))

mockNuxtImport('usePushNotifications', () => () => ({
  pushSupported: ref(false),
  pushSubscribed: ref(false),
  pushBlockedBy: ref('unsupported'),
  pushTopics: ref([]),
  pushBusy: ref(false),
  refreshPushState: vi.fn(async () => {}),
  subscribePush: vi.fn(),
  unsubscribePush: vi.fn(),
  savePushTopics: vi.fn(),
  sendTestPush: vi.fn()
}))

mockNuxtImport('useNativeCapabilities', () => () => ({
  supported: ref({ haptics: true, motion: true, wakeLock: true }),
  permissions: ref({}),
  standalone: caps.standalone,
  ios: ref(false),
  probed: ref(true),
  refresh: vi.fn(),
  refreshPermissions: vi.fn(async () => {}),
  isSupported: () => true,
  isUsable: () => true,
  permission: () => 'unknown',
  unavailableReason: () => 'none'
}))

let coarse = false
const realMatchMedia = window.matchMedia

beforeEach(() => {
  caps.haptics.value = true
  caps.motion.value = true
  caps.orientationLock.value = true
  caps.standalone.value = false
  coarse = false
  window.matchMedia = ((query: string) => ({
    matches: query.includes('pointer: coarse') ? coarse : false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false
  })) as unknown as typeof window.matchMedia
})

afterEach(() => {
  window.matchMedia = realMatchMedia
})

const stubs = {
  SettingsInstall: true,
  SettingsNativeApps: true,
  NativeCapabilityList: true,
  NativeScanModal: true
}

const mount = () => mountSuspended(SettingsDevice, { global: { stubs } })

describe('SettingsDevice — phone-only rows', () => {
  it('hides vibration, shake and the landscape lock on a desktop browser that "supports" them', async () => {
    const w = await mount()
    expect(w.find('[data-testid="device-haptics"]').exists()).toBe(false)
    expect(w.find('[data-testid="device-shake"]').exists()).toBe(false)
    expect(w.find('[data-testid="device-orientation"]').exists()).toBe(false)
    // The whole section goes when it would be empty.
    expect(w.find('[data-testid="device-feedback"]').exists()).toBe(false)
    // What does work on a desktop stays.
    expect(w.text()).toContain('Keep the screen awake')
  })

  it('shows vibration and shake on a touch-first device', async () => {
    coarse = true
    const w = await mount()
    expect(w.find('[data-testid="device-haptics"]').exists()).toBe(true)
    expect(w.find('[data-testid="device-shake"]').exists()).toBe(true)
  })

  it('still hides vibration on a touch device without the Vibration API (iPhone)', async () => {
    coarse = true
    caps.haptics.value = false
    const w = await mount()
    expect(w.find('[data-testid="device-haptics"]').exists()).toBe(false)
    expect(w.find('[data-testid="device-shake"]').exists()).toBe(true)
  })

  it('offers the landscape lock only inside the installed app', async () => {
    coarse = true
    const inBrowser = await mount()
    expect(inBrowser.find('[data-testid="device-orientation"]').exists()).toBe(false)

    caps.standalone.value = true
    const installed = await mount()
    expect(installed.find('[data-testid="device-orientation"]').exists()).toBe(true)
  })
})

describe('SettingsDevice — the capability inventory', () => {
  it('is folded behind a disclosure, closed by default, with a count in its summary', async () => {
    const w = await mount()
    const details = w.find('details[data-testid="device-capabilities"]')
    expect(details.exists()).toBe(true)
    expect(details.attributes('open')).toBeUndefined()
    expect(details.find('summary').text()).toMatch(/\d+ of \d+ available in this browser/)
  })
})
