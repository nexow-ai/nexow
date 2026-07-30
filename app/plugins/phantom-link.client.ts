// Catch the wallet's answer on the page load that comes back from the Phantom app.
//
// A deep-link request leaves this app entirely — the tab is replaced by the wallet,
// and what returns is a COLD LOAD carrying an encrypted reply in the query string.
// Nothing that was in memory when we left still exists, so the very first thing this
// build does on such a load is read that reply, before any component can render a
// wallet as disconnected or a purchase as unpaid.
//
// It runs at plugin time rather than on mount for one reason that matters and one
// that is merely tidy:
//
//   * A PAID ORDER MUST NOT BE LOST. The signature is the proof money moved; it is
//     written to the receipts store here, on the same tick it is decrypted, before
//     anything can fail or be closed. Everything after that is retryable — the
//     checkout finds the receipt and settles rather than charging again.
//   * The reply is single-use, and one of its params is a session. Consuming it
//     early means no second reader, and the address bar is rewritten as soon as the
//     router exists.

import {
  PHANTOM_PARAM_KEYS,
  readPhantomReturn,
  type PhantomReturn
} from '~/marketplace/phantomLink'
import { rememberReceipt } from '~/marketplace/receipts'

export default defineNuxtPlugin((nuxtApp) => {
  if (!import.meta.client) return

  const returned = readPhantomReturn(window.location.search)
  if (!returned) return

  // A payment that came back signed is money that has already moved. Record it
  // before anything else, so even a crash between here and the checkout leaves the
  // buyer with a receipt to finish rather than a charge with nothing to show.
  if (returned.action === 'pay' && returned.signature && returned.intent?.orderId) {
    rememberReceipt({
      orderId: returned.intent.orderId,
      assetId: returned.intent.assetId ?? '',
      signature: returned.signature,
      title: returned.intent.title ?? '',
      at: Date.now()
    })
  }

  // A wallet that just linked is connected, everywhere, immediately — the same
  // state an injected provider would have filled in.
  if (returned.action === 'connect' && returned.address) {
    useState<string | null>('nexow-wallet-address').value = returned.address
  }
  useState<boolean>('nexow-wallet-connecting').value = false
  if (returned.action === 'connect' && returned.error) {
    useState<string | null>('nexow-wallet-error').value = returned.error
  }

  // Park it for whichever surface was waiting: the listing page finishes a purchase,
  // the seller-terms modal files a signature.
  useState<PhantomReturn | null>('nexow-phantom-return').value = returned

  // Take the reply out of the address bar through the router, not history directly,
  // so the router's own idea of the query stays true and the deep-link engine does
  // not immediately write the params back.
  nuxtApp.hook('app:mounted', () => {
    nuxtApp.runWithContext(() => {
      const router = useRouter()
      const query = { ...router.currentRoute.value.query }
      let dirty = false
      for (const key of PHANTOM_PARAM_KEYS) {
        if (key in query) {
          delete query[key]
          dirty = true
        }
      }
      if (dirty) void router.replace({ query })
    })
  })
})
