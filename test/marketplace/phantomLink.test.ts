// The deep-link conversation with the Phantom app — the mobile half of the payment
// rail, where the app is NOT RUNNING for the part that matters.
//
// Every claim here is about something that has to survive a page that stopped
// existing. A request leaves for the wallet, the tab is replaced, and what comes back
// is a cold load carrying an encrypted answer in a query string. So:
//
//   * the RETURN URL has to be exact. It is the only way back, it is built by hand,
//     and a mistake in it doesn't error — it strands a payment somewhere useless.
//   * the INTENT has to outlive the trip and be consumed exactly once, because
//     Phantom returns a signature and no idea what it was for. Replaying one would
//     re-settle an order.
//   * a REFUSAL has to read as a refusal. Someone dismissing an approval sheet is a
//     normal outcome; reporting it as a failure teaches people the app is broken.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  PHANTOM_PARAM_KEYS,
  PHANTOM_RETURN_KEY,
  clearPhantomLink,
  connectUrl,
  phantomLinkAddress,
  phantomLinkReady,
  readPhantomReturn,
  rememberIntent,
  returnUrl,
  signTransactionUrl,
  strippedUrl,
  takeIntent
} from '~/marketplace/phantomLink'

const APP = 'https://nexow.ai'

beforeEach(() => {
  localStorage.clear()
  clearPhantomLink()
})

afterEach(() => {
  localStorage.clear()
})

describe('the URL Phantom sends us back to', () => {
  it('marks what it is answering, and keeps the page it belongs to', () => {
    const url = new URL(returnUrl('pay', `${APP}/?market=abc123`))
    expect(url.origin + url.pathname).toBe(`${APP}/`)
    expect(url.searchParams.get('market')).toBe('abc123')
    expect(url.searchParams.get(PHANTOM_RETURN_KEY)).toBe('pay')
  })

  // A second trip that inherited the first one's reply would try to decrypt a stale
  // payload with a fresh key, and fail in a way that looks like a rejected payment.
  it('strips a previous reply before asking again', () => {
    const stale = `${APP}/?market=abc123&${PHANTOM_RETURN_KEY}=connect&data=OLD&nonce=OLD&errorCode=4001`
    const url = new URL(returnUrl('pay', stale))

    expect(url.searchParams.get(PHANTOM_RETURN_KEY)).toBe('pay')
    expect(url.searchParams.get('data')).toBeNull()
    expect(url.searchParams.get('nonce')).toBeNull()
    expect(url.searchParams.get('errorCode')).toBeNull()
    // …without touching the keys this module doesn't own.
    expect(url.searchParams.get('market')).toBe('abc123')
  })

  it('clears every one of its own params out of the address bar', () => {
    const carrying = `${APP}/?w=Forex&${PHANTOM_PARAM_KEYS.map((k) => `${k}=x`).join('&')}`
    const left = strippedUrl(carrying)

    for (const key of PHANTOM_PARAM_KEYS) expect(left).not.toContain(`${key}=`)
    expect(left).toContain('w=Forex')
  })
})

describe('the request that starts a link', () => {
  it('carries this browser’s public key, the cluster and the way back', () => {
    const url = new URL(connectUrl('mainnet-beta', `${APP}/?${PHANTOM_RETURN_KEY}=connect`, APP))

    expect(url.origin + url.pathname).toBe('https://phantom.app/ul/v1/connect')
    expect(url.searchParams.get('cluster')).toBe('mainnet-beta')
    expect(url.searchParams.get('app_url')).toBe(APP)
    expect(url.searchParams.get('redirect_link')).toBe(`${APP}/?${PHANTOM_RETURN_KEY}=connect`)
    expect(url.searchParams.get('dapp_encryption_public_key')).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)
  })

  // The keypair must survive the trip — it is the only thing that can read the reply.
  it('reuses the same keypair across requests until the link is cleared', () => {
    const first = new URL(connectUrl('mainnet-beta', APP, APP))
      .searchParams.get('dapp_encryption_public_key')
    const second = new URL(connectUrl('mainnet-beta', APP, APP))
      .searchParams.get('dapp_encryption_public_key')
    expect(second).toBe(first)

    clearPhantomLink()
    const third = new URL(connectUrl('mainnet-beta', APP, APP))
      .searchParams.get('dapp_encryption_public_key')
    expect(third).not.toBe(first)
  })

  it('is not ready to send anything else until a session comes back', () => {
    connectUrl('mainnet-beta', APP, APP)
    expect(phantomLinkReady()).toBe(false)
    expect(phantomLinkAddress()).toBeNull()
  })
})

