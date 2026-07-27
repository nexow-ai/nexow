// Wikipedia / Wikimedia REST — keyless knowledge API. Service connector; widgets
// call page summaries etc. via ctx.data.http().

import { openDataProvider } from './lib/openData'

export const wikipedia = openDataProvider({
  id: 'wikipedia',
  name: 'Wikipedia',
  description:
    'Wikimedia REST API for Wikipedia summaries and related pages. Keyless via ctx.data.http().'
})
