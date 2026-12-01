// "Where your data and prompts go" — the card that answers the question people
// actually open a security panel to ask.
//
// The thing that can go wrong here is not a crash, it is a comfortable lie. The
// card must describe the mode the account is ACTUALLY in on two INDEPENDENT axes
// (whose AI key pays, and where the workspace lives), it must name where the BYOK
// key is sealed — which differs between the two storage modes — and it must state
// the limit of whichever mode it just praised. So every test below pins a
// combination and checks the card describes that combination and no other.
//
// It changes nothing itself: one button hands off to Connections → AI (the model
// keys), the other scrolls to the privacy switch (storage).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { computed, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import SecurityAiKeyCard from '~/components/account/SecurityAiKeyCard.vue'
import { setStorageMode, type StorageMode } from '~/sync/mode'

const { openSettingsMock, openVenueConnectorMock } = vi.hoisted(() => ({
  openSettingsMock: vi.fn((_tab?: string) => {}),
  openVenueConnectorMock: vi.fn((_tab: string) => {})
}))

const aiMode = ref<'private' | 'platform'>('private')
const apiKey = ref('')
const appLockEnabled = ref(false)

mockNuxtImport('useApiKey', () => () => ({ mode: aiMode }))
// The picked own-key model has its key on this device.
mockNuxtImport('useBuilderProvider', () => () => ({ privateReady: computed(() => !!apiKey.value) }))

mockNuxtImport('useSettings', () => () => ({
  settingsOpen: ref(false),
  settingsTab: ref('security'),
  openSettings: openSettingsMock
}))

mockNuxtImport('useVenueConnectorLink', () => () => ({
  openVenueConnector: vi.fn(),
  openConnectorsTab: openVenueConnectorMock
}))

mockNuxtImport('useAppLock', () => () => ({
  enabled: appLockEnabled,
  locked: ref(false),
  status: ref('unlocked')
}))

// Not read by this card — this is the surface the security-alerts plugin touches
// while the (signed-out) test app boots.
mockNuxtImport('useSecurityCenter', () => () => ({
  onEvent: vi.fn(() => () => {}),
  startLive: vi.fn(),
  stopLive: vi.fn(),
  load: vi.fn(async () => {}),
  reset: vi.fn()
}))

interface Scenario {
  ai?: 'private' | 'platform'
  key?: string
  storage?: StorageMode
  appLock?: boolean
}

function mount({ ai = 'private', key = '', storage = 'local', appLock = false }: Scenario = {}) {
  aiMode.value = ai
  apiKey.value = key
  appLockEnabled.value = appLock
  setStorageMode(storage)
  return mountSuspended(SecurityAiKeyCard)
}

beforeEach(() => {
  openSettingsMock.mockClear()
  openVenueConnectorMock.mockClear()
})

afterEach(() => {
  // The storage mode is a module-level singleton; leave it as the pre-auth default.
  setStorageMode('local')
})

describe('AccountSecurityAiKeyCard — the AI axis', () => {
  it('describes private mode and warns when there is no key to run it with', async () => {
    const w = await mount({ ai: 'private', key: '' })
    expect(w.text()).toContain('Private AI — your own key')
    expect(w.text()).toContain('Our servers never see them')
    expect(w.text()).toContain('needs its API key on this device')
    expect(w.find('[name="i-lucide-key-round"]').exists()).toBe(true)
    // With no key there is nothing to say about where it is kept.
    expect(w.text()).not.toContain('encrypted at rest on this device')
  })

  it('describes platform mode, and never claims the private one', async () => {
    const w = await mount({ ai: 'platform' })
    expect(w.text()).toContain('Platform AI — our key')
    expect(w.text()).toContain('meters the cost in credits')
    expect(w.text()).not.toContain('Private AI — your own key')
    expect(w.text()).not.toContain('needs its API key on this device')
    expect(w.find('[name="i-lucide-server"]').exists()).toBe(true)
  })

  it('states the limit of whichever AI mode it just described', async () => {
    const priv = await mount({ ai: 'private', key: 'sk-ant-test' })
    expect(priv.text()).toContain('it does not hide them from the model provider')

    const platform = await mount({ ai: 'platform' })
    expect(platform.text()).toContain('your prompt text passes through our server')
    expect(platform.text()).not.toContain('it does not hide them from the model provider')
  })
})

