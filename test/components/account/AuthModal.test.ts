import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import AuthModal from '~/components/account/AuthModal.vue'
import { useAuthModal, type AuthStep } from '~/composables/account/useAuthModal'

const signedInUser = ref<{ email: string } | null>(null)
const needsChallenge = ref(false)
const auth = {
  user: signedInUser,
  profile: ref(null),
  email: ref(''),
  loadProfile: vi.fn(async () => {}),
  checkEmail: vi.fn(async (_email: string) => ({ exists: true, providers: ['email'] })),
  signInWithPassword: vi.fn(async (_email: string, _password: string): Promise<{ error?: string }> => ({})),
  signInWithOAuth: vi.fn(async (_provider: string): Promise<{ error?: string }> => ({})),
  signUp: vi.fn(async () => ({ needsConfirmation: true })),
  resetPassword: vi.fn(async (_email: string) => ({})),
  updatePassword: vi.fn(async (_password: string) => ({})),
  updateProfile: vi.fn(async () => ({})),
  signOut: vi.fn(async () => {}),
  resendConfirmation: vi.fn(async () => ({})),
  checkEmailConfirmed: vi.fn(async () => ({ confirmed: false }))
}
const mfa = {
  needsChallenge,
  refresh: vi.fn(async () => {}),
  verifySignIn: vi.fn(async (_code: string): Promise<{ error?: string }> => ({})),
  spendRecoveryCode: vi.fn(async (_code: string): Promise<{ error?: string }> => ({}))
}
const markNewAccount = vi.fn()
mockNuxtImport('useAuth', () => () => auth)
mockNuxtImport('useMfa', () => () => mfa)
mockNuxtImport('useOnboarding', () => () => ({ markNewAccount }))

// Username availability has its own network-backed tests. Here the input still
// emits the real field/status contract so signup and the handle gate can submit.
const usernameField = defineComponent({
  props: { modelValue: String },
  emits: ['update:modelValue', 'update:status'],
  setup(props, { emit }) {
    return () => h('input', {
      autocomplete: 'username', value: props.modelValue,
      onInput: (event: Event) => {
        emit('update:modelValue', (event.target as HTMLInputElement).value)
        emit('update:status', { state: 'available' })
      }
    })
  }
})
let wrapper: VueWrapper | undefined
const form = () => document.querySelector('.auth-form') as HTMLFormElement
const submit = () => document.querySelector('.auth-primary') as HTMLButtonElement
const body = () => document.querySelector('.auth-panel')?.textContent ?? ''

async function settle() { await nextTick(); await flushPromises(); await nextTick() }
async function fill(selector: string, value: string) {
  const field = document.querySelector(selector) as HTMLInputElement
  expect(field, selector).toBeTruthy()
  field.value = value
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await settle()
}
async function send() {
  form().dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await settle()
}
async function openAt(step: AuthStep = 'email', email = 'person@example.com') {
  wrapper = await mountSuspended(AuthModal, { global: { stubs: { AccountUsernameField: usernameField } } })
  useAuthModal().openAuth(step, email)
  await vi.waitFor(() => expect(document.querySelector('.auth-form')).not.toBeNull())
  await settle()
}

beforeEach(() => {
  useAuthModal().closeAuth()
  useAuthModal().setWallMode(false)
  signedInUser.value = null
  needsChallenge.value = false
  vi.clearAllMocks()
  auth.checkEmail.mockResolvedValue({ exists: true, providers: ['email'] })
  auth.signInWithPassword.mockResolvedValue({})
  auth.signInWithOAuth.mockResolvedValue({})
  mfa.verifySignIn.mockResolvedValue({})
  useState<string | null>('nexow-last-oauth-provider', () => null).value = null
})
afterEach(async () => {
  useAuthModal().closeAuth()
  await settle()
  wrapper?.unmount()
  wrapper = undefined
})

