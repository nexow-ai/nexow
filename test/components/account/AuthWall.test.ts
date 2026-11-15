// The signed-out boot surface. Nexow is cloud-default, so this is the whole app
// until a session exists — and every interesting rule here is about the auth
// modal it holds, each with a failure mode that ends in a dead page or a stale
// sign-in form floating over a live workspace:
//
//   • it must arm wall mode and open the modal on mount, or a signed-out visitor
//     stares at an empty backdrop;
//   • it must reopen the modal if anything closes it WHILE STILL SIGNED OUT;
//   • on unmount it must disarm wall mode and drop a stale signed-out step —
//     except the post-sign-in / second-factor steps, which are opened by the auth
//     plugin and have to survive the wall → workspace swap.
//
// Each case gets its own mount, taken in a hook: two live walls would both watch
// the same singleton and reopen each other's modal.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import AuthWall from '~/components/account/AuthWall.vue'
import { useAuthModal } from '~/composables/account/useAuthModal'
import { COOKIE_CONSENT_EVENT, acceptCookieConsent } from '~/utils/cookieConsent'

// The real modal runs the whole sign-in flow against Supabase; the wall's
// contract is that it MOUNTS one and drives its open-state, not what it renders.
const stubs = { AccountAuthModal: true }

let wrapper: VueWrapper
let live = false

async function unmountWall(): Promise<void> {
  if (!live) return
  live = false
  wrapper.unmount()
  await nextTick()
}

beforeEach(async () => {
  // The wall waits for cookie consent before opening auth; grant it so mount
  // exercises the signed-out arming path these cases are about.
  acceptCookieConsent()
  const auth = useAuthModal()
  auth.closeAuth()
  auth.setWallMode(false)
  wrapper = (await mountSuspended(AuthWall, { global: { stubs } })) as VueWrapper
  live = true
  // If mount raced ahead of consent storage, the wall listens once for Accept.
  if (!auth.wallMode.value) {
    window.dispatchEvent(new Event(COOKIE_CONSENT_EVENT))
    await nextTick()
  }
})

afterEach(async () => {
  await unmountWall()
})

describe('AccountAuthWall — arming the wall', () => {
  it('opens the auth modal in non-dismissible wall mode, and carries its own', () => {
    const auth = useAuthModal()
    expect(auth.wallMode.value).toBe(true)
    expect(auth.open.value).toBe(true)
    expect(auth.step.value).toBe('email')
    // The workspace (and AccountPanel's modal instance) is not mounted yet, so
    // the wall has to supply one itself.
    expect(wrapper.findComponent({ name: 'AccountAuthModal' }).exists()).toBe(true)
  })

  it('renders the branded welcome and the drifting benefits pitch over a full-screen backdrop', () => {
    expect(wrapper.text()).toContain('Welcome to Nexow')
    expect(wrapper.text()).toContain('Sign in to open your dashboards')
    // The pitch layer is a real child, not a placeholder.
    expect(wrapper.find('.benefits-float').exists()).toBe(true)
    expect(wrapper.findAll('.float-card').length).toBeGreaterThan(0)

    const root = wrapper.find('.auth-wall')
    expect(root.classes()).toContain('fixed')
    expect(root.classes()).toContain('inset-0')
  })
})

describe('AccountAuthWall — a signed-out user always has the auth surface', () => {
  it('reopens the modal when something closes it while still signed out', async () => {
    const auth = useAuthModal()
    auth.closeAuth()
    expect(auth.open.value).toBe(false)
    await nextTick()
    expect(auth.open.value).toBe(true)
    expect(auth.step.value).toBe('email')
  })
})

describe('AccountAuthWall — handing over to the workspace', () => {
  it('does not reopen sign-in when the session arrives before its user claims', async () => {
    const session = useSupabaseSession()
    const previous = session.value
    session.value = { access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 3600, token_type: 'bearer' }
    try {
      // Supabase publishes its session before claims. Closing after successful
      // mobile sign-in must not flash a second email prompt over the destination.
      useAuthModal().closeAuth()
      await nextTick()
      expect(useAuthModal().open.value).toBe(false)
    } finally {
      await unmountWall()
      session.value = previous
    }
  })

  it('disarms wall mode and drops a stale signed-out step on unmount', async () => {
    const auth = useAuthModal()
    await unmountWall()
    expect(auth.wallMode.value).toBe(false)
    // 'email' is signed-out chrome — it would float over the fresh workspace.
    expect(auth.open.value).toBe(false)
  })

  it.each(['claim-username', 'set-password', 'mfa', 'mfa-recovery'] as const)(
    'keeps the %s step open across the wall → workspace swap',
    async (step) => {
      const auth = useAuthModal()
      auth.openAuth(step)
      await nextTick()
      await unmountWall()
      expect(auth.wallMode.value).toBe(false)
      expect(auth.open.value).toBe(true)
      expect(auth.step.value).toBe(step)
    }
  )
})
