// Payments venues read with the user's own credentials, over the shared
// services proxy (POST /api/connections/services → server/utils/serviceRest.ts):
// Stripe (restricted key), Wise (personal API token), PayPal (REST app client
// ID + secret, exchanged server-side for a token), Adyen (Management API key)
// and Plaid (the user's own Plaid client ID + secret and an Item access
// token). All are READ-ONLY at the proxy: GET reads, plus Plaid's read POSTs.
// No money can move through these connections. Widgets read them with
// ctx.data.venueGet; history()/subscribe() throw.

import type { VenueRestParams } from '~/connections/contract'
import { callService, serviceRestProvider } from './lib/serviceRest'
import type { MarketProvider, ProviderConnection } from './lib/types'

export const stripe: MarketProvider = serviceRestProvider({
  id: 'stripe',
  name: 'Stripe',
  description:
    "Stripe account data (read-only; amounts are in the currency's minor unit, e.g. cents). Balance: ctx.data.venueGet({ provider: 'stripe', path: '/v1/balance' }). Lists (limit ≤ 100, paginate with starting_after): '/v1/charges', '/v1/payment_intents', '/v1/balance_transactions', '/v1/payouts', '/v1/refunds', '/v1/disputes', '/v1/customers', '/v1/invoices', '/v1/subscriptions' (status), '/v1/products', '/v1/prices', '/v1/events'. Filter by date with created[gte]=<unix seconds>.",
  ping: { path: '/v1/balance' }
})

export const wise: MarketProvider = serviceRestProvider({
  id: 'wise',
  name: 'Wise',
  description:
    "Wise multi-currency account (read-only). Profiles: ctx.data.venueGet({ provider: 'wise', path: '/v2/profiles' }) → [{ id, type }]. Balances: '/v4/profiles/<profileId>/balances' with { types: 'STANDARD' } → [{ currency, amount: { value } }]. Activity: '/v1/profiles/<profileId>/activities' ({ size, since, until }). Transfers: '/v1/transfers' ({ profile, limit, offset, createdDateStart }). FX: '/v1/rates' ({ source: 'EUR', target: 'USD' }). Statements need strong customer authentication and are not available.",
  ping: { path: '/v2/profiles' }
})

export const paypal: MarketProvider = serviceRestProvider({
  id: 'paypal',
  name: 'PayPal',
  description:
    "PayPal business account (read-only, through the user's own REST app). Transactions: ctx.data.venueGet({ provider: 'paypal', path: '/v1/reporting/transactions', params: { start_date: '2026-11-01T00:00:00Z', end_date: '2026-11-30T23:59:59Z', fields: 'all', page_size: 100 } }) (max 31 days per call; needs Transaction Search enabled on the app). Balances: '/v1/reporting/balances' ({ currency_code }). Also '/v2/invoicing/invoices', '/v1/billing/plans', '/v1/billing/subscriptions/<id>', '/v1/customer/disputes', '/v2/checkout/orders/<id>', '/v2/payments/captures/<id>'.",
  ping: { path: '/v1/catalogs/products', params: { page_size: 1 } }
})

export const adyen: MarketProvider = serviceRestProvider({
  id: 'adyen',
  name: 'Adyen',
  description:
    "Adyen Management API (read-only): the API credential's company and merchant accounts and their setup. ctx.data.venueGet({ provider: 'adyen', path: '/v3/me' }); '/v3/companies', '/v3/merchants', '/v3/merchants/<id>/stores', '/v3/merchants/<id>/webhooks', '/v3/companies/<id>/terminals', '/v3/merchants/<id>/paymentMethodSettings'. Payment-level reporting is not exposed by this API.",
  ping: { path: '/v3/me' }
})

/** Plaid reads take the Item's access token in the JSON body; the adapter adds
 *  the connection's token unless the widget passed one. */
export function plaidBody(raw: unknown, accessToken: string): string {
  let body: Record<string, unknown> = {}
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Plaid params.body must be a JSON object')
    body = parsed as Record<string, unknown>
  }
  if (body.access_token === undefined && accessToken) body.access_token = accessToken
  return JSON.stringify(body)
}

function plaidCall(apiKey: string, meta: Record<string, string> | undefined, path: string, raw?: unknown): Promise<unknown> {
  const token = (meta?.accessToken ?? '').trim()
  return callService('plaid', apiKey, meta, path, { body: plaidBody(raw, token) })
}

const plaidRest = serviceRestProvider({
  id: 'plaid',
  name: 'Plaid',
  description:
    "Bank and brokerage data of an Item linked through the user's OWN Plaid app (read-only). Every call is a POST read whose body gets the connection's access token: ctx.data.venueGet({ provider: 'plaid', path: '/accounts/get' }) → { accounts: [{ name, type, balances: { current, available, iso_currency_code } }] }. Also '/transactions/sync' (params.body = JSON.stringify({ cursor, count: 500 })), '/transactions/get' ({ start_date, end_date }), '/investments/holdings/get', '/investments/transactions/get', '/liabilities/get', '/item/get', '/accounts/balance/get' (real-time; billed by Plaid in production).",
  ping: { path: '/item/get' }
})

export const plaid: MarketProvider = {
  ...plaidRest,
  async validate({ apiKey, meta }) {
    if (!(meta?.accessToken ?? '').trim()) throw new Error('Paste the access token of an Item your Plaid app has linked (access-sandbox-… or access-production-…)')
    await plaidCall(apiKey, meta, '/item/get')
    return {}
  },
  async restGet(params: VenueRestParams, conn: ProviderConnection | null): Promise<unknown> {
    if (!conn) throw new Error('Connect Plaid to use this data')
    const path = (params.path || '').trim()
    if (!path.startsWith('/') || path.includes('..')) throw new Error(`Invalid Plaid path '${path}'`)
    return plaidCall(conn.apiKey, conn.meta, path, params.params?.body)
  }
}

export const PAYMENTS_PROVIDERS = { stripe, wise, paypal, adyen, plaid }
