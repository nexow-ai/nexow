// The browser half of the payment rail: talk to Phantom, move USDC, hand back a
// signature. Nothing here decides what anything costs — the amount and the payee
// come from an order the server opened (create_marketplace_order), and the server
// independently verifies the resulting transaction before anything unlocks.
//
// Two deliberate shapes:
//
//   * @solana/web3.js and @solana/spl-token are DYNAMICALLY imported. They are
//     ~200 kB that only a buyer at checkout ever needs; loading them eagerly would
//     tax every boot of an app most of whose users never buy anything.
//
//   * RPC goes through our own /api/marketplace/rpc proxy rather than straight at a
//     public Solana endpoint. Public endpoints rate-limit and CORS-block browsers,
//     and the proxy keeps whichever provider a deployment pays for out of the
//     client bundle.
//
// Phantom submits the transaction itself (signAndSendTransaction), so the wallet —
// not this app — is the thing holding keys and broadcasting.
//
// MOBILE. A phone browser has no extension to inject a provider, so on a phone none
// of the above exists. There are two answers and the app offers both:
//
//   * the DEEP LINK (app/marketplace/phantomLink.ts) — the phone's own browser stays
//     where it is, and the transaction built here travels to the Phantom app and
//     comes back signed. `buildUsdcTransfer` is shared by both paths precisely so
//     the bytes a phone signs are the bytes an extension signs.
//   * the HAND-OFF (`phantomBrowseUrl`) — reopen the page inside Phantom's own
//     in-app browser, which injects a provider exactly as the extension does, after
//     which every function in this file works unchanged.

import { base58Encode, base58Decode as decodeBase58 } from '~/marketplace/base58'
import {
  mergeLegsByWallet,
  orderMemo,
  USDC_DECIMALS,
  MEMO_PROGRAM_ID,
  type PayoutLeg
} from '~/marketplace/usdc'

/** Why a payment attempt stopped, in terms the checkout dialog can translate. */
export type PayErrorCode =
  | 'noWallet'
  | 'rejected'
  | 'insufficient'
  | 'noTokenAccount'
  | 'network'
  | 'failed'

export class PayError extends Error {
  code: PayErrorCode
  constructor(code: PayErrorCode, message?: string) {
    super(message ?? code)
    this.code = code
    this.name = 'PayError'
  }
}

/** The slice of Phantom's injected provider this app uses. */
interface PhantomProvider {
  isPhantom?: boolean
  isConnected?: boolean
  publicKey?: { toBase58(): string } | null
  connect(options?: { onlyIfTrusted?: boolean }): Promise<{ publicKey: { toBase58(): string } }>
  disconnect(): Promise<void>
  signAndSendTransaction(tx: unknown): Promise<{ signature: string }>
  /** Sign WITHOUT sending — the DAO's sponsored votes, where the server adds the fee
   *  payer's signature after checking the bytes and broadcasts. */
  signTransaction?(tx: unknown): Promise<unknown>
  signAllTransactions?(txs: unknown[]): Promise<unknown[]>
  /** Sign arbitrary bytes. Costs nothing and touches no chain — used for consent
   *  (the seller terms), never for value. */
  signMessage?(message: Uint8Array, encoding?: string): Promise<{ signature: Uint8Array }>
  on?(event: string, handler: (...args: unknown[]) => void): void
  off?(event: string, handler: (...args: unknown[]) => void): void
  removeListener?(event: string, handler: (...args: unknown[]) => void): void
}

interface PhantomWindow {
  phantom?: { solana?: PhantomProvider }
  solana?: PhantomProvider
}

/** Phantom's provider, or null when the extension isn't there. `window.phantom.solana`
 *  is preferred: `window.solana` is a legacy alias other wallets also claim. */
export function phantomProvider(): PhantomProvider | null {
  // `import.meta.client` says this bundle is the browser one, NOT that a window is
  // there to read right now: a timer can still fire after the document it belonged to
  // is gone. Asking for the object itself is the only check that is true whenever it
  // is asked.
  if (!import.meta.client || typeof window === 'undefined') return null
  const w = window as unknown as PhantomWindow
  const injected = w.phantom?.solana ?? w.solana
  return injected?.isPhantom ? injected : null
}

