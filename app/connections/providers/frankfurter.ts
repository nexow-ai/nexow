// Frankfurter — keyless ECB FX rates. Service connector; widgets call the public
// REST API via ctx.data.http().

import { openDataProvider } from './lib/openData'

export const frankfurter = openDataProvider({
  id: 'frankfurter',
  name: 'Frankfurter',
  description:
    'Free ECB foreign-exchange rates API. Keyless latest and historical FX pairs via ctx.data.http().'
})
