// NASA Open APIs — free API key (or the shared DEMO_KEY) for APOD, Near Earth
// Object tracking, Earth imagery and more. No candle data of its own; widgets
// reach endpoints through the venue-REST capability (ctx.data.venueGet),
// routed through the Nitro proxy at /api/connections/nasa — the key is
// attached server-side as the `api_key` query param.

import { venueRestProvider } from './lib/venueRest'

export const nasa = venueRestProvider({
  id: 'nasa',
  name: 'NASA Open APIs',
  description:
    "NASA Open APIs — Astronomy Picture of the Day, Near Earth Object tracking, Earth imagery and more. Add a free key from api.nasa.gov (or use DEMO_KEY, no signup) and read via ctx.data.venueGet({ provider: 'nasa', path: '/planetary/apod' }) — the key is attached server-side. See the reference doc for endpoints.",
  proxyRoute: 'nasa',
  ping: { path: '/planetary/apod', params: {} }
})
