// Talking to the Phantom APP from a phone's own browser — the half of the payment
// rail that exists because no phone browser will ever inject a wallet provider.
//
// The extension path is a function call: the provider is right there, you hand it a
// transaction and it hands back a signature. On a phone there is no provider and no
// function to call, so the conversation happens through the address bar instead:
//
//   1. this app leaves for `phantom.app/ul/v1/<method>`, carrying an encrypted
//      request and a `redirect_link` back to itself
//   2. Phantom opens, the person approves (or doesn't)
//   3. Phantom returns to `redirect_link` with the encrypted answer in the query
//
// Everything that makes this more than a URL builder follows from step 2: the app is
// NOT RUNNING while it happens. Whatever must survive — the key that can read the
// answer, and what the answer was even for — has to be on disk before we leave, and
// picked back up from a cold page load. That is what `rememberIntent` and the link
// record below are; nothing here holds state in memory.
//
// THE ENCRYPTION IS NOT OPTIONAL AND NOT OURS TO CHOOSE. Phantom specifies
// x25519-xsalsa20-poly1305 (NaCl `box`) between a keypair this browser generates and
// one Phantom returns on connect. Query strings travel through the OS, browser
// history and anything watching the redirect, so the payload — including the session
// token that authorises later requests — is never in the clear. tweetnacl is the
// reference implementation of exactly that construction.
//
// WHAT IS AND ISN'T A SECRET HERE. The x25519 secret key encrypts a conversation
// with Phantom; it is not a spending key and cannot sign anything. Phantom holds the
// only key that moves money, and every request still has to be approved by hand in
// the wallet. So localStorage is the right home for it: it must outlive a full page
// load (that is the entire mechanism), and the worst a stolen copy can do is read
// replies to requests the thief would also have to get approved.

import nacl from 'tweetnacl'
import { base58, base58Decode, PayError, type PayErrorCode } from '~/marketplace/solana'

/** Phantom's universal-link base. Everything below is `<base>/<method>?<params>`. */
const PHANTOM_UL = 'https://phantom.app/ul/v1'

/** The query key that marks a page load as a return trip from the wallet, and says
 *  what it is answering. One bare key naming its own surface, like every other
 *  addressable thing in this app (see app/deeplink/params.ts). */
export const PHANTOM_RETURN_KEY = 'phantom'

/** The params Phantom appends to `redirect_link`. Stripped from the URL as soon as
 *  they are read: they are single-use, and one of them is an encrypted session. */
export const PHANTOM_PARAM_KEYS = [
  PHANTOM_RETURN_KEY,
  'phantom_encryption_public_key',
  'nonce',
  'data',
  'errorCode',
  'errorMessage'
]

const LINK_KEY = 'nexow-phantom-link'
const INTENT_KEY = 'nexow-phantom-intent'

/** How long a departure stays worth coming back to. Long enough for a slow app
 *  switch and a careful read of the approval sheet; short enough that a link opened
 *  tomorrow doesn't resurrect yesterday's order. */
const INTENT_TTL_MS = 20 * 60 * 1000

/** What this app asked the wallet to do. */
export type PhantomAction = 'connect' | 'pay' | 'terms' | 'daoJoin' | 'daoVote'

/**
 * Why we left, remembered across the trip.
 *
 * Phantom returns a signature and nothing else — it has no idea what the signature
 * was for. Without this, a page coming back from a payment knows money moved and not
 * which order it settled, which is precisely the state a marketplace must never be in.
 */
export interface PhantomIntent {
  action: PhantomAction
  at: number
  /** pay: the order the signature settles, and what to reopen. */
  orderId?: string
  assetId?: string
  title?: string
  /** terms / daoJoin / daoVote: what was signed, and by which address. */
  wallet?: string
  version?: number
  /** daoVote: the ballot the signed transaction votes on, and the server's record
   *  of the built vote it has to be handed back to. */
  proposalId?: string
  voteId?: string
  choice?: 'approve' | 'deny' | 'veto'
  /**
   * connect: what the connection was FOR.
   *
   * Phantom requires a session before it will sign anything, so paying or accepting
   * the terms from a phone that has never linked is two round trips, not one. Without
   * this, the second one is the user's problem: they come back connected, on a page
   * that has forgotten what they were doing, and have to find their way back to the
   * buy button they already pressed.
   */
  resume?: 'pay' | 'terms' | 'daoJoin'
}

/** The live link with the wallet, as it survives on disk. */
interface LinkRecord {
  /** This browser's x25519 keypair, base58. Encrypts the conversation; signs nothing. */
  secretKey: string
  publicKey: string
  /** Phantom's half of it, learned at connect. */
  peerKey?: string
  /** The opaque token Phantom requires on every later request. */
  session?: string
  /** The wallet that connected. */
  address?: string
}

// ---------------------------------------------------------------------------------
// The record on disk
// ---------------------------------------------------------------------------------

function readLink(): LinkRecord | null {
  if (!import.meta.client) return null
  try {
    const raw = JSON.parse(localStorage.getItem(LINK_KEY) ?? 'null') as LinkRecord | null
    return raw && typeof raw.secretKey === 'string' && typeof raw.publicKey === 'string' ? raw : null
  } catch {
    return null
  }
}

