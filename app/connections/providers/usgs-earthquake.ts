// USGS Earthquake — keyless GeoJSON feeds. Service connector; widgets call the
// public FDSN event API via ctx.data.http().

import { openDataProvider } from './lib/openData'

export const usgsEarthquake = openDataProvider({
  id: 'usgs_earthquake',
  name: 'USGS Earthquake',
  description:
    'USGS Earthquake Hazards GeoJSON feeds. Keyless recent and significant quakes via ctx.data.http().'
})
