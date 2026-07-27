// World Bank Indicators — keyless open data. Service connector; widgets call the
// public Indicators API via ctx.data.http().

import { openDataProvider } from './lib/openData'

export const worldBank = openDataProvider({
  id: 'world_bank',
  name: 'World Bank Indicators',
  description:
    'World Bank Open Data indicators (GDP, population, and more). Keyless REST via ctx.data.http().'
})