function writeLink(next: LinkRecord): void {
  if (!import.meta.client) return
  try {
    localStorage.setItem(LINK_KEY, JSON.stringify(next))
  } catch {
    // A blocked storage means the round trip cannot work, which the caller finds out
    // when the reply can't be decrypted. Nothing useful to do here.
  }
}

/** Forget the wallet entirely — a fresh keypair, a dead session. What "disconnect"
 *  means when there is no provider to disconnect from. */
export function clearPhantomLink(): void {
  if (!import.meta.client) return
  try {
    localStorage.removeItem(LINK_KEY)
    localStorage.removeItem(INTENT_KEY)
  } catch {
    // ignore
  }
}

/** The keypair for this conversation, created on first use. Kept until the link is
 *  cleared: it is what the reply to a request in flight will be encrypted to. */
function ensureKeys(): LinkRecord {
  const existing = readLink()
  if (existing) return existing
  const pair = nacl.box.keyPair()
  const record: LinkRecord = {
    secretKey: base58(pair.secretKey),
    publicKey: base58(pair.publicKey)
  }
  writeLink(record)
  return record
}

/** The address the linked wallet last reported, if the link is complete. */
export function phantomLinkAddress(): string | null {
  const link = readLink()
  return link?.session && link.address ? link.address : null
}

/** True when a request can be sent without connecting first. */
export function phantomLinkReady(): boolean {
  return !!phantomLinkAddress()
}

// ---------------------------------------------------------------------------------
// The intent that survives the trip
// ---------------------------------------------------------------------------------

export function rememberIntent(intent: PhantomIntent): void {
  if (!import.meta.client) return
  try {
    localStorage.setItem(INTENT_KEY, JSON.stringify(intent))
  } catch {
    // ignore
  }
}

/** Read the pending intent and consume it — a return trip happens exactly once, and
 *  a reload must not replay it. */
