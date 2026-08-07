// USGS Earthquake — keyless GeoJSON feeds. Service connector; widgets call the
// public FDSN event API via ctx.data.http().

import { openDataProvider } from './lib/openData'

export const usgsEarthquake = openDataProvider({
  id: 'usgs_earthquake',
  name: 'USGS Earthquake',
  description:
    'USGS Earthquake Hazards GeoJSON feeds. Keyless recent and significant quakes via ctx.data.http() against https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/<severity>_<window>.geojson (e.g. 4.5_day, all_hour) or the filterable https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson. Times are unix milliseconds; coordinates are [lon, lat, depth].'
})
