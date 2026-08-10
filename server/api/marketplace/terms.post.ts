// Accept the seller terms — with the signature actually checked.
//
// The terms record answers one question: did the holder of this payout key agree,
// on behalf of this account, to be paid at that key? Until now nothing asked it.
// `accept_marketplace_terms` (0087) validated that the signature was at least 32
// characters and wrote it down, so the stored "proof" was a string the client chose.
// Worse, a table-level UPDATE grant meant the columns could be PATCHed directly
// without even that (closed in 0138).
//
// Verification cannot live in the RPC: Postgres has no ed25519 primitive for raw
// Solana keys (pgcrypto does PGP, not this), so the check has to happen here and the
// database has to stop accepting the claim from anyone else. 0139 revokes execute on
// `accept_marketplace_terms` from `authenticated`; this route holds the service role
// and is now the only way in.
//
// What makes the check meaningful, beyond calling verify():
//
//   * THE MESSAGE IS REBUILT, NEVER RECEIVED. A caller that supplies the signed text
//     alongside the signature has proved only that it can sign something. The server
//     constructs the message from the version it accepts, the wallet being claimed
//     and the CALLER'S OWN account id, so a valid signature is necessarily a
//     signature over this account's terms.
//   * THE KEY IS THE WALLET. A Solana address IS the ed25519 public key, so
//     verifying against the claimed address is what ties the signature to the payout
//     destination — there is no separate key to look up or trust.
//   * ONLY THE CURRENT VERSION. Accepting v1 when v2 is in force would let a seller
//     stay on superseded terms forever, which is the thing the version number exists
//     to prevent.

import nacl from 'tweetnacl'
import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { base58DecodeExact } from '../../../app/marketplace/base58'
import { TERMS_VERSION, termsMessage } from '../../../app/marketplace/terms'

interface Body {
  wallet?: string
  signature?: string
  version?: number
}

/** ed25519: a Solana public key is 32 bytes, a signature 64. */
const KEY_BYTES = 32
const SIG_BYTES = 64

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to set up selling' })
  const userId = authUserId(user)

  const body = await readBody<Body>(event)
  const wallet = (body?.wallet ?? '').trim()
  const signature = (body?.signature ?? '').trim()
  const version = Number(body?.version)

  if (version !== TERMS_VERSION) {
    throw createError({ statusCode: 400, statusMessage: 'These are not the current seller terms' })
  }

  // Decoded to an EXACT length: base58 alone would accept "abc" as a public key.
  const publicKey = base58DecodeExact(wallet, KEY_BYTES)
  if (!publicKey) throw createError({ statusCode: 400, statusMessage: 'That is not a Solana address' })

  const signatureBytes = base58DecodeExact(signature, SIG_BYTES)
  if (!signatureBytes) throw createError({ statusCode: 400, statusMessage: 'That is not a wallet signature' })

  const message = new TextEncoder().encode(termsMessage(wallet, userId, TERMS_VERSION))

  let ok = false
  try {
    ok = nacl.sign.detached.verify(message, signatureBytes, publicKey)
  } catch {
    // Malformed input that survived the length checks — treat as a failed proof
    // rather than a 500, because that is what it is.
    ok = false
  }
  if (!ok) {
    throw createError({ statusCode: 400, statusMessage: 'That signature does not match this wallet' })
  }

  // Only now does the claim reach the database, and only through the service role:
  // the RPC still owns the write (it keeps wallet and terms consistent in one
  // statement), but it is no longer callable by the client that wants the row.
  const db = serviceRoleClient()
  const { error } = await db.rpc('accept_marketplace_terms', {
    p_version: TERMS_VERSION,
    p_wallet: wallet,
    p_signature: signature,
    p_user: userId
  })

  if (error) {
    console.error('[marketplace] could not record the seller terms', userId, error)
    throw createError({ statusCode: 500, statusMessage: 'Could not record your acceptance' })
  }

  return { accepted: true as const, version: TERMS_VERSION, wallet }
})
