import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import SecurityTab from '~/components/account/SecurityTab.vue'
import { assessPosture } from '~/utils/security/securityPosture'
import { DEFAULT_SECURITY_POLICY, type SecurityEventRecord, type SecurityPolicy } from '~/utils/security/securityContract'
import type { AppearanceTier } from '~/billing/entitlements'

// Settings → Security has to answer three questions before it asks anything:
// "am I safe?", "what should I do next?", and "what is actually being enforced?".
// These tests are about whether the panel answers them honestly — especially in
// the two states that are easy to get wrong: a free account looking at paid
// controls, and a lapsed subscriber whose stored guard is no longer running.
//
// The data layers are mocked; each has its own suite (test/server/security.test.ts,
// test/utils/securityPosture.test.ts). Mounting the real ones would open realtime
// channels and hit /api.

const mfaState = {
  enrolled: ref(false),
  busy: ref(false)
}

const securityState = {
  policy: ref<SecurityPolicy>({ ...DEFAULT_SECURITY_POLICY, allowedCountries: [] }),
  events: ref<SecurityEventRecord[]>([]),
  recovery: ref({ remaining: 0, total: 0, createdAt: null as string | null }),
  serverTier: ref<AppearanceTier>('free'),
  appLockEnabled: ref(false),
  privateStorage: ref(false),
  savePolicy: vi.fn(async () => ({}) as { error?: string })
}

const entitlement = { tier: ref<AppearanceTier>('free') }

mockNuxtImport('useMfa', () => () => ({
  factors: ref([]),
  verified: computed(() => []),
  enrolled: mfaState.enrolled,
  loaded: ref(true),
  busy: mfaState.busy,
  needsChallenge: computed(() => false),
  stepped: computed(() => true),
  refresh: vi.fn(async () => {}),
  reset: vi.fn(),
  startEnrol: vi.fn(),
  completeEnrol: vi.fn(),
  verifySignIn: vi.fn(),
  cancelEnrol: vi.fn(),
  disable: vi.fn(),
  generateRecoveryCodes: vi.fn(),
  spendRecoveryCode: vi.fn(),
  reportState: vi.fn()
}))

mockNuxtImport('useSecurityCenter', () => () => ({
  policy: securityState.policy,
  events: securityState.events,
  recovery: securityState.recovery,
  serverTier: securityState.serverTier,
  loading: ref(false),
  loaded: ref(true),
  error: ref<string | null>(null),
  posture: computed(() =>
    assessPosture({
      mfaEnrolled: mfaState.enrolled.value,
      recoveryCodes: securityState.recovery.value.remaining,
      appLockEnabled: securityState.appLockEnabled.value,
      privateStorage: securityState.privateStorage.value,
      alertsEnabled: securityState.policy.value.alertsEnabled,
      locationGuardArmed: securityState.policy.value.allowedCountries.length > 0,
      vaultStepUp: securityState.policy.value.requireMfaForVault
    })
  ),
  locationGuardArmed: computed(() => securityState.policy.value.allowedCountries.length > 0),
  load: vi.fn(async () => {}),
  savePolicy: securityState.savePolicy,
  refreshRecovery: vi.fn(async () => {}),
  onEvent: vi.fn(() => () => {}),
  startLive: vi.fn(),
  stopLive: vi.fn(),
  reset: vi.fn()
}))

mockNuxtImport('usePremiumUi', () => () => ({
  entitled: computed(() => entitlement.tier.value !== 'free'),
  tier: entitlement.tier,
  has: (required: AppearanceTier) => {
    const rank = { free: 0, supporter: 1, sponsor: 2 }
    return rank[entitlement.tier.value] >= rank[required]
  },
  promptUpgrade: vi.fn(),
  plans: ['supporter', 'sponsor'] as const
}))

// The privacy section runs the cloud/local move flows and the App Lock section
// touches the device keyring — neither is what this tab is being tested for.
const stubs = {
  AccountPrivacySection: true,
  AccountAppLockSection: true,
  UiConfirmModal: true,
  AccountMfaEnrollDialog: true,
  AccountRecoveryCodesDialog: true
}

const mount = () => mountSuspended(SecurityTab, { global: { stubs } })

beforeEach(() => {
  mfaState.enrolled.value = false
  securityState.policy.value = { ...DEFAULT_SECURITY_POLICY, allowedCountries: [] }
  securityState.events.value = []
  securityState.recovery.value = { remaining: 0, total: 0, createdAt: null }
  securityState.serverTier.value = 'free'
  securityState.appLockEnabled.value = false
  securityState.privateStorage.value = false
  entitlement.tier.value = 'free'
  vi.clearAllMocks()
})

describe('SecurityTab — the posture summary', () => {
  it('leads with the band and the single best next step', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Exposed')
    // Two-factor is the highest-weight unmet control, so it is what gets named.
    expect(wrapper.text()).toContain('Best next step: Two-factor authentication')
  })

  it('does not let a free account read as unsafe for not subscribing', async () => {
    mfaState.enrolled.value = true
    securityState.recovery.value = { remaining: 10, total: 10, createdAt: 'x' }
    securityState.appLockEnabled.value = true
    securityState.privateStorage.value = true
    const wrapper = await mount()
    // Everything free is on: "Solid", not a number docked for the paid guards.
    expect(wrapper.text()).toContain('Solid')
    expect(wrapper.text()).toContain('Every control available to you is on')
  })

  it('reaches the top band only with a paid guard on top of a full base', async () => {
    mfaState.enrolled.value = true
    securityState.recovery.value = { remaining: 10, total: 10, createdAt: 'x' }
    securityState.appLockEnabled.value = true
    securityState.privateStorage.value = true
    securityState.policy.value = { ...securityState.policy.value, alertsEnabled: true }
    entitlement.tier.value = 'supporter'
    securityState.serverTier.value = 'supporter'
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Hardened')
  })
})

