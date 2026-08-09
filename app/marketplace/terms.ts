// What a seller signs, in a module both halves can import.
//
// The message has to be built identically in two places — the browser hands it to
// the wallet, the server rebuilds it to verify the signature that comes back — and
// those two must never drift. The server rebuilding it (rather than being told what
// was signed) is the entire point: a caller who supplies both the message and the
// signature has proved only that it can sign something.
//
// Pure and dependency-free so `server/api/marketplace/terms.post.ts` can import it
// by relative path without dragging in the browser payment rail.

/** Bump to require a fresh acceptance from everyone.
 *
 *  v2 binds the acceptance to a Nexow account. v1 named only the version and the
 *  wallet, so the same signed bytes were valid for ANY account claiming that wallet
 *  — and since nothing verified the signature at all, the stored value proved
 *  nothing in either direction. A signature that does not say who agreed cannot be
 *  the evidence that someone did, so the message changed and the version went with
 *  it: that is what versioning is for. */
export const TERMS_VERSION = 2

/**
 * The oldest acceptance that still counts as accepted — a TRANSITION WINDOW, not a
 * permanent setting. **Raise this to TERMS_VERSION to end it**, at which point
 * everyone still on an older acceptance is asked to sign again the next time they go
 * to sell. Nothing else has to change.
 *
 * Why a window is safe here, and would not have been before: the two paths that could
 * MINT an unverified acceptance are both closed. 0138 revoked direct UPDATE on the
 * `marketplace_terms_*` columns, and 0139 revoked `accept_marketplace_terms` from
 * `authenticated` and put ed25519 verification in front of it. So the set of
 * unverified v1 rows is frozen at whatever already existed — the window lets those
 * sellers keep trading, it does not let anyone create a new one.
 *
 * What it does concede: a v1 row was never checked and its message named only the
 * version and the wallet, so it is not evidence that the account holder agreed. That
 * is the cost of not locking existing sellers out mid-flight, and it is bounded and
 * ends when this constant moves.
 */
export const TERMS_MIN_ACCEPTED_VERSION = 1

/**
 * The exact text the wallet signs. Deterministic and human-readable: whoever
 * inspects the stored signature later must be able to reconstruct precisely what
 * was agreed, so nothing variable (a timestamp, a nonce) goes in it.
 *
 * The account id is not "variable" in that sense — it is fixed for the life of the
 * account — and without it the signature is transferable between accounts. Replay
 * protection here is the binding, not a nonce, which is why the text stays
 * reproducible forever.
 */
export function termsMessage(wallet: string, accountId: string, version = TERMS_VERSION): string {
  return [
    `Nexow Marketplace — seller terms v${version}`,
    '',
    'I am listing my work for sale on the Nexow marketplace.',
    'Buyers pay me directly in USDC on Solana.',
    'Nexow holds no funds, takes no cut, and cannot reverse a settled payment.',
    'Published listings are public and permanent.',
    '',
    `Payout wallet: ${wallet}`,
    `Nexow account: ${accountId}`
  ].join('\n')
}
