// Frankfurter — keyless ECB FX rates. Service connector; widgets call the public
// REST API via ctx.data.http().

import { openDataProvider } from './lib/openData'

export const frankfurter = openDataProvider({
  id: 'frankfurter',
  name: 'Frankfurter',
  description:
    'Free ECB foreign-exchange reference rates (one fixing per business day — not a live ticker, no crypto). Keyless via ctx.data.http() against https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,GBP, historical /v1/<YYYY-MM-DD>, time series /v1/<from>..<to>.'
})
