// Which sign-in method the auth modal highlights on the next visit.
//
// Small, but it is the only memory the modal has: get it wrong and a returning
// user is nudged at the wrong provider and ends up creating a second account on
// the same email. Two things carry that guarantee — the value has to SURVIVE a
// reload (it is persisted, not just useState), and an unrecognised stored value
// (a provider we retired, or junk written by an older build) has to read as "no
// memory" instead of being offered as a button.

import { describe, it, expect, beforeEach } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { __resetPersistedStateBindingsForTests } from '~/composables/ui-chrome/usePersistedState'
import {
  OAUTH_PROVIDER_SHORTCUTS,
  isAuthMethodId,
  isOAuthProviderId,
  oauthShortcutKey,
  useLastOAuthProvider,
  type OAuthProviderId
} from '~/composables/account/useLastOAuthProvider'

const KEY = 'nexow-last-oauth-provider'

type Api = ReturnType<typeof useLastOAuthProvider>

/** Bind the composable in a real component setup (it needs Nuxt's useState). */
async function mountApi(): Promise<Api> {
  let api: Api | null = null
  await mountSuspended(defineComponent({
    setup() {
      api = useLastOAuthProvider()
      return () => null
    }
  }))
  return api as unknown as Api
}

/** The persistence watcher is flush:'pre' — give it a couple of ticks to land. */
async function settle() {
  await nextTick()
  await nextTick()
}

describe('OAuth provider identity helpers', () => {
  it('gives every OAuth button a unique Ctrl/Cmd shortcut letter', () => {
    const providers = Object.keys(OAUTH_PROVIDER_SHORTCUTS) as OAuthProviderId[]
    const letters = providers.map(oauthShortcutKey)
    expect(letters).toEqual(['G', 'A', 'H'])
    expect(new Set(letters).size).toBe(letters.length)
  })

  it('separates "is an OAuth provider" from "is an auth method" — email is only the latter', () => {
    expect(isOAuthProviderId('google')).toBe(true)
    expect(isOAuthProviderId('email')).toBe(false)
    expect(isOAuthProviderId('twitter')).toBe(false)

    expect(isAuthMethodId('email')).toBe(true)
    expect(isAuthMethodId('github')).toBe(true)
    expect(isAuthMethodId('twitter')).toBe(false)
  })
})

describe('useLastOAuthProvider', () => {
  beforeEach(() => {
    __resetPersistedStateBindingsForTests()
    localStorage.clear()
    sessionStorage.clear()
    // useState survives across mounts in the nuxt env — start each case blank.
    useState<string | null>(KEY, () => null).value = null
  })

  it('has no memory before the first sign-in', async () => {
    const api = await mountApi()
    expect(api.lastUsed.value).toBeNull()
  })

  it('markUsed persists the method so the NEXT boot can highlight it', async () => {
    const api = await mountApi()
    api.markUsed('github')
    await settle()

    expect(api.lastUsed.value).toBe('github')
    // It has to reach durable storage, not just the in-memory state.
    expect(localStorage.getItem(KEY)).toBe('github')
    expect(sessionStorage.getItem(KEY)).toBeNull()
  })

  it('restores the saved method on a fresh binding (the reload path)', async () => {
    localStorage.setItem(KEY, 'apple')
    __resetPersistedStateBindingsForTests()

    const api = await mountApi()
    expect(api.lastUsed.value).toBe('apple')
  })

  it('remembers a password sign-in too, not just the OAuth buttons', async () => {
    localStorage.setItem(KEY, 'email')
    __resetPersistedStateBindingsForTests()

    const api = await mountApi()
    expect(api.lastUsed.value).toBe('email')
  })

  it('reads an unrecognised stored method as "no memory" rather than offering it', async () => {
    // A provider we removed, or junk from an older build.
    localStorage.setItem(KEY, 'twitter')
    __resetPersistedStateBindingsForTests()

    const api = await mountApi()
    expect(api.lastUsed.value).toBeNull()
  })

  it('lets a later sign-in overwrite the remembered method', async () => {
    const api = await mountApi()
    api.markUsed('google')
    await settle()
    expect(api.lastUsed.value).toBe('google')

    api.markUsed('email')
    await settle()
    expect(api.lastUsed.value).toBe('email')
    expect(localStorage.getItem(KEY)).toBe('email')
  })
})
