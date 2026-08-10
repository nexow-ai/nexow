// The three answers every "Share this" surface asks for, and which six panels would
// otherwise each get subtly wrong.
//
// Two of them are gates rather than conveniences:
//
//   * requireAccount() must NOT prompt a viewer whose session is live but whose
//     claims haven't caught up yet (userId empty, isAuthenticated true) — throwing an
//     auth modal at somebody who is already signed in is the failure this shape was
//     written to avoid. It still refuses the share, it just refuses quietly.
//   * originIsMine() decides "update my listing" vs "remake of someone else's", which
//     is what makes a lineage a chain. Saying yes for a stranger's asset would let a
//     remake masquerade as the author's own next version.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useShareDialog } from '~/composables/marketplace/useShareDialog'
import type { AssetOrigin } from '~/marketplace/assetTypes'

interface FakeProfile {
  username: string | null
}

const auth = {
  userId: ref<string>(''),
  isAuthenticated: ref(false),
  profile: ref<FakeProfile | null>(null),
  // The payout wallet is no longer a profile column the browser can read (0138); it
  // arrives through my_marketplace_identity(), which is scoped to the caller's row.
  marketplaceIdentity: ref({
    payoutWallet: null as string | null,
    termsVersion: null as number | null,
    termsWallet: null as string | null,
    termsSignedAt: null as string | null,
    termsSigned: false
  })
}

// Declared parameters, so `openAuth.mock.calls[0][0]` is indexable (a bare vi.fn()
// has a zero-length call tuple and will not typecheck).
const openAuth = vi.fn((_intent: string) => {})

mockNuxtImport('useAuth', () => () => auth)
mockNuxtImport('useAuthModal', () => () => ({
  openAuth,
  open: ref(false),
  step: ref('email'),
  wallMode: ref(false),
  closeAuth: vi.fn(),
  setWallMode: vi.fn()
}))

function origin(over: Partial<AssetOrigin> = {}): AssetOrigin {
  return {
    kind: 'widget',
    assetId: 'asset-1',
    rootId: 'root-1',
    version: 2,
    authorId: 'me',
    authorUsername: 'alice',
    originAuthorUsername: 'alice',
    publishedAt: '2026-07-01T00:00:00Z',
    installedAt: 1_700_000_000_000,
    ...over
  }
}

describe('useShareDialog', () => {
  beforeEach(() => {
    auth.userId.value = ''
    auth.isAuthenticated.value = false
    auth.profile.value = null
    auth.marketplaceIdentity.value = {
      payoutWallet: null,
      termsVersion: null,
      termsWallet: null,
      termsSignedAt: null,
      termsSigned: false
    }
    openAuth.mockClear()
  })

  it('prefills the payout address from the identity RPC, and is empty when there is none', () => {
    const share = useShareDialog()
    expect(share.savedWallet.value).toBeNull()

    auth.profile.value = { username: 'alice' }
    auth.marketplaceIdentity.value.payoutWallet = 'So1anaAddr'
    expect(share.savedWallet.value).toBe('So1anaAddr')
    expect(share.username.value).toBe('alice')
  })

  it('exposes an empty username rather than undefined when no profile has loaded', () => {
    expect(useShareDialog().username.value).toBe('')
  })

  it('lets a signed-in author through without opening the auth modal', () => {
    auth.userId.value = 'me'
    auth.isAuthenticated.value = true
    expect(useShareDialog().requireAccount()).toBe(true)
    expect(openAuth).not.toHaveBeenCalled()
  })

  it('prompts a genuinely signed-out viewer, with the email-first intent', () => {
    const share = useShareDialog()
    expect(share.requireAccount()).toBe(false)
    expect(openAuth).toHaveBeenCalledTimes(1)
    expect(openAuth.mock.calls[0]![0]).toBe('email')
  })

  // The load-bearing case: a live session whose claims lag by a beat. Refusing the
  // share is right; asking them to sign in again is not.
  it('refuses quietly when the session is live but the id has not landed yet', () => {
    auth.isAuthenticated.value = true
    expect(useShareDialog().requireAccount()).toBe(false)
    expect(openAuth).not.toHaveBeenCalled()
  })

  it('recognises the viewer’s own installed version as theirs to update', () => {
    auth.userId.value = 'me'
    expect(useShareDialog().originIsMine(origin())).toBe(true)
  })

  it('treats someone else’s version, a missing origin and a signed-out viewer as not mine', () => {
    auth.userId.value = 'me'
    const share = useShareDialog()
    expect(share.originIsMine(origin({ authorId: 'someone-else' }))).toBe(false)
    expect(share.originIsMine(origin({ authorId: null }))).toBe(false)
    expect(share.originIsMine(null)).toBe(false)
    expect(share.originIsMine(undefined)).toBe(false)

    auth.userId.value = ''
    expect(share.originIsMine(origin())).toBe(false)
  })
})
