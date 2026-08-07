// Open-Meteo — keyless weather API (forecasts / historical). Service connector;
// widgets call its public REST endpoints via ctx.data.http().

import { openDataProvider } from './lib/openData'

export const openMeteo = openDataProvider({
  id: 'open_meteo',
  name: 'Open-Meteo',
  description:
    'Free open-source weather API. Keyless current conditions, forecasts, history and air quality via ctx.data.http() against https://api.open-meteo.com/v1/forecast?latitude=…&longitude=… (needs lat/lon — geocode a place name first via https://geocoding-api.open-meteo.com/v1/search?name=…). Hourly/daily data comes as parallel arrays; see the reference doc.'
})
