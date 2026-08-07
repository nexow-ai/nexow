// World Bank Indicators — keyless open data. Service connector; widgets call the
// public Indicators API via ctx.data.http().

import { openDataProvider } from './lib/openData'

export const worldBank = openDataProvider({
  id: 'world_bank',
  name: 'World Bank Indicators',
  description:
    'World Bank Open Data indicators (GDP, population, inflation, and more). Keyless via ctx.data.http() against https://api.worldbank.org/v2/country/<code>/indicator/<code>?format=json (format=json is required; the body is [metadata, rows] with rows newest-first and values often null — see the reference doc).'
})
