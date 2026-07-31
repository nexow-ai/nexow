// The signed-in visitor menu on a public /<username> page. It is small, but it
// owns the one irreversible control on that page — sign out — and its header
// comment says the sign-out has to be MODE-AWARE, mirroring AccountPanel: in
// cloud mode the work is safe in the account, in privacy mode this device holds
// the only copy, so the default banks the workspace first and a failed bank must
// abort the sign-out rather than silently proceed.
//
// The sign-out flows themselves live in ~/accounts and have their own suites;
// they are mocked here so a click cannot wipe the test device or reload it.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import ProfileHeaderMenu from '~/components/account/ProfileHeaderMenu.vue'
import { setStorageMode, type StorageMode } from '~/sync/mode'

const { authMock, signOutAndCleanMock, bankMock, notifyMock } = vi.hoisted(() => ({
  authMock: {
    profile: { value: null as Record<string, unknown> | null },
    email: { value: null as string | null },
    isAuthenticated: { value: true },
    userId: { value: 'viewer-1' as string | null }
  },
  signOutAndCleanMock: vi.fn(async () => {}),
  bankMock: vi.fn(async () => {}),
  notifyMock: vi.fn((_payload: { level: string, title: string, description?: string }) => {})
}))

vi.mock('~/accounts/logout', () => ({ signOutAndClean: signOutAndCleanMock }))
vi.mock('~/accounts/signOutFlows', () => ({ bankWorkspaceThenSignOut: bankMock }))
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: notifyMock
}))

mockNuxtImport('useAuth', () => () => authMock)

// The popover content is where the whole menu lives; render it inline rather
// than chasing a teleported, floating-ui-positioned panel.
const stubs = { UPopover: { template: '<div><slot /><slot name="content" /></div>' } }

function mount(): Promise<VueWrapper> {
  return mountSuspended(ProfileHeaderMenu, { global: { stubs } }) as unknown as Promise<VueWrapper>
}

function signOutButton(wrapper: VueWrapper) {
  return wrapper.findAll('button').find((b) => b.text().includes('Sign out'))!
}

/** The sign-out modal teleports its body to <body>. Privacy-mode actions put
 *  the title and hint in the same button — match the bank option by its unique
 *  hint so we do not re-click the menu's "Sign out" trigger. */
function modalButton(label: string): HTMLButtonElement | undefined {
  const KEEP = 'Your workspace is saved under your account on this device'
  return [...document.body.querySelectorAll('button')]
    .find((b) => {
      const text = (b.textContent ?? '').replace(/\s+/g, ' ').trim()
      if (label === 'Sign out' && text.includes(KEEP)) return true
      return text === label
    }) as HTMLButtonElement | undefined
}

function setMode(mode: StorageMode) {
  setStorageMode(mode)
}

beforeEach(() => {
  authMock.profile.value = { username: 'ada', display_name: 'Ada Lovelace', avatar_url: null }
  authMock.email.value = 'ada@example.com'
  setMode('cloud')
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

describe('AccountProfileHeaderMenu — the trigger', () => {
  it('names the signed-in person', async () => {
    const wrapper = await mount()
    expect(wrapper.find('button[aria-label="Account options"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Ada Lovelace')
  })

  it('falls back to the email, then to a generic label, when there is no display name', async () => {
    authMock.profile.value = { username: 'ada', display_name: null, avatar_url: null }
    const byEmail = await mount()
    expect(byEmail.find('button[aria-label="Account options"]').text()).toContain('ada@example.com')

    authMock.profile.value = null
    authMock.email.value = null
    const generic = await mount()
    expect(generic.find('button[aria-label="Account options"]').text()).toContain('Account')
  })
})

describe('AccountProfileHeaderMenu — the quick links', () => {
  it('links to the app and to your own public profile', async () => {
    const wrapper = await mount()
    expect(wrapper.find('a[href="/ada"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('My profile')
    expect(wrapper.find('a[href="/"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Open app')
  })

  it('drops the profile link for an account that has not claimed a handle', async () => {
    authMock.profile.value = { username: null, display_name: 'Ada Lovelace', avatar_url: null }
    const wrapper = await mount()
    expect(wrapper.text()).not.toContain('My profile')
    // …but the way back into the app survives.
    expect(wrapper.find('a[href="/"]').exists()).toBe(true)
  })
})

describe('AccountProfileHeaderMenu — signing out', () => {
  it('asks first, with the cloud story, instead of signing out on the spot', async () => {
    const wrapper = await mount()
    await signOutButton(wrapper).trigger('click')
    expect(signOutAndCleanMock).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain("Your work stays safe in your account's cloud.")
  })

  it('runs the clean sign-out once confirmed in cloud mode', async () => {
    const wrapper = await mount()
    await signOutButton(wrapper).trigger('click')
    modalButton('Sign out')!.click()
    await vi.waitFor(() => expect(signOutAndCleanMock).toHaveBeenCalledTimes(1))
    expect(bankMock).not.toHaveBeenCalled()
  })

  it('tells privacy mode the device holds the only copy, and offers to bank it first', async () => {
    setMode('local')
    const wrapper = await mount()
    await signOutButton(wrapper).trigger('click')
    expect(document.body.textContent).toContain('Privacy mode keeps your work on this device only.')

    // The default privacy action banks the workspace under the account first.
    modalButton('Sign out')!.click()
    await vi.waitFor(() => expect(bankMock).toHaveBeenCalledTimes(1))
    expect(signOutAndCleanMock).not.toHaveBeenCalled()
  })

  it('reports a failed bank rather than pretending the sign-out happened', async () => {
    setMode('local')
    bankMock.mockRejectedValueOnce(new Error('cloud unreachable'))
    const wrapper = await mount()
    await signOutButton(wrapper).trigger('click')
    modalButton('Sign out')!.click()
    await vi.waitFor(() => expect(notifyMock).toHaveBeenCalled())
    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({
      level: 'error',
      description: 'cloud unreachable'
    }))
  })

  it('reports a failed clean sign-out too', async () => {
    signOutAndCleanMock.mockRejectedValueOnce(new Error('session stuck'))
    const wrapper = await mount()
    await signOutButton(wrapper).trigger('click')
    modalButton('Sign out')!.click()
    await vi.waitFor(() => expect(notifyMock).toHaveBeenCalled())
    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({
      level: 'error',
      title: 'Sign out',
      description: 'session stuck'
    }))
  })
})