/** True when Phantom is installed in this browser. */
export function hasPhantom(): boolean {
  return !!phantomProvider()
}

/** Where to send someone who doesn't have it yet. */
export const PHANTOM_INSTALL_URL = 'https://phantom.app/download'

/**
 * True on a phone or tablet — where a browser extension cannot exist, so a missing
 * provider means "hand off to the app", not "install something".
 *
 * Deliberately a device question rather than a viewport one: a narrow desktop window
 * still has the extension, and an iPad in landscape still doesn't. This is why it
 * does not reuse usePhoneLayout, which answers how wide the window is.
 */
export function isMobileBrowser(): boolean {
  if (!import.meta.client) return false
  const ua = navigator.userAgent
  if (/Android|iPhone|iPod|iPad|Windows Phone|IEMobile|Opera Mini/i.test(ua)) return true
  // iPadOS 13+ ships a desktop user agent; the touch points give it away.
  return /Macintosh/.test(ua) && navigator.maxTouchPoints > 1
}

/**
 * The universal link that reopens `target` inside Phantom's in-app browser.
 *
 * This is the whole mobile story. Phantom's browser injects the same provider the
 * extension does, so once someone lands there, connecting, signing the seller terms
 * and paying all run the ordinary desktop code path — there is no second protocol to
 * keep correct. The current URL is carried across verbatim, which matters because
 * every marketplace surface is addressable (`/?market=<id>`): you arrive on the
 * listing you left, not on the home screen.
 *
 * Both halves must be URL-encoded; `ref` is what Phantom shows as the requesting app.
 */
export function phantomBrowseUrl(target?: string, ref?: string): string {
  const url = target ?? (import.meta.client ? window.location.href : '')
  const origin = ref ?? (import.meta.client ? window.location.origin : '')
  return `https://phantom.app/ul/browse/${encodeURIComponent(url)}?ref=${encodeURIComponent(origin)}`
}

/**
 * Resolve once Phantom's provider exists, or null if it never shows up.
 *
 * Injection is normally synchronous and long done by the time any of this runs, so
 * the common case returns immediately. The wait covers the two cases where it
 * isn't: a cold extension start-up, and Phantom's in-app browser on a slow phone.
 * Without it, a one-shot check at mount decides "no wallet here" permanently and the
 * UI offers an install link to someone who already has it.
 */
export function waitForPhantom(timeoutMs = 3000): Promise<PhantomProvider | null> {
  const existing = phantomProvider()
  if (existing || !import.meta.client) return Promise.resolve(existing)

  return new Promise((resolve) => {
    const started = Date.now()
    const timer = setInterval(() => {
      // A poll that outlives its page is not merely wasteful — it is a timer reaching
      // for a document that no longer exists. Give up the moment there is nothing
      // left to look at.
      if (typeof window === 'undefined') {
        clearInterval(timer)
        resolve(null)
        return
      }
      const provider = phantomProvider()
      if (provider || Date.now() - started >= timeoutMs) {
        clearInterval(timer)
        resolve(provider)
      }
    }, 150)
  })
}

/**
 * Follow the wallet's own idea of which account is connected, and stop when the
 * returned function is called.
 *
 * Necessary because the address can change without this app asking: switching
 * accounts in Phantom, or disconnecting the site from inside the wallet. An app that
 * only ever learns an address from its own connect() call will happily go on
 * offering to pay from — or be paid at — an account the wallet has already left.
 *
 * `accountChanged` hands back a PublicKey, or nothing when the new account has not
 * trusted this site; the latter is a disconnect as far as this app is concerned.
 */