describe('AccountSecurityAiKeyCard — the storage axis', () => {
  it('names device-only storage and what it costs', async () => {
    const w = await mount({ storage: 'local' })
    expect(w.text()).toContain('Device-only storage')
    expect(w.text()).toContain('bots, agents and your other devices are paused')
    expect(w.find('[name="i-lucide-hard-drive"]').exists()).toBe(true)
  })

  it('names cloud storage and what it buys', async () => {
    const w = await mount({ storage: 'cloud' })
    expect(w.text()).toContain('Cloud storage')
    expect(w.text()).toContain('every device, bot and agent sees the same thing')
    expect(w.text()).not.toContain('Device-only storage')
    expect(w.find('[name="i-lucide-cloud"]').exists()).toBe(true)
  })
})

describe('AccountSecurityAiKeyCard — where the key is sealed', () => {
  it('says "this device" while the workspace is device-only', async () => {
    const w = await mount({ ai: 'private', key: 'sk-ant-test', storage: 'local' })
    expect(w.text()).toContain('encrypted at rest on this device and never leaves it')
    expect(w.text()).not.toContain('account vault')
  })

  it('says "the account vault" once the workspace replicates', async () => {
    const w = await mount({ ai: 'private', key: 'sk-ant-test', storage: 'cloud' })
    expect(w.text()).toContain('encrypted in your account vault so it reaches your other devices')
  })

  it('says nothing about a key home in platform mode, where there is no key of yours', async () => {
    const w = await mount({ ai: 'platform', key: 'sk-ant-test', storage: 'cloud' })
    expect(w.text()).not.toContain('account vault')
    expect(w.text()).not.toContain('encrypted at rest on this device')
  })
})

describe('AccountSecurityAiKeyCard — the two axes are independent', () => {
  it('renders any combination rather than collapsing them into one story', async () => {
    // The pair people assume is impossible: our key doing the work, their data
    // never leaving the machine.
    const w = await mount({ ai: 'platform', storage: 'local' })
    expect(w.text()).toContain('Platform AI — our key')
    expect(w.text()).toContain('Device-only storage')

    const other = await mount({ ai: 'private', key: 'sk-ant-test', storage: 'cloud' })
    expect(other.text()).toContain('Private AI — your own key')
    expect(other.text()).toContain('Cloud storage')
  })
})

describe('AccountSecurityAiKeyCard — the nudges and the hand-off', () => {
  it('nudges towards App Lock only while the browser is unsealed', async () => {
    const open = await mount({ appLock: false })
    expect(open.text()).toContain('turn on App Lock to seal it behind a PIN')

    const sealed = await mount({ appLock: true })
    expect(sealed.text()).not.toContain('turn on App Lock to seal it behind a PIN')
  })

  it('changes nothing itself — the AI button sends you to Connections → AI', async () => {
    const w = await mount()
    const manage = w.findAll('button').find((b) => b.text().includes('Manage model keys in Connectors'))
    expect(manage).toBeTruthy()
    await manage!.trigger('click')
    expect(openVenueConnectorMock).toHaveBeenCalledWith('ai')
    expect(openSettingsMock).not.toHaveBeenCalled()
  })

  it('sends the storage question to the privacy switch, not to General', async () => {
    // General has no storage control: pointing there left people hunting for it.
    const section = document.createElement('section')
    section.id = 'account-privacy-section'
    const scrollIntoView = vi.fn()
    section.scrollIntoView = scrollIntoView
    document.body.appendChild(section)
    try {
      const w = await mount()
      const storage = w.findAll('button').find((b) => b.text().includes('Change storage (Privacy mode)'))
      expect(storage).toBeTruthy()
      await storage!.trigger('click')
      expect(scrollIntoView).toHaveBeenCalledTimes(1)
      expect(openSettingsMock).not.toHaveBeenCalled()
      expect(openVenueConnectorMock).not.toHaveBeenCalled()
    } finally {
      section.remove()
    }
  })
})
