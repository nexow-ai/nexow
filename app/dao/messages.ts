// What a member signs to tie a Solana wallet to their Nexow account for the DAO.
//
// Same contract as the marketplace seller terms (app/marketplace/terms.ts): the
// message is built identically in the browser (handed to the wallet) and on the
// server (rebuilt to verify the signature), and the server NEVER accepts the text
// from the caller. Binding the account id is what makes the signature
// non-transferable — the same bytes signed for one account prove nothing for another.
//
// Pure and dependency-free so server routes can import it by relative path.

/** Bump to require every member to re-link (e.g. if the wording's commitments change). */
export const DAO_LINK_VERSION = 1

export function daoLinkMessage(wallet: string, accountId: string, version = DAO_LINK_VERSION): string {
  return [
    `Nexow DAO — membership v${version}`,
    '',
    'I am joining the Nexow DAO with this wallet.',
    'My voting power comes from my Nexow reputation and cannot be sold or transferred.',
    'My votes are recorded publicly on the Solana blockchain.',
    '',
    `Wallet: ${wallet}`,
    `Nexow account: ${accountId}`
  ].join('\n')
}

/**
 * The SPL Memo program. When a wallet can't sign a plain message (Phantom's "Unexpected
 * error" on signMessage; Ledger-backed accounts), membership is proven instead by a
 * transaction carrying daoLinkMessage as its memo, signed by the wallet and NEVER sent:
 * the server checks the signature over those exact bytes and records it, nothing more.
 */
export const MEMO_PROGRAM_ID = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'
