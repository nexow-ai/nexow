// Nager.Date — keyless public holidays API. Service connector; widgets call the
// public REST endpoints via ctx.data.http().

import { openDataProvider } from './lib/openData'

export const nagerDate = openDataProvider({
  id: 'nager_date',
  name: 'Nager.Date',
  description:
    'Public holidays API for 100+ countries. Keyless via ctx.data.http() against https://date.nager.at/api/v3/PublicHolidays/<year>/<ISO2> (also NextPublicHolidays/<ISO2>, LongWeekend/<year>/<ISO2>, AvailableCountries). counties: null means nationwide; filter types to "Public" for days off.'
})
