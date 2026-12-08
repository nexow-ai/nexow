# Stripe, Wise, PayPal, Adyen and Plaid (read-only, the user's own credentials)

Nexow's server attaches each connection's credentials to every call. All five
are **read-only**. The proxy only allows the reads listed here, so **no money
can move** through these connections: charges, refunds, transfers, payouts and
invoices cannot be created or changed. Read them with
`ctx.data.venueGet({ provider, path, params })`. `history()` / `subscribe()`
throw.

## Stripe (`provider: 'stripe'`)

Use a **restricted key** (`rk_…`) with **Read** permission on the resources the
widgets need. A secret key also works, but the proxy still sends GETs only.

- Amounts are integers in the currency's minor unit (cents).
- Lists return `{ data, has_more }`: page with `starting_after=<last id>`, `limit` ≤ 100.
- Filter dates with `created[gte]` / `created[lt]` (unix seconds).

| Read | Path |
| --- | --- |
| Balance | `/v1/balance` |
| Ledger | `/v1/balance_transactions` |
| Payments | `/v1/charges`, `/v1/payment_intents`, `/v1/refunds`, `/v1/disputes` |
| Payouts | `/v1/payouts` |
| Billing | `/v1/customers`, `/v1/invoices`, `/v1/subscriptions` (`status`), `/v1/products`, `/v1/prices` |
| Events | `/v1/events` |

## Wise (`provider: 'wise'`)

Use a **personal API token** with **Read only** access, from Settings → API
tokens on wise.com (live or sandbox).

| Read | Path |
| --- | --- |
| Profiles | `/v2/profiles` → `[{ id, type }]` |
| Balances | `/v4/profiles/<profileId>/balances` with `{ types: 'STANDARD' }` |
| Activity | `/v1/profiles/<profileId>/activities` (`size`, `since`, `until`) |
| Transfers | `/v1/transfers` (`profile`, `limit`, `offset`, `createdDateStart`) |
| Rates | `/v1/rates` (`source`, `target`) |

Wise requires strong customer authentication for statements, so they are not
available.

## PayPal (`provider: 'paypal'`)

Use the **client ID and secret** of the user's own REST app (developer.paypal.com
→ Apps & Credentials, live or sandbox). Nexow's server exchanges them for a
short-lived token and reuses it until it expires.

| Read | Call |
| --- | --- |
| Transactions | `/v1/reporting/transactions` (`start_date`, `end_date`; at most 31 days per call; `fields: 'all'`) |
| Balances | `/v1/reporting/balances` (`currency_code`) |
| Invoices | `/v2/invoicing/invoices` |
| Subscriptions | `/v1/billing/plans`, `/v1/billing/subscriptions/<id>` |
| Disputes | `/v1/customer/disputes` |
| One payment | `/v2/checkout/orders/<id>`, `/v2/payments/captures/<id>` |

The reporting endpoints need **Transaction Search** enabled on the app.

## Adyen (`provider: 'adyen'`)

Use a **Management API key** whose API credential has read roles only.

| Read | Path |
| --- | --- |
| The key itself | `/v3/me` |
| Companies | `/v3/companies` |
| Merchant accounts | `/v3/merchants` |
| Merchant setup | `/v3/merchants/<id>/stores`, `/webhooks`, `/paymentMethodSettings` |
| Terminals | `/v3/companies/<id>/terminals` |

Payment-level reporting is not exposed by this API.

## Plaid (`provider: 'plaid'`)

For users who have **their own Plaid app**. The connection needs:
- the app's **client ID**;
- the **secret** for the chosen environment;
- the **access token** of an Item the app has already linked through Plaid
  Link.

Every read is a POST, and the adapter adds the connection's access token to
the body. Linking, token exchange and transfers are not available.

| Read | Path, `params.body` |
| --- | --- |
| Accounts | `/accounts/get` → `accounts[].balances.current` |
| Real-time balance | `/accounts/balance/get` (Plaid bills this in production) |
| Transactions | `/transactions/sync` (`{ cursor, count: 500 }`), `/transactions/get` (`{ start_date, end_date }`) |
| Recurring | `/transactions/recurring/get` |
| Investments | `/investments/holdings/get`, `/investments/transactions/get` |
| Loans and cards | `/liabilities/get` |
| Item | `/item/get`, `/institutions/get_by_id` |