describe('responsive auth journeys', () => {
  it('shows a complete email field and explicit Continue action, with the badge beside its label', async () => {
    useState<string | null>('nexow-last-oauth-provider', () => null).value = 'email'
    await openAt()
    const email = document.querySelector('input[type="email"]') as HTMLInputElement
    expect(email.autocomplete).toBe('email')
    expect(email.getAttribute('inputmode')).toBe('email')
    expect(email.getAttribute('autocapitalize')).toBe('none')
    expect(submit().textContent).toContain('Continue')
    expect(document.querySelector('.auth-email-label')?.textContent).toContain('EmailLast used')
    expect(document.querySelector('.auth-last-used')?.classList.contains('absolute')).toBe(false)
  })

  it('announces validation errors and blocks repeated submissions while loading', async () => {
    await openAt('email', '')
    await send()
    expect(auth.checkEmail).not.toHaveBeenCalled()
    const error = document.querySelector('[role="alert"]')!
    expect(error.textContent).toContain('Enter a valid email')
    expect(document.querySelector('input[type="email"]')?.getAttribute('aria-describedby')).toBe(error.id)
    let resolve!: (value: { exists: boolean; providers: string[] }) => void
    auth.checkEmail.mockImplementationOnce(() => new Promise(done => { resolve = done }))
    await fill('input[type="email"]', 'person@example.com')
    await send()
    expect(form().getAttribute('aria-busy')).toBe('true')
    expect(submit().disabled).toBe(true)
    await send()
    expect(auth.checkEmail).toHaveBeenCalledTimes(1)
    resolve({ exists: true, providers: ['email'] })
    await settle()
    expect(useAuthModal().step.value).toBe('password')
  })

  it('keeps the email-password flow and current application destination', async () => {
    const originalPath = `${window.location.pathname}${window.location.search}${window.location.hash}`
    await openAt()
    await send()
    expect(useAuthModal().step.value).toBe('password')
    await fill('input[type="password"]', 'correct-horse')
    await send()
    expect(auth.signInWithPassword).toHaveBeenCalledWith('person@example.com', 'correct-horse')
    expect(useAuthModal().open.value).toBe(false)
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe(originalPath)
  })

  it('offers only the account OAuth providers and preserves the provider action', async () => {
    auth.checkEmail.mockResolvedValue({ exists: true, providers: ['github'] })
    await openAt()
    await send()
    expect(useAuthModal().step.value).toBe('google-only')
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.oauth-provider')]
    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual(['GitHub'])
    buttons[0]!.click()
    await settle()
    expect(auth.signInWithOAuth).toHaveBeenCalledWith('github')
  })

  it('keeps signup and email verification in the same scannable form', async () => {
    auth.checkEmail.mockResolvedValue({ exists: false, providers: [] })
    await openAt()
    await send()
    expect(useAuthModal().step.value).toBe('signup')
    await fill('input[autocomplete="username"]', 'person')
    const passwords = [...document.querySelectorAll<HTMLInputElement>('input[type="password"]')]
    for (const field of passwords) { field.value = 'correct-horse'; field.dispatchEvent(new Event('input', { bubbles: true })) }
    await settle()
    await send()
    expect(auth.signUp).toHaveBeenCalledWith('person@example.com', 'correct-horse', 'person')
    expect(useAuthModal().step.value).toBe('check-email')
    expect(body()).toContain('Waiting for you to click the link')
    expect(document.querySelector('.auth-primary')?.textContent).toContain('Done')
    expect([...document.querySelectorAll('button')].find(button => button.textContent?.includes('Resend available'))?.disabled).toBe(true)
  })

  it.each([
    ['reset', 'Send reset link', 'email', 'resetPassword'],
    ['set-password', 'Update password', 'password', 'updatePassword']
  ] as const)('preserves the %s recovery action', async (step, label, type, action) => {
    await openAt(step)
    if (type === 'password') await fill('input[type="password"]', 'new-correct-horse')
    expect(submit().textContent).toContain(label)
    await send()
    expect(auth[action]).toHaveBeenCalledWith(type === 'email' ? 'person@example.com' : 'new-correct-horse')
    expect(useAuthModal().open.value).toBe(false)
  })

  it('keeps MFA open until a valid code succeeds and announces rejected codes', async () => {
    needsChallenge.value = true
    await openAt('password')
    await fill('input[type="password"]', 'correct-horse')
    await send()
    expect(useAuthModal().step.value).toBe('mfa')
    expect(submit().disabled).toBe(true)
    mfa.verifySignIn.mockResolvedValueOnce({ error: 'Code expired. Try again.' })
    await fill('input[autocomplete="one-time-code"]', '123456')
    expect(submit().disabled).toBe(false)
    await send()
    expect(useAuthModal().open.value).toBe(true)
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Code expired')
    await fill('input[autocomplete="one-time-code"]', '654321')
    await send()
    expect(mfa.verifySignIn).toHaveBeenLastCalledWith('654321')
    expect(useAuthModal().open.value).toBe(false)
  })

  it('offers recovery codes and returns to MFA without restarting email sign-in', async () => {
    await openAt('mfa')
    const lost = [...document.querySelectorAll('button')].find(button => button.textContent?.includes('Lost your authenticator'))!
    lost.click()
    await settle()
    expect(useAuthModal().step.value).toBe('mfa-recovery')
    const back = [...document.querySelectorAll('button')].find(button => button.textContent?.includes('Back to the code'))!
    back.click()
    await settle()
    expect(useAuthModal().step.value).toBe('mfa')
    useAuthModal().step.value = 'mfa-recovery'
    await settle()
    await fill('input[autocomplete="off"]', 'ABCDE-FGHIJ')
    await send()
    expect(mfa.spendRecoveryCode).toHaveBeenCalledWith('ABCDE-FGHIJ')
    expect(useAuthModal().open.value).toBe(false)
  })
})
