// NXW, client side: the minting panel's data, the mint itself and the devnet faucet.
//
// Minting is one transaction the server builds — the buyer's USDC (or SOL, at a quote)
// to the DAO treasury and the NXW to them, pre-signed by the mint authority — that the
// buyer's wallet SIGNS (not sends) and the server co-signs as fee payer and broadcasts.
// Signing happens in the wallet the person picked (Solflare, Phantom, MetaMask…).

import type { DaoNxw } from '~/dao/types'
import { signTransactionsWithWallet } from '~/marketplace/solana'
import { daoErrorCode, daoFetch } from './useDao'

const info = ref<DaoNxw | null>(null)
const step = ref<'connect' | 'build' | 'sign' | 'send' | null>(null)
const faucetBusy = ref(false)

export function useNxw() {
  const wallet = useSolanaWallet()

  async function load(): Promise<void> {
    try {
      info.value = await daoFetch<DaoNxw>('/api/dao/nxw')
    } catch {
      // Keep the last panel; a failed read must not blank it.
    }
  }

  async function address(): Promise<string | null> {
    step.value = 'connect'
    // connect() hands back the picked wallet at once, or opens the picker.
    return await wallet.connect()
  }

  /** Mint `amount` NXW, paying in USDC (1:1) or SOL (at the server's quote). Resolves
   *  with the signature, or an error code. */
  async function mint(amount: number, pay: 'usdc' | 'sol' = 'usdc'): Promise<{ signature: string } | { code: string }> {
    try {
      const owner = await address()
      if (!owner) return { code: wallet.installed.value ? 'rejected' : 'no_wallet' }
      step.value = 'build'
      const built = await daoFetch<{ transaction: string }>('/api/dao/nxw/build', { method: 'POST', body: { wallet: owner, amount, pay } })
      step.value = 'sign'
      const [signed] = await signTransactionsWithWallet([built.transaction])
      step.value = 'send'
      const res = await daoFetch<{ signature: string }>('/api/dao/nxw/submit', { method: 'POST', body: { transaction: signed } })
      void load()
      return res
    } catch (err) {
      return { code: daoErrorCode(err) }
    } finally {
      step.value = null
    }
  }

  /** Devnet: 100 test USDC to the connected wallet. */
  async function faucet(): Promise<{ signature: string } | { code: string }> {
    faucetBusy.value = true
    try {
      const owner = await wallet.connect()
      if (!owner) return { code: wallet.installed.value ? 'rejected' : 'no_wallet' }
      return await daoFetch<{ signature: string }>('/api/dao/nxw/faucet', { method: 'POST', body: { wallet: owner } })
    } catch (err) {
      return { code: daoErrorCode(err) }
    } finally {
      faucetBusy.value = false
    }
  }

  return {
    info: computed(() => info.value),
    step: readonly(step),
    faucetBusy: readonly(faucetBusy),
    load,
    mint,
    faucet
  }
}

/** Test hook. */
export function __resetNxwForTests(): void {
  info.value = null
  step.value = null
  faucetBusy.value = false
}