export function watchPhantomAccount(onChange: (address: string | null) => void): () => void {
  const provider = phantomProvider()
  if (!provider || typeof provider.on !== 'function') return () => {}

  const onAccountChanged = (...args: unknown[]) => {
    const key = args[0] as { toBase58?: () => string } | null | undefined
    onChange(typeof key?.toBase58 === 'function' ? key.toBase58() : null)
  }
  const onConnect = (...args: unknown[]) => onAccountChanged(...args)
  const onDisconnect = () => onChange(null)

  provider.on('accountChanged', onAccountChanged)
  provider.on('connect', onConnect)
  provider.on('disconnect', onDisconnect)

  return () => {
    // Providers have shipped both spellings of the remover over the years, and an
    // older one has neither — in which case the listeners simply live as long as the
    // page, which is what they did before anyway.
    const remove = provider.off ?? provider.removeListener
    if (typeof remove !== 'function') return
    remove.call(provider, 'accountChanged', onAccountChanged)
    remove.call(provider, 'connect', onConnect)
    remove.call(provider, 'disconnect', onDisconnect)
  }
}

/**
 * Connect the wallet and return its address. `silent` reconnects only if the user
 * already trusted this site — used on mount so a returning buyer sees their wallet
 * without a popup, and never prompts anyone who hasn't asked for it.
 */
export async function connectPhantom(silent = false): Promise<string | null> {
  const provider = phantomProvider()
  if (!provider) {
    if (silent) return null
    throw new PayError('noWallet')
  }
  try {
    const { publicKey } = await provider.connect(silent ? { onlyIfTrusted: true } : undefined)
    return publicKey.toBase58()
  } catch (err) {
    if (silent) return null
    // Phantom DROPS a connect request that arrives while it is locked: the person
    // unlocks, approves, and the original promise still rejects — often as 4001 "User
    // rejected the request", which reads as a cancel and used to fail the join in
    // silence. If the site is trusted now, a silent connect succeeds with no second
    // popup, and that (not the stale rejection) is the truth.
    const recovered = await recoverConnection(provider)
    if (recovered) return recovered
    throw new PayError(isUserRejection(err) ? 'rejected' : 'failed', errorText(err))
  }
}

async function recoverConnection(provider: PhantomProvider): Promise<string | null> {
  try {
    if (provider.isConnected && provider.publicKey) return provider.publicKey.toBase58()
    const { publicKey } = await provider.connect({ onlyIfTrusted: true })
    return publicKey ? publicKey.toBase58() : null
  } catch {
    return null
  }
}

export async function disconnectPhantom(): Promise<void> {
  try {
    await phantomProvider()?.disconnect()
  } catch {
    // Disconnecting is best-effort: the UI drops the address either way.
  }
}

/**
 * Sign a plain-text message with the connected wallet and return the signature,
 * base58-encoded.
 *
 * This is CONSENT, not a transaction: no chain is touched, no fee is paid and
 * nothing moves. It is how the seller terms are accepted — a checkbox proves a
 * click happened in some browser, whereas this proves the holder of the payout key
 * agreed to be paid at it, which is the actual claim.
 *
 * bs58 is not a dependency, and pulling one in for a single encode would be
 * absurd, so the (short, well-defined) base58 encoder is inline below.
 */
export async function signMessageWithPhantom(message: string): Promise<string> {
  const provider = phantomProvider()
  if (!provider) throw new PayError('noWallet')
  if (typeof provider.signMessage !== 'function') throw new PayError('failed', 'signMessage unsupported')

  const address = await connectPhantom()
  if (!address) throw new PayError('rejected')

  const bytes = new TextEncoder().encode(message)
  try {
    const { signature } = await provider.signMessage(bytes, 'utf8')
    return base58(signature)
  } catch (err) {
    if (isUserRejection(err)) throw new PayError('rejected', errorText(err))
    // Phantom answers "Unexpected error" when a request lands while its previous popup
    // (the connect, a moment ago) is still closing. One more try, a beat later, opens a
    // clean popup; a second failure is reported, and the caller can prove the wallet
    // another way (signMemoProofWithPhantom).
    await new Promise(r => setTimeout(r, 700))
    try {
      const { signature } = await provider.signMessage(bytes, 'utf8')
      return base58(signature)
    } catch (again) {
      throw new PayError(isUserRejection(again) ? 'rejected' : 'failed', errorText(again))
    }
  }
}

/** Bytes → base58 and back. The codec itself lives in `marketplace/base58.ts` so
 *  the server can verify a seller's signature without importing this browser-only
 *  module; these two keep the names and the PayError contract every caller here
 *  already depends on.
 *
 *  Exported for their tests: what is stored as proof of a seller's consent is only
 *  worth anything if it is the signature the wallet actually produced. */