describe('why we left, remembered across the trip', () => {
  it('comes back once and only once', () => {
    rememberIntent({ action: 'pay', at: Date.now(), orderId: 'order-1', assetId: 'asset-1' })

    expect(takeIntent()?.orderId).toBe('order-1')
    // A reload must not replay a payment.
    expect(takeIntent()).toBeNull()
  })

  it('expires, so a link opened tomorrow can’t resurrect yesterday’s order', () => {
    rememberIntent({ action: 'pay', at: Date.now() - 60 * 60 * 1000, orderId: 'stale' })
    expect(takeIntent()).toBeNull()
  })

  // Phantom will not sign anything without a session, so buying from a phone that has
  // never linked is TWO trips. The first one has to carry why it happened, or the
  // second one starts with someone stranded on a page that has forgotten them.
  it('carries what a connection was for, so the second trip can start itself', () => {
    rememberIntent({ action: 'connect', at: Date.now(), resume: 'pay', assetId: 'asset-1' })
    const returned = readPhantomReturn(`?${PHANTOM_RETURN_KEY}=connect&errorCode=4001`)

    expect(returned?.action).toBe('connect')
    expect(returned?.intent?.resume).toBe('pay')
    expect(returned?.intent?.assetId).toBe('asset-1')
  })
})

describe('reading the wallet’s reply', () => {
  it('says nothing about an ordinary page load', () => {
    expect(readPhantomReturn('?market=abc123')).toBeNull()
  })

  // 4001 is the EIP-1193 "user rejected" convention; -32603 is a dismissed sheet.
  // Both are somebody changing their mind, and must not read as a failure.
  it('reports a dismissed approval as a rejection, not a failure', () => {
    rememberIntent({ action: 'pay', at: Date.now(), orderId: 'order-1' })
    const returned = readPhantomReturn(`?${PHANTOM_RETURN_KEY}=pay&errorCode=4001`)

    expect(returned?.action).toBe('pay')
    expect(returned?.error).toBe('rejected')
    expect(returned?.intent?.orderId).toBe('order-1')
    expect(returned?.signature).toBeUndefined()
  })

  // A session Phantom no longer honours is "you are not connected", and the stored
  // link has to go — otherwise every later request is sent against a dead session.
  it('drops the link when the wallet says the session is gone', () => {
    connectUrl('mainnet-beta', APP, APP)
    const before = new URL(connectUrl('mainnet-beta', APP, APP))
      .searchParams.get('dapp_encryption_public_key')

    const returned = readPhantomReturn(`?${PHANTOM_RETURN_KEY}=connect&errorCode=4900`)
    expect(returned?.error).toBe('noWallet')

    const after = new URL(connectUrl('mainnet-beta', APP, APP))
      .searchParams.get('dapp_encryption_public_key')
    expect(after).not.toBe(before)
  })

  it('refuses a reply it cannot read rather than inventing one', () => {
    connectUrl('mainnet-beta', APP, APP)
    const returned = readPhantomReturn(
      `?${PHANTOM_RETURN_KEY}=connect&phantom_encryption_public_key=11111111111111111111111111111112&nonce=2&data=3`
    )
    expect(returned?.error).toBe('failed')
    expect(returned?.address).toBeUndefined()
  })
})

