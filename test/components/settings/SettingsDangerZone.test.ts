// Settings → General → Danger zone. The server decides who may delete; the
// dialog must (1) not send until the confirmation matches, (2) turn a 403 into
// the right prompt — password, or the authenticator code — and retry after it,
// and (3) clean the device only once the server said the account is gone.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import SettingsDangerZone from '~/components/settings/SettingsDangerZone.vue'
import { DELETE_ACCOUNT_INTENT_KEY } from '~/composables/account/useAccountDeletion'

const { signOutAfterDeletion, signInWithPassword, verifySignIn } = vi.hoisted(() => ({
  signOutAfterDeletion: vi.fn(async () => {}),
  signInWithPassword: vi.fn(async () => ({})),
  verifySignIn: vi.fn(async () => ({}))
}))

vi.mock('~/accounts/logout', () => ({ signOutAfterDeletion }))

const profile = ref<{ username: string } | null>({ username: 'alice' })
mockNuxtImport('useAuth', () => () => ({
  profile,
  userId: ref('user-1'),
  email: ref('alice@example.com'),
  providers: ref(['email']),
  hasPassword: ref(true),
  signInWithPassword,
  signInWithOAuth: vi.fn(async () => ({}))
}))
mockNuxtImport('useMfa', () => () => ({ verifySignIn }))

/** Answers queued for POST /api/account/delete, in order. */
let answers: (() => unknown)[] = []
const post = vi.fn(async () => {
  const next = answers.shift()
  if (!next) throw new Error('no answer queued')
  return next()
})

function refusal(status: number, data: Record<string, unknown> = {}) {
  return () => {
    throw Object.assign(new Error(`HTTP ${status}`), { statusCode: status, data: { statusCode: status, data } })
  }
}

const mounted: { unmount: () => void }[] = []

beforeEach(() => {
  vi.clearAllMocks()
  answers = []
  profile.value = { username: 'alice' }
  vi.stubGlobal('$fetch', post)
})

afterEach(() => {
  for (const w of mounted.splice(0)) w.unmount()
  document.body.innerHTML = ''
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

async function openDialog() {
  const wrapper = await mountSuspended(SettingsDangerZone, { attachTo: document.body })
  mounted.push(wrapper)
  const button = wrapper.findAll('button').find((b) => b.text() === 'Delete my account')!
  await button.trigger('click')
  await flush()
  return wrapper
}

async function flush() {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}

function input(id: string): HTMLInputElement {
  return document.body.querySelector(`#${id}`) as HTMLInputElement
}

async function type(id: string, value: string) {
  const el = input(id)
  el.value = value
  el.dispatchEvent(new Event('input'))
  await flush()
}

function button(label: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
  if (!found) throw new Error(`no button ${label}`)
  return found as HTMLButtonElement
}

async function click(label: string) {
  button(label).click()
  await flush()
}

describe('SettingsDangerZone', () => {
  it('explains what is deleted and waits for the typed confirmation', async () => {
    await openDialog()
    expect(document.body.textContent).toContain('Delete your account?')
    expect(document.body.textContent).toContain('Your subscription, cancelled immediately')
    expect(button('Delete forever').disabled).toBe(true)
    await type('delete-account-confirm', 'delete')
    expect(button('Delete forever').disabled).toBe(true)
    await type('delete-account-confirm', '@Alice')
    expect(button('Delete forever').disabled).toBe(false)
  })

  it('deletes and then cleans the device', async () => {
    answers.push(() => ({ deleted: true }))
    await openDialog()
    await type('delete-account-confirm', 'DELETE')
    await click('Delete forever')
    expect(post).toHaveBeenCalledWith('/api/account/delete', { method: 'POST', body: { confirm: 'DELETE' } })
    expect(signOutAfterDeletion).toHaveBeenCalledWith('user-1')
  })

  it('asks for the password on a stale session, then retries', async () => {
    answers.push(refusal(403, { reauth: true }), () => ({ deleted: true }))
    await openDialog()
    await type('delete-account-confirm', 'DELETE')
    await click('Delete forever')
    expect(document.body.textContent).toContain('enter your password again')
    expect(signOutAfterDeletion).not.toHaveBeenCalled()

    await type('delete-account-password', 'hunter2')
    await click('Continue')
    expect(signInWithPassword).toHaveBeenCalledWith('alice@example.com', 'hunter2')
    expect(post).toHaveBeenCalledTimes(2)
    expect(signOutAfterDeletion).toHaveBeenCalledTimes(1)
  })

  it('asks for the authenticator code on a step-up, then retries', async () => {
    answers.push(refusal(403, { stepUp: 'mfa' }), () => ({ deleted: true }))
    await openDialog()
    await type('delete-account-confirm', 'DELETE')
    await click('Delete forever')
    expect(document.body.textContent).toContain('Enter your authenticator code')

    await type('delete-account-code', '123456')
    await click('Continue')
    expect(verifySignIn).toHaveBeenCalledWith('123456')
    expect(signOutAfterDeletion).toHaveBeenCalledTimes(1)
  })

  it('says nothing was deleted when billing could not be stopped, and keeps the device', async () => {
    answers.push(refusal(502, { step: 'billing' }))
    await openDialog()
    await type('delete-account-confirm', 'DELETE')
    await click('Delete forever')
    expect(document.body.textContent).toContain('nothing was deleted')
    expect(signOutAfterDeletion).not.toHaveBeenCalled()
  })

  it('reports a network failure without cleaning anything', async () => {
    answers.push(() => { throw new Error('Failed to fetch') })
    await openDialog()
    await type('delete-account-confirm', 'DELETE')
    await click('Delete forever')
    expect(document.body.textContent).toContain('Check your connection')
    expect(signOutAfterDeletion).not.toHaveBeenCalled()
  })

  it('opens itself when the public page left the intent', async () => {
    sessionStorage.setItem(DELETE_ACCOUNT_INTENT_KEY, '1')
    const wrapper = await mountSuspended(SettingsDangerZone, { attachTo: document.body })
    mounted.push(wrapper)
    await flush()
    expect(document.body.textContent).toContain('Delete your account?')
    expect(sessionStorage.getItem(DELETE_ACCOUNT_INTENT_KEY)).toBeNull()
  })
})
