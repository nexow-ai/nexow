// Input validation for the HiPS sky-survey proxy behind ctx.map.skyUrl()
// (see server/api/maps/sky/[...path].get.ts).
//
// WHY THIS IS SHAPED LIKE A PATH PROXY, not a query-param route like the tile proxy.
// HiPS (Hierarchical Progressive Survey) does not use an {z}/{x}/{y} grid at all — the
// sky is tiled with HEALPix, so a tile is addressed by an ORDER plus a single pixel
// INDEX, laid out on disk as `Norder<n>/Dir<d>/Npix<p>.jpg` (where Dir buckets Npix by
// 10000). Reprojecting that into a rectangular grid server-side would mean resampling
// imagery, which is not something an edge route should do.
//
// So instead of translating, this passes the HiPS layout through verbatim under our own
// origin. That is what lets a real sky client — Aladin Lite, which speaks HiPS natively
// and does the HEALPix maths itself — be pointed at `/api/maps/sky/<survey>` as its
// survey base URL and simply work, while every byte still comes from an origin the
// sandbox CSP allows.
//
// Same posture as mapTileAccess: the upstream host is FIXED and the survey is chosen
// from an allow-list, so this is not an SSRF boundary. The path regexes exist to keep
// it that way — a caller may not walk out of the survey's own directory.

import { MapTileError } from './mapTileAccess'

/** Sky surveys a widget may request, mapped to their path under the CDS HiPS host.
 *  Short stable ids on our side so the upstream layout can change without breaking
 *  widget code. Every one verified live. */
export const SKY_SURVEYS: Record<string, { path: string, name: string, attribution: string }> = {
  dss: {
    path: 'DSS/DSSColor',
    name: 'DSS colour (optical)',
    attribution: 'DSS colour — CDS/aladin.u-strasbg.fr'
  },
  dss2: {
    path: 'DSS/DSS2Merged',
    name: 'DSS2 merged (optical)',
    attribution: 'DSS2 — CDS/aladin.u-strasbg.fr'
  },
  '2mass': {
    path: '2MASS/Color',
    name: '2MASS (near-infrared)',
    attribution: '2MASS — IPAC/Caltech & CDS'
  },
  wise: {
    path: 'AllWISE/RGB-W4-W2-W1',
    name: 'AllWISE (mid-infrared)',
    attribution: 'AllWISE — NASA/JPL-Caltech & CDS'
  },
  milkyway: {
    path: 'MellingerRGB',
    name: 'Mellinger Milky Way (wide-field optical)',
    attribution: 'Mellinger optical survey — CDS'
  }
}

const HIPS_HOST = 'https://alasky.u-strasbg.fr'

/**
 * The files a HiPS client legitimately asks for, and nothing else:
 *  - `properties`            — survey metadata; Aladin reads it before anything.
 *  - `Moc.fits`              — sky-coverage map (note the capital M; lowercase 404s).
 *  - `Norder<n>/Allsky.jpg`  — the low-order all-sky mosaic.
 *  - `Norder<n>/Dir<d>/Npix<p>.jpg` — an individual HEALPix tile.
 * Anchored, digits-only, no dots or slashes beyond these shapes, so no traversal.
 */
const ALLOWED_HIPS_PATH = /^(?:properties|Moc\.fits|Norder\d{1,2}\/Allsky\.jpg|Norder\d{1,2}\/Dir\d{1,9}\/Npix\d{1,9}\.jpg)$/

export interface SkyRequest {
  survey: string
  /** Path within the survey, already validated. */
  rest: string
}

/** Split and validate a `/api/maps/sky/<survey>/<rest…>` path, or throw a legible
 *  reason. `segments` is the catch-all route's own path array. */
export function parseSkyPath(segments: string[]): SkyRequest {
  const survey = segments[0] ?? ''
  if (!survey) throw new MapTileError('A sky survey id is required')
  if (!Object.hasOwn(SKY_SURVEYS, survey)) {
    throw new MapTileError(`Unknown sky survey '${survey}' — use one of: ${Object.keys(SKY_SURVEYS).join(', ')}`)
  }
  const rest = segments.slice(1).join('/')
  if (!ALLOWED_HIPS_PATH.test(rest)) {
    throw new MapTileError(`'${rest}' is not a valid HiPS resource for this survey`)
  }
  return { survey, rest }
}

/** The upstream URL for a validated request. Fixed host + allow-listed survey path,
 *  so nothing a caller supplies can redirect this elsewhere. */
export function buildSkyUpstreamUrl(req: SkyRequest): string {
  return `${HIPS_HOST}/${SKY_SURVEYS[req.survey]!.path}/${req.rest}`
}

/** Attribution a widget must display for a survey — a licensing requirement. */
export function skyAttribution(survey: string): string {
  return SKY_SURVEYS[survey]?.attribution ?? 'CDS/aladin.u-strasbg.fr'
}
