// @vitest-environment node
//
// The seller-terms record exists to answer one question: did the holder of this
// payout key agree, on behalf of THIS account, to be paid at that key?
//
// For its whole life it could not answer it. `accept_marketplace_terms` (0087)
// checked that the signature was at least 32 characters and wrote it down, so the
// stored proof was whatever string the client sent — and until 0138 the columns could
// be PATCHed directly without even that. Both halves of the answer are now enforced
// here, because Postgres has no ed25519 primitive for Solana keys and never could be
// the place this happens.
//
// The tests below hold the two properties that make the record mean something:
//
//   * THE SIGNATURE IS REAL. Verified with ed25519 against the claimed wallet, which
//     IS the public key — a wrong key, a corrupted signature or a signature over
//     different text is refused, and nothing is written.
//   * THE SIGNATURE IS THIS ACCOUNT'S. The message is rebuilt server-side from the
//     session's account id, never taken from the request, so a perfectly valid
//     signature belonging to someone else's acceptance does not transfer. That is
//     the case v1 could not express at all: its message named only the version and
//     the wallet, so one signature was valid for every account.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import nacl from 'tweetnacl'
import { base58Encode } from '~/marketplace/base58'
import { TERMS_VERSION, termsMessage } from '~/marketplace/terms'

const ACCOUNT = '00000000-0000-4000-8000-000000000001'
const OTHER_ACCOUNT = '00000000-0000-4000-8000-000000000002'

const authState = vi.hoisted(() => ({ user: { id: '' } as { id: string } | null }))
const rpc = vi.hoisted(() => ({
  calls: [] as { name: string, args: Record<string, unknown> }[],
  error: null as { message: string } | null
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user)
}))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    async rpc(name: string, args: Record<string, unknown>) {
      rpc.calls.push({ name, args })
      return { data: true, error: rpc.error }
    }
  })
}))

let bodyToReturn: unknown

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

type Handler = (event: unknown) => Promise<{ accepted: boolean, version: number, wallet: string }>
let terms: Handler

beforeAll(async () => {
  terms = (await import('~~/server/api/marketplace/terms.post')).default as unknown as Handler
})

const event = () => ({}) as unknown

/** A throwaway Solana identity: the address IS the ed25519 public key. */
function keypair() {
  const pair = nacl.sign.keyPair()
  return { wallet: base58Encode(pair.publicKey), secret: pair.secretKey }
}

/** Sign arbitrary text the way Phantom's signMessage(utf8) does. */
function sign(text: string, secret: Uint8Array): string {
  return base58Encode(nacl.sign.detached(new TextEncoder().encode(text), secret))
}

beforeEach(() => {
  authState.user = { id: ACCOUNT }
  rpc.calls = []
  rpc.error = null
  bodyToReturn = undefined
})

describe('POST /api/marketplace/terms', () => {
  it('records a genuine acceptance, passing the verified identity to the RPC', async () => {
    const { wallet, secret } = keypair()
    const signature = sign(termsMessage(wallet, ACCOUNT), secret)
    bodyToReturn = {
      version: TERMS_VERSION,
      wallet,
      signature
    }

    const res = await terms(event())

    expect(res).toEqual({ accepted: true, version: TERMS_VERSION, wallet })
    expect(rpc.calls).toHaveLength(1)
    // p_user comes from the SESSION, not the body: the service role has no
    // auth.uid(), so this argument is the whole identity of the write.
    expect(rpc.calls[0]).toEqual({
      name: 'accept_marketplace_terms',
      args: { p_version: TERMS_VERSION, p_wallet: wallet, p_signature: signature, p_user: ACCOUNT }
    })
  })

  // THE case v1 could not express. The signature is real, the wallet is real, the
  // message is exactly what that wallet signed — for a different account.
  it('refuses another account\'s valid signature', async () => {
    const { wallet, secret } = keypair()
    bodyToReturn = {
      version: TERMS_VERSION,
      wallet,
      // Signed for OTHER_ACCOUNT; the session is ACCOUNT.
      signature: sign(termsMessage(wallet, OTHER_ACCOUNT), secret)
    }

    await expect(terms(event())).rejects.toMatchObject({ statusCode: 400 })
    expect(rpc.calls).toHaveLength(0)
  })

  it('refuses a signature made by a different key', async () => {
    const { wallet } = keypair()
    const impostor = keypair()
    bodyToReturn = {
      version: TERMS_VERSION,
      wallet,
      signature: sign(termsMessage(wallet, ACCOUNT), impostor.secret)
    }

    await expect(terms(event())).rejects.toMatchObject({ statusCode: 400 })
    expect(rpc.calls).toHaveLength(0)
  })

  it('refuses a signature over different terms text', async () => {
    const { wallet, secret } = keypair()
    bodyToReturn = {
      version: TERMS_VERSION,
      wallet,
      signature: sign('Nexow Marketplace — I agree to nothing', secret)
    }

    await expect(terms(event())).rejects.toMatchObject({ statusCode: 400 })
    expect(rpc.calls).toHaveLength(0)
  })

  it('refuses a signature for a superseded version', async () => {
    const { wallet, secret } = keypair()
    bodyToReturn = {
      version: TERMS_VERSION - 1,
      wallet,
      signature: sign(termsMessage(wallet, ACCOUNT, TERMS_VERSION - 1), secret)
    }

    await expect(terms(event())).rejects.toMatchObject({ statusCode: 400 })
    expect(rpc.calls).toHaveLength(0)
  })

  // base58 alone would decode "abc" to three bytes and call it a public key. The
  // route insists on the exact ed25519 sizes before it verifies anything.
  it('refuses values that are not a 32-byte key and a 64-byte signature', async () => {
    const { wallet, secret } = keypair()
    const good = sign(termsMessage(wallet, ACCOUNT), secret)

    for (const body of [
      { version: TERMS_VERSION, wallet: 'abc', signature: good },
      { version: TERMS_VERSION, wallet: '', signature: good },
      { version: TERMS_VERSION, wallet: `${wallet}0`, signature: good },
      { version: TERMS_VERSION, wallet, signature: 'abc' },
      { version: TERMS_VERSION, wallet, signature: '' },
      // Non-base58 characters (0, O, I, l are outside the alphabet).
      { version: TERMS_VERSION, wallet: '0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl', signature: good }
    ]) {
      bodyToReturn = body
      await expect(terms(event()), JSON.stringify(body).slice(0, 60)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(rpc.calls).toHaveLength(0)
  })

  it('refuses a signed-out caller before verifying anything', async () => {
    authState.user = null
    const { wallet, secret } = keypair()
    bodyToReturn = { version: TERMS_VERSION, wallet, signature: sign(termsMessage(wallet, ACCOUNT), secret) }

    await expect(terms(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(rpc.calls).toHaveLength(0)
  })

  it('reports a write failure as a 500 rather than a silent success', async () => {
    const { wallet, secret } = keypair()
    rpc.error = { message: 'permission denied' }
    bodyToReturn = { version: TERMS_VERSION, wallet, signature: sign(termsMessage(wallet, ACCOUNT), secret) }

    await expect(terms(event())).rejects.toMatchObject({ statusCode: 500 })
  })
})
