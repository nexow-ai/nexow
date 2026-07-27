// Nager.Date — keyless public holidays API. Service connector; widgets call the
// public REST endpoints via ctx.data.http().

import { openDataProvider } from './lib/openData'

export const nagerDate = openDataProvider({
  id: 'nager_date',
  name: 'Nager.Date',
  description:
    'Public holidays API for 100+ countries. Keyless holiday calendars via ctx.data.http().'
})