export const base58 = base58Encode

/** base58 → bytes, throwing a PayError so checkout paths catch it like any other
 *  wallet failure. Needed since the mobile hand-off started speaking Phantom's
 *  deep-link protocol: the wallet's encryption key, the nonce and the encrypted
 *  payload all arrive base58-encoded in a query string. */
export function base58Decode(text: string): Uint8Array {
  try {
    return decodeBase58(text)
  } catch (err) {
    throw new PayError('failed', errorText(err))
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Phantom reports a declined popup as code 4001 (the EIP-1193 convention). */
function isUserRejection(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code
  if (code === 4001 || code === '4001') return true
  return /reject|denied|cancel/i.test(errorText(err))
}

/** The JSON-RPC endpoint the browser talks to (our proxy, absolute — web3.js
 *  requires a full URL). */
function rpcEndpoint(): string {
  return `${window.location.origin}/api/marketplace/rpc`
}

export interface PayInput {
  /** Where the money goes (the listing's payout address). */
  sellerWallet: string
  /** Decimal USDC, exactly as the order quotes it. */
  amount: number
  /** Stamped into the transaction's memo so the verifier can match it. */
  orderId: string
  /** The USDC mint for this deployment's cluster. */
  mint: string
  /**
   * THE SPLIT, exactly as create_marketplace_order quoted it: the seller's remainder
   * plus one leg per upstream author owed a royalty.
   *
   * Every leg rides the SAME transaction. That is the whole design: a royalty paid by a
   * second transfer the buyer might never send — or that might fail on its own — is not
   * a royalty, it is a promise. One transaction means all of it settles or none of it
   * does, with no escrow to hold and no sweep to go wrong later.
   *
   * Absent or empty falls back to paying `sellerWallet` the whole `amount`, which is
   * what a listing with no ancestry quotes anyway and what every order quoted before
   * royalties existed.
   */
  payouts?: PayoutLeg[]
}

/** The legs to actually transfer: the quoted split, or the whole amount to the seller
 *  when there is no split to honour. */
function legsOf(input: PayInput): PayoutLeg[] {
  const quoted = (input.payouts ?? []).filter((leg) => leg.amountUsdc > 0)
  if (quoted.length) return quoted
  return [{ kind: 'seller', wallet: input.sellerWallet, username: '', amountUsdc: input.amount, bps: 0, depth: 0 }]
}

/**
 * Build the USDC transfer, ready to sign, from `payer`.
 *
 * The transaction is three instructions at most: create the seller's USDC account
 * if they have never held any (the buyer pays that ~0.002 SOL rent — it is the only
 * way a first-time seller can be paid at all), the checked transfer itself, and the
 * memo carrying the order id.
 *
 * Building is separated from signing because there are now two ways to sign it and
 * exactly one right way to build it. The extension hands the object straight to an
 * injected provider; a phone with no provider sends the SAME bytes to the Phantom
 * app over a deep link. A second copy of this assembly is a second place for the
 * memo, the mint or the decimals to drift — and every one of those drifts is a
 * payment the server then refuses to match to its order.
 */
async function buildUsdcTransfer(input: PayInput, payer: string) {
  // `buffer` is imported explicitly rather than leaning on a global: Vite does not
  // polyfill Node globals, and the memo instruction needs real bytes.
  const [{ Connection, PublicKey, Transaction, TransactionInstruction }, splToken, { Buffer }] =
    await Promise.all([
      import('@solana/web3.js'),
      import('@solana/spl-token'),
      import('buffer')
    ])
  const {
    TOKEN_PROGRAM_ID,
    getAssociatedTokenAddressSync,
    createAssociatedTokenAccountInstruction,
    createTransferCheckedInstruction
  } = splToken

  const buyer = new PublicKey(payer)
  const mint = new PublicKey(input.mint)
  // One transfer per RECIPIENT, not per leg: two legs can legitimately name the same
  // address, and on chain that is one balance. Merging keeps the transaction smaller
  // and makes it match exactly what the server verifies.
  const recipients = mergeLegsByWallet(legsOf(input))
  const units = recipients.reduce((sum, r) => sum + r.units, 0n)

  const connection = new Connection(rpcEndpoint(), 'confirmed')

  const buyerAta = getAssociatedTokenAddressSync(mint, buyer, false, TOKEN_PROGRAM_ID)

  // Balance first: a friendly "you need N more USDC" beats a wallet popup that
  // fails simulation with a program error nobody can read. Checked against the TOTAL
  // of every leg — the royalties are part of the price, not an extra.
  let held = 0n
  try {
    const balance = await connection.getTokenAccountBalance(buyerAta)
    held = BigInt(balance.value.amount)
  } catch {
    // No token account at all — the wallet has never held USDC.
    held = 0n
  }
  if (held < units) throw new PayError('insufficient')

  const tx = new Transaction()

  for (const recipient of recipients) {
    const owner = new PublicKey(recipient.wallet)
    const ata = getAssociatedTokenAddressSync(mint, owner, true, TOKEN_PROGRAM_ID)

    // A recipient who has never received USDC has no account for it yet. Creating it
    // costs the buyer ~0.002 SOL of rent and is the only way a first-time seller — or a
    // first-time royalty earner — can be paid at all.
    let ataExists = false
    try {
      ataExists = !!(await connection.getAccountInfo(ata))
    } catch {
      throw new PayError('network')
    }
    if (!ataExists) {
      tx.add(createAssociatedTokenAccountInstruction(buyer, ata, owner, mint, TOKEN_PROGRAM_ID))
    }

    tx.add(
      createTransferCheckedInstruction(
        buyerAta,
        mint,
        ata,
        buyer,
        recipient.units,
        USDC_DECIMALS,
        [],
        TOKEN_PROGRAM_ID
      )
    )
  }

  // The memo is what proves this transfer settles THIS order rather than some other
  // payment to the same seller.
  tx.add(
    new TransactionInstruction({
      keys: [],
      programId: new PublicKey(MEMO_PROGRAM_ID),
      data: Buffer.from(orderMemo(input.orderId), 'utf8')
    })
  )

  try {
    const { blockhash } = await connection.getLatestBlockhash('confirmed')
    tx.recentBlockhash = blockhash
    tx.feePayer = buyer
  } catch {
    throw new PayError('network')
  }

  return tx
}

/**
 * Move `amount` USDC from the connected wallet to `sellerWallet` and return the
 * transaction signature.
 *
 * This is the injected-provider path — a desktop extension, or Phantom's own
 * in-app browser. Phantom submits the transaction itself, so the wallet, not this
 * app, is the thing holding keys and broadcasting.
 */
export async function payWithPhantom(input: PayInput): Promise<string> {
  const provider = phantomProvider()
  if (!provider) throw new PayError('noWallet')

  const address = await connectPhantom()
  if (!address) throw new PayError('rejected')

  const tx = await buildUsdcTransfer(input, address)

  try {
    const { signature } = await provider.signAndSendTransaction(tx)
    return signature
  } catch (err) {
    if (isUserRejection(err)) throw new PayError('rejected')
    if (/insufficient/i.test(errorText(err))) throw new PayError('insufficient')
    throw new PayError('failed', errorText(err))
  }
}

/**
 * The same transfer, serialized unsigned and base58-encoded.
 *
 * This is what a phone sends to the Phantom app when there is no provider to call:
 * Phantom's deep-link protocol takes a serialized transaction, signs it, submits it
 * and hands the signature back through a redirect. Signatures are deliberately not
 * required at serialization time — the whole point is that nothing here can sign.
 */
export async function buildTransferForLink(input: PayInput, payer: string): Promise<string> {
  const tx = await buildUsdcTransfer(input, payer)
  const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false })
  return base58(new Uint8Array(bytes))
}