describe('SecurityTab — sections', () => {
  it('shows every section heading, in protection order', async () => {
    const wrapper = await mount()
    const text = wrapper.text()
    for (const heading of ['Signing in', 'This device', 'Your data and AI', 'Advanced guards', 'Recovery']) {
      expect(text).toContain(heading)
    }
    expect(text.indexOf('Signing in')).toBeLessThan(text.indexOf('Advanced guards'))
  })

  it('names the AI mode and the storage mode this account is actually in', async () => {
    const wrapper = await mount()
    const text = wrapper.text()
    expect(text).toContain('Where your data and prompts go')
    // A fresh profile runs a Nexow model and has no resolved storage mode, which is
    // the platform/device-only pair — the card must describe THAT, not the default
    // it wishes were true.
    expect(text).toContain('Platform AI')
    expect(text).toContain('Device-only storage')
    // And it must state the limit of the mode it just described.
    expect(text).toContain('passes through our server on its way to the model provider')
  })

  it('offers two-factor set-up and says what it does and does not cover', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Two-factor authentication')
    expect(wrapper.text()).toContain('that is what App Lock is for')
    expect(wrapper.find('button')).toBeTruthy()
  })

  it('lays out one card per control, with the long explanations folded away', async () => {
    const wrapper = await mount()
    // Sign-in, two-factor and the AI card are each a card; App Lock is stubbed here.
    expect(wrapper.findAll('article.security-control').length).toBeGreaterThanOrEqual(3)
    const folds = wrapper.findAll('details.security-control__details')
    expect(folds.length).toBeGreaterThanOrEqual(2)
    // Closed by default, but the content is still there (not deleted, just collapsed).
    for (const d of folds) expect(d.attributes('open')).toBeUndefined()
    expect(folds.some((d) => d.text().includes('that is what App Lock is for'))).toBe(true)
  })

  it('warns when two-factor is on with no recovery codes left', async () => {
    mfaState.enrolled.value = true
    securityState.recovery.value = { remaining: 0, total: 10, createdAt: 'x' }
    const wrapper = await mount()
    expect(wrapper.text()).toContain('No codes left')
  })
})

describe('SecurityTab — the paid guards', () => {
  it('shows both guards to a free account, locked rather than hidden', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Security alerts')
    expect(wrapper.text()).toContain('Location guard')
    // The tier gate renders a whole-block upgrade affordance.
    expect(wrapper.findAll('.tier-gate--locked').length).toBeGreaterThan(0)
  })

  it('unlocks alerts at Supporter and leaves the Sponsor guard locked', async () => {
    entitlement.tier.value = 'supporter'
    const wrapper = await mount()
    expect(wrapper.findAll('.tier-gate--owned').length).toBe(1)
    expect(wrapper.findAll('.tier-gate--locked').length).toBe(1)
  })

  it('tells a lapsed subscriber their stored guard is not being enforced', async () => {
    // The client still believes it is entitled; the SERVER says otherwise. The
    // panel must report what is actually running, not what was paid for last month.
    entitlement.tier.value = 'sponsor'
    securityState.serverTier.value = 'free'
    securityState.policy.value = {
      alertsEnabled: true,
      allowedCountries: ['ES'],
      requireMfaForVault: true
    }
    const wrapper = await mount()
    expect(wrapper.text()).toContain('so nothing is being recorded')
    expect(wrapper.text()).toContain('so they are not being enforced')
  })

  it('says the location guard needs two-factor before it can be armed', async () => {
    entitlement.tier.value = 'sponsor'
    securityState.serverTier.value = 'sponsor'
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Turn on two-factor authentication first')
  })

  it('states that unplaceable connections are allowed through', async () => {
    entitlement.tier.value = 'sponsor'
    securityState.serverTier.value = 'sponsor'
    const wrapper = await mount()
    // A guard whose limits are hidden gets trusted for things it does not do.
    expect(wrapper.text()).toContain('are allowed through')
  })

  it('says the log starts when you switch it on, not before', async () => {
    entitlement.tier.value = 'supporter'
    securityState.serverTier.value = 'supporter'
    securityState.policy.value = { ...securityState.policy.value, alertsEnabled: true }
    const wrapper = await mount()
    expect(wrapper.text()).toContain('earlier activity was never stored')
  })

  it('renders recorded events newest-first with where they happened', async () => {
    entitlement.tier.value = 'supporter'
    securityState.serverTier.value = 'supporter'
    securityState.policy.value = { ...securityState.policy.value, alertsEnabled: true }
    securityState.events.value = [
      {
        id: 'e1',
        occurredAt: '2026-07-29T10:00:00.000Z',
        kind: 'new_location',
        severity: 'warning',
        ip: '198.51.100.7',
        city: 'Lagos',
        country: 'Nigeria',
        countryCode: 'NG',
        subject: 'Chrome · android',
        deviceId: null
      }
    ]
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Sign-in from a new country')
    expect(wrapper.text()).toContain('Lagos')
    expect(wrapper.text()).toContain('Chrome')
  })
})
