// POST /api/dao/members/link — join the DAO with a Solana wallet.
//
// Body: { wallet, signature } where `signature` is the wallet's ed25519 signature
// over daoLinkMessage(wallet, <caller's account id>) — or { wallet, transaction }, a
// never-sent transaction whose memo is that message, signed by the wallet (for
// wallets that can't sign a plain message). The server REBUILDS the message from the
// caller's own account id (app/dao/messages.ts), exactly like the marketplace seller
// terms — a signature over anything else proves nothing.
//
// On success the member's voting power is minted straight away when their
// reputation earns any (the cron would otherwise do it within minutes).

import { daoRoute } from '../../../utils/dao/route'
import { daoError } from '../../../utils/dao/errors'
import { isWallet, linkWallet, membershipView, syncOne, verifyLinkSignature, verifyLinkTransaction } from '../../../utils/dao/membership'
import type { DaoMembership } from '../../../../app/dao/types'

export default defineEventHandler(async (event): Promise<DaoMembership> => {
  const { db, settings, userId } = await daoRoute(event)
  const body = await readBody<{ wallet?: unknown; signature?: unknown; transaction?: unknown }>(event)
  const wallet = typeof body?.wallet === 'string' ? body.wallet.trim() : ''
  if (!isWallet(wallet)) daoError(400, 'invalid', 'wallet')
  let signature = typeof body?.signature === 'string' ? body.signature.trim() : ''
  if (typeof body?.transaction === 'string') {
    const proven = verifyLinkTransaction(wallet, userId, body.transaction)
    if (!proven) daoError(400, 'signature_invalid')
    signature = `memo:${proven}`
  } else if (!verifyLinkSignature(wallet, userId, signature)) {
    daoError(400, 'signature_invalid')
  }

  const row = await linkWallet(db, settings, userId, wallet, signature)
  const synced = await syncOne(db, settings, row)
  return membershipView(db, settings, userId, synced)
})