// ---------------------------------------------------------------------------------
// DAO: sign server-built transactions
// ---------------------------------------------------------------------------------

/**
 * Sign transactions the SERVER built (DAO proposals, sponsored votes) without
 * sending them, and return them base64-encoded for the server to relay or co-sign.
 *
 * The wallet signs FIRST and the server last: a sponsored vote's fee payer is a
 * Nexow key, so the wallet cannot broadcast it alone, and the server co-signs only
 * if the bytes match what it built (server/utils/dao/cosign.ts). Anything the
 * wallet changes (it may not, because the fee payer is not the user) would fail
 * that check rather than move value.
 */
/**
 * Prove a wallet by SIGNING (never sending) a transaction whose only instruction is a
 * memo carrying `message` — for wallets that can't sign a plain message (Phantom's
 * "Unexpected error" on signMessage, Ledger-backed accounts). Returns the signed
 * transaction, base64. No fee is paid: nothing is ever broadcast.
 */
export async function signMemoProofWithPhantom(message: string, wallet: string): Promise<string> {
  const provider = phantomProvider()
  if (!provider) throw new PayError('noWallet')
  if (typeof provider.signTransaction !== 'function') throw new PayError('failed', 'signTransaction unsupported')
  const [tx, { Buffer }] = await Promise.all([buildMemoProofTx(message, wallet), import('buffer')])
  try {
    const signed = await provider.signTransaction(tx) as { serialize(o: object): Uint8Array }
    return Buffer.from(signed.serialize({ requireAllSignatures: true, verifySignatures: false })).toString('base64')
  } catch (err) {
    throw new PayError(isUserRejection(err) ? 'rejected' : 'failed', errorText(err))
  }
}