export function takeIntent(): PhantomIntent | null {
  if (!import.meta.client) return null
  try {
    const raw = JSON.parse(localStorage.getItem(INTENT_KEY) ?? 'null') as PhantomIntent | null
    localStorage.removeItem(INTENT_KEY)
    if (!raw || typeof raw.action !== 'string') return null
    if (Date.now() - (raw.at ?? 0) > INTENT_TTL_MS) return null
    return raw
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------------
// The sealed envelope
// ---------------------------------------------------------------------------------

function sharedKey(link: LinkRecord, peerKey?: string): Uint8Array {
  const peer = peerKey ?? link.peerKey
  if (!peer) throw new PayError('noWallet', 'phantom link not established')
  return nacl.box.before(base58Decode(peer), base58Decode(link.secretKey))
}

function seal(link: LinkRecord, payload: Record<string, unknown>): { nonce: string; payload: string } {
  const key = sharedKey(link)
  const nonce = nacl.randomBytes(24)
  const boxed = nacl.box.after(new TextEncoder().encode(JSON.stringify(payload)), nonce, key)
  return { nonce: base58(nonce), payload: base58(boxed) }
}

function unseal(
  link: LinkRecord,
  data: string,
  nonce: string,
  peerKey?: string
): Record<string, unknown> | null {
  try {
    const opened = nacl.box.open.after(base58Decode(data), base58Decode(nonce), sharedKey(link, peerKey))
    if (!opened) return null
    return JSON.parse(new TextDecoder().decode(opened)) as Record<string, unknown>
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------------
// Where Phantom sends us back to
// ---------------------------------------------------------------------------------

/**
 * An absolute URL back into this app, marked with what it is answering.
 *
 * Any leftover Phantom params are stripped first, so a second trip never inherits
 * the first one's reply — the return handler would otherwise try to decrypt a stale
 * payload with a fresh key.
 */
export function returnUrl(action: PhantomAction, target?: string): string {
  const base = target ?? (import.meta.client ? window.location.href : '')
  const url = new URL(base || 'https://nexow.ai/')
  for (const key of PHANTOM_PARAM_KEYS) url.searchParams.delete(key)
  url.searchParams.set(PHANTOM_RETURN_KEY, action)
  return url.toString()
}

/** The current URL with every Phantom param removed — what the address bar is
 *  rewritten to once a reply has been read. */
export function strippedUrl(href: string): string {
  const url = new URL(href)
  for (const key of PHANTOM_PARAM_KEYS) url.searchParams.delete(key)
  return `${url.pathname}${url.search}${url.hash}`
}

// ---------------------------------------------------------------------------------
// The three requests
// ---------------------------------------------------------------------------------

/** Ask the wallet for its address and a session. The only request that needs no
 *  session of its own — it is the one that creates it. */
export function connectUrl(cluster: string, redirect: string, appUrl: string): string {
  const link = ensureKeys()
  const params = new URLSearchParams({
    dapp_encryption_public_key: link.publicKey,
    cluster,
    app_url: appUrl,
    redirect_link: redirect
  })
  return `${PHANTOM_UL}/connect?${params.toString()}`
}

/** Hand over a serialized transaction for the wallet to sign AND submit. Phantom
 *  broadcasts it, so the signature that comes back is already on its way to chain. */
export function signAndSendUrl(transaction: string, redirect: string): string {
  const link = readLink()
  if (!link?.session) throw new PayError('noWallet', 'phantom link not established')
  const { nonce, payload } = seal(link, { transaction, session: link.session })
  const params = new URLSearchParams({
    dapp_encryption_public_key: link.publicKey,
    nonce,
    redirect_link: redirect,
    payload
  })
  return `${PHANTOM_UL}/signAndSendTransaction?${params.toString()}`
}

/** Sign plain text. Consent, not value: no chain is touched and nothing moves. */
export function signMessageUrl(message: string, redirect: string): string {
  const link = readLink()
  if (!link?.session) throw new PayError('noWallet', 'phantom link not established')
  const { nonce, payload } = seal(link, {
    session: link.session,
    message: base58(new TextEncoder().encode(message)),
    display: 'utf8'
  })
  const params = new URLSearchParams({
    dapp_encryption_public_key: link.publicKey,
    nonce,
    redirect_link: redirect,
    payload
  })
  return `${PHANTOM_UL}/signMessage?${params.toString()}`
}

/** Hand over a serialized transaction (base58) for the wallet to SIGN ONLY. What comes
 *  back is the signed transaction, not a signature: someone else still has to add their
 *  part and broadcast it — the DAO's sponsored vote, where Nexow pays the fee. */
export function signTransactionUrl(transaction: string, redirect: string): string {
  const link = readLink()
  if (!link?.session) throw new PayError('noWallet', 'phantom link not established')
  const { nonce, payload } = seal(link, { transaction, session: link.session })
  const params = new URLSearchParams({
    dapp_encryption_public_key: link.publicKey,
    nonce,
    redirect_link: redirect,
    payload
  })
  return `${PHANTOM_UL}/signTransaction?${params.toString()}`
}

// ---------------------------------------------------------------------------------
// Coming back
// ---------------------------------------------------------------------------------

/** What a return trip turned out to be. */
export interface PhantomReturn {
  action: PhantomAction
  intent: PhantomIntent | null
  /** Set when the wallet said no, or the reply couldn't be read. */
  error?: PayErrorCode
  /** connect: the wallet that linked. */
  address?: string
  /** pay / terms / daoJoin: what the wallet signed. */
  signature?: string
  /** daoVote: the signed transaction itself (base58), for the server to co-sign. */
  transaction?: string
}

/**
 * Phantom's error codes, in the terms the dialogs already translate.
 *
 * 4001 is the EIP-1193 "user rejected" convention and -32603 is what Phantom sends
 * when the approval sheet is dismissed; both are someone changing their mind, which
 * is a normal outcome and must never be reported as a failure. 4900/4100 mean the
 * session this app was holding is no longer good — the honest answer there is "you
 * are not connected", so the link is cleared and the UI offers to connect again.
 */
function mapError(code: string): PayErrorCode {
  if (code === '4001' || code === '-32603' || code === '-32003') return 'rejected'
  if (code === '4900' || code === '4100' || code === '-32602') return 'noWallet'
  return 'failed'
}

/**
 * Read the wallet's reply out of a query string, or null when this is an ordinary
 * page load.
 *
 * Consumes the intent, so a reload can never re-settle an order or re-file a
 * signature. The caller is expected to strip the params from the address bar
 * immediately afterwards.
 */
export function readPhantomReturn(search: string): PhantomReturn | null {
  if (!import.meta.client) return null
  const params = new URLSearchParams(search)
  const raw = params.get(PHANTOM_RETURN_KEY)
  if (!raw) return null

  const action: PhantomAction = raw === 'pay' || raw === 'terms' || raw === 'daoJoin' || raw === 'daoVote' ? raw : 'connect'
  const intent = takeIntent()

  const errorCode = params.get('errorCode')
  if (errorCode) {
    const error = mapError(errorCode)
    if (error === 'noWallet') clearPhantomLink()
    return { action, intent, error }
  }

  const link = readLink()
  const data = params.get('data')
  const nonce = params.get('nonce')
  if (!link || !data || !nonce) return { action, intent, error: 'failed' }

  if (action === 'connect') {
    const peerKey = params.get('phantom_encryption_public_key')
    if (!peerKey) return { action, intent, error: 'failed' }
    const opened = unseal(link, data, nonce, peerKey)
    const address = typeof opened?.public_key === 'string' ? opened.public_key : ''
    const session = typeof opened?.session === 'string' ? opened.session : ''
    if (!address || !session) return { action, intent, error: 'failed' }
    writeLink({ ...link, peerKey, session, address })
    return { action, intent, address }
  }

  const opened = unseal(link, data, nonce)
  if (action === 'daoVote') {
    const transaction = typeof opened?.transaction === 'string' ? opened.transaction : ''
    if (!transaction) return { action, intent, error: 'failed' }
    return { action, intent, transaction }
  }
  const signature = typeof opened?.signature === 'string' ? opened.signature : ''
  if (!signature) return { action, intent, error: 'failed' }
  return { action, intent, signature }
}