// The DAO's two trips. Joining signs a message (like the seller terms); a member's
// vote is SPONSORED, so the wallet signs a transaction it must NOT send — Nexow's fee
// payer co-signs and broadcasts — and what comes back is the signed transaction itself.
describe('the DAO round trips', () => {
  /** Play Phantom: answer the connect, then seal `payload` for the dapp's key. */
  async function linkedReply(action: string, payload: Record<string, unknown>): Promise<string> {
    const nacl = (await import('tweetnacl')).default
    const { base58, base58Decode } = await import('~/marketplace/solana')
    const dappPub = base58Decode(new URL(connectUrl('devnet', APP, APP)).searchParams.get('dapp_encryption_public_key')!)
    const wallet = nacl.box.keyPair()
    const shared = nacl.box.before(dappPub, wallet.secretKey)
    const seal = (body: Record<string, unknown>) => {
      const nonce = nacl.randomBytes(24)
      return { data: base58(nacl.box.after(new TextEncoder().encode(JSON.stringify(body)), nonce, shared)), nonce: base58(nonce) }
    }
    const connected = seal({ public_key: 'FzU1FkP7phbZstnhWM1ZiErzpGAysB24QRT9vxom37RE', session: 'session-1' })
    const back = readPhantomReturn(`?${PHANTOM_RETURN_KEY}=connect&phantom_encryption_public_key=${base58(wallet.publicKey)}&data=${connected.data}&nonce=${connected.nonce}`)
    expect(back?.address).toBe('FzU1FkP7phbZstnhWM1ZiErzpGAysB24QRT9vxom37RE')
    const reply = seal(payload)
    return `?${PHANTOM_RETURN_KEY}=${action}&data=${reply.data}&nonce=${reply.nonce}`
  }

  it('marks a vote trip so the return knows what it is answering', () => {
    expect(new URL(returnUrl('daoVote', `${APP}/?community=dao&proposal=p1`)).searchParams.get(PHANTOM_RETURN_KEY)).toBe('daoVote')
  })

  it('will not ask for a signature before a session exists', () => {
    expect(() => signTransactionUrl('abc', APP)).toThrow()
  })

  it('asks the wallet to SIGN, not send, a vote — with the session it holds', async () => {
    await linkedReply('daoVote', {})
    const url = new URL(signTransactionUrl('3x7Tx', `${APP}/?${PHANTOM_RETURN_KEY}=daoVote`))
    expect(url.origin + url.pathname).toBe('https://phantom.app/ul/v1/signTransaction')
    expect(url.searchParams.get('payload')).toBeTruthy()
    expect(url.searchParams.get('redirect_link')).toContain(`${PHANTOM_RETURN_KEY}=daoVote`)
  })

  it('brings back the signed transaction and the vote it belongs to', async () => {
    const query = await linkedReply('daoVote', { transaction: 'SignedTx58' })
    rememberIntent({ action: 'daoVote', at: Date.now(), wallet: 'w', proposalId: 'p1', voteId: 'v1', choice: 'approve' })
    const returned = readPhantomReturn(query)

    expect(returned?.action).toBe('daoVote')
    expect(returned?.transaction).toBe('SignedTx58')
    expect(returned?.intent?.voteId).toBe('v1')
    expect(returned?.intent?.proposalId).toBe('p1')
  })

  it('brings back the membership signature for a join', async () => {
    const query = await linkedReply('daoJoin', { signature: 'Sig58' })
    rememberIntent({ action: 'daoJoin', at: Date.now(), wallet: 'FzU1FkP7phbZstnhWM1ZiErzpGAysB24QRT9vxom37RE', version: 1 })
    const returned = readPhantomReturn(query)

    expect(returned?.action).toBe('daoJoin')
    expect(returned?.signature).toBe('Sig58')
    expect(returned?.intent?.wallet).toBe('FzU1FkP7phbZstnhWM1ZiErzpGAysB24QRT9vxom37RE')
  })
})