export async function signTransactionsWithPhantom(base64s: string[]): Promise<string[]> {
  const provider = phantomProvider()
  if (!provider) throw new PayError('noWallet')
  const address = await connectPhantom()
  if (!address) throw new PayError('rejected')
  const [{ Transaction }, { Buffer }] = await Promise.all([import('@solana/web3.js'), import('buffer')])
  const txs = base64s.map(b64 => Transaction.from(Buffer.from(b64, 'base64')))
  try {
    let signed: unknown[]
    if (txs.length > 1 && typeof provider.signAllTransactions === 'function') {
      signed = await provider.signAllTransactions(txs)
    } else if (typeof provider.signTransaction === 'function') {
      signed = []
      for (const tx of txs) signed.push(await provider.signTransaction(tx))
    } else {
      throw new PayError('failed', 'signTransaction unsupported')
    }
    return signed.map(tx =>
      Buffer.from((tx as { serialize(o: object): Uint8Array }).serialize({ requireAllSignatures: false, verifySignatures: false })).toString('base64')
    )
  } catch (err) {
    if (err instanceof PayError) throw err
    if (isUserRejection(err)) throw new PayError('rejected')
    throw new PayError('failed', errorText(err))
  }
}

/** Sign AND send a server-built transaction the wallet pays for itself (council
 *  vetoes and payout approvals). Returns the signature. */
export async function signAndSendBase64WithPhantom(base64: string): Promise<string> {
  const provider = phantomProvider()
  if (!provider) throw new PayError('noWallet')
  const address = await connectPhantom()
  if (!address) throw new PayError('rejected')
  const [{ Transaction }, { Buffer }] = await Promise.all([import('@solana/web3.js'), import('buffer')])
  const tx = Transaction.from(Buffer.from(base64, 'base64'))
  try {
    const { signature } = await provider.signAndSendTransaction(tx)
    return signature
  } catch (err) {
    if (isUserRejection(err)) throw new PayError('rejected')
    if (/insufficient/i.test(errorText(err))) throw new PayError('insufficient')
    throw new PayError('failed', errorText(err))
  }
}

// ─── The picked wallet ───────────────────────────────────────────────────────────
// The DAO signs through whichever wallet the person picked (Solflare, Phantom,
// MetaMask… via the Wallet Standard, app/wallet/standard.ts). With none picked —
// phones, surfaces without the picker — these fall back to Phantom's injected API.

