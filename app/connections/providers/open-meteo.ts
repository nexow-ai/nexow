// Open-Meteo — keyless weather API (forecasts / historical). Service connector;
// widgets call its public REST endpoints via ctx.data.http().

import { openDataProvider } from './lib/openData'

export const openMeteo = openDataProvider({
  id: 'open_meteo',
  name: 'Open-Meteo',
  description:
    'Free open-source weather API. Keyless forecasts and historical weather for dry-run widgets via ctx.data.http().'
})