/** The never-sent memo transaction that proves a wallet (see signMemoProofWithPhantom). */
async function buildMemoProofTx(message: string, wallet: string) {
  const [{ Connection, PublicKey, Transaction, TransactionInstruction }, { Buffer }, { MEMO_PROGRAM_ID }] = await Promise.all([
    import('@solana/web3.js'),
    import('buffer'),
    import('~/dao/messages')
  ])
  const owner = new PublicKey(wallet)
  const { blockhash } = await new Connection(rpcEndpoint(), 'confirmed').getLatestBlockhash('confirmed')
  const tx = new Transaction({ feePayer: owner, recentBlockhash: blockhash })
  tx.add(new TransactionInstruction({
    programId: new PublicKey(MEMO_PROGRAM_ID),
    keys: [{ pubkey: owner, isSigner: true, isWritable: false }],
    data: Buffer.from(message, 'utf8')
  }))
  return tx
}

function walletError(err: unknown): PayError {
  if (err instanceof PayError) return err
  if (isUserRejection(err)) return new PayError('rejected', errorText(err))
  if (/insufficient/i.test(errorText(err))) return new PayError('insufficient')
  return new PayError('failed', errorText(err))
}

async function picked() {
  const { activeWallet, chainId, walletCluster } = await import('~/wallet/standard')
  const a = activeWallet()
  return a ? { ...a, chain: chainId(walletCluster()) } : null
}

/** Sign a plain message with the picked wallet. Returns the signature, base58. */
export async function signMessageWithWallet(message: string): Promise<string> {
  const a = await picked()
  if (!a) return signMessageWithPhantom(message)
  const { standardSignMessage } = await import('~/wallet/standard')
  try {
    return base58(await standardSignMessage(a.wallet, a.account, new TextEncoder().encode(message)))
  } catch (err) {
    throw walletError(err)
  }
}

/** Sign (not send) server-built transactions with the picked wallet; base64 in and out. */
export async function signTransactionsWithWallet(base64s: string[]): Promise<string[]> {
  const a = await picked()
  if (!a) return signTransactionsWithPhantom(base64s)
  const [{ standardSignTransaction }, { Buffer }] = await Promise.all([import('~/wallet/standard'), import('buffer')])
  const out: string[] = []
  try {
    for (const b64 of base64s) {
      const signed = await standardSignTransaction(a.wallet, a.account, new Uint8Array(Buffer.from(b64, 'base64')), a.chain)
      out.push(Buffer.from(signed).toString('base64'))
    }
  } catch (err) {
    throw walletError(err)
  }
  return out
}

/** Sign AND send a server-built transaction with the picked wallet; the signature, base58. */
export async function signAndSendBase64WithWallet(base64: string): Promise<string> {
  const a = await picked()
  if (!a) return signAndSendBase64WithPhantom(base64)
  const [{ standardSignAndSend }, { Buffer }] = await Promise.all([import('~/wallet/standard'), import('buffer')])
  try {
    return base58(await standardSignAndSend(a.wallet, a.account, new Uint8Array(Buffer.from(base64, 'base64')), a.chain))
  } catch (err) {
    throw walletError(err)
  }
}

/** Prove the picked wallet with a never-sent memo transaction; signed, base64. */
export async function signMemoProofWithWallet(message: string, wallet: string): Promise<string> {
  const a = await picked()
  if (!a) return signMemoProofWithPhantom(message, wallet)
  const [{ standardSignTransaction }, { Buffer }, tx] = await Promise.all([
    import('~/wallet/standard'),
    import('buffer'),
    buildMemoProofTx(message, wallet)
  ])
  try {
    const unsigned = tx.serialize({ requireAllSignatures: false, verifySignatures: false })
    return Buffer.from(await standardSignTransaction(a.wallet, a.account, new Uint8Array(unsigned), a.chain)).toString('base64')
  } catch (err) {
    throw walletError(err)
  }
}

/** A USDC transfer (the DAO donation), signed and sent by the picked wallet. */
export async function payWithWallet(input: PayInput): Promise<string> {
  const a = await picked()
  if (!a) return payWithPhantom(input)
  const [{ standardSignAndSend }, tx] = await Promise.all([import('~/wallet/standard'), buildUsdcTransfer(input, a.account.address)])
  try {
    const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false })
    return base58(await standardSignAndSend(a.wallet, a.account, new Uint8Array(bytes), a.chain))
  } catch (err) {
    throw walletError(err)
  }
}
