// Where a request came from: the client IP, and a coarse location for it.
//
// Both are read from what the EDGE already knows, because the edge is the only
// party that can know them honestly. The browser cannot be asked (it would be
// self-reported, which is exactly what a "someone signed in from Lagos" panel must
// not be), and a geo-IP call per request would be a per-request round trip plus a
// third party learning every user's address.
//
// Resolution order, best evidence first:
//
//   1. Cloudflare's `request.cf` — city, region, country, lat/long, timezone and
//      the network operator, attached by the edge itself. This is the production
//      path (the app deploys on Workers) and costs nothing.
//   2. Geo headers — cf-ipcountry / cf-ipcity…, and the x-vercel-ip-* family, so a
//      non-Workers deployment behind a CDN still resolves.
//   3. An operator-configured lookup (NEXOW_GEOIP_URL), off by default. Opt-in on
//      purpose: it sends a user's IP to a third party, which is the operator's call
//      to make, not ours.
//
// Nothing here throws or blocks: a location that can't be resolved is simply
// absent, and the device row still records the IP and the timestamp. In local dev
// there is no edge, so "Unknown" is the honest and expected answer.

import type { H3Event } from 'h3'
import { normalizeIp } from './ipBlocks'
import { readBoolEnv, readEventEnv } from './runtimeEnv'

export interface GeoLocation {
  city: string | null
  region: string | null
  country: string | null
  countryCode: string | null
  latitude: number | null
  longitude: number | null
  timezone: string | null
  /** The network the address belongs to ("Comcast Cable", "Vodafone ES"). */
  org: string | null
}

export const EMPTY_GEO: GeoLocation = {
  city: null,
  region: null,
  country: null,
  countryCode: null,
  latitude: null,
  longitude: null,
  timezone: null,
  org: null
}

/** Cloudflare uses this for addresses it declines to place (Tor, some proxies). */
const CF_UNKNOWN_COUNTRY = new Set(['XX', 'T1'])

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'string') return null
  const n = Number(value.trim())
  return Number.isFinite(n) ? n : null
}

/**
 * The caller's IP, canonicalized.
 *
 * `cf-connecting-ip` is trusted unconditionally: on Workers it is written by the
 * edge and cannot be forged by the client (Cloudflare overwrites whatever arrives).
 * X-Forwarded-For stays behind NEXOW_TRUST_PROXY, the same flag the rate limiter
 * uses — a spoofable XFF here would let a blocked client mint a fresh identity per
 * request and walk straight through the deny list.
 */
export function clientIp(event: H3Event): string | null {
  const cf = getRequestHeader(event, 'cf-connecting-ip')
  if (cf) return normalizeIp(cf)
  const trustProxy = readBoolEnv(event, 'NEXOW_TRUST_PROXY')
  if (trustProxy) {
    // XFF is a chain: client, then each proxy that forwarded. The leftmost entry is
    // the originating client.
    const xff = getRequestHeader(event, 'x-forwarded-for')
    const first = xff?.split(',')[0]
    if (first) return normalizeIp(first)
    const real = getRequestHeader(event, 'x-real-ip')
    if (real) return normalizeIp(real)
  }
  return normalizeIp(getRequestIP(event, { xForwardedFor: trustProxy }))
}

/** Cloudflare's per-request geo object, when running on Workers. */
function cfProperties(event: H3Event): Record<string, unknown> | null {
  const ctx = event.context as {
    cf?: Record<string, unknown>
    cloudflare?: { request?: { cf?: Record<string, unknown> } }
  }
  return ctx.cloudflare?.request?.cf ?? ctx.cf ?? null
}

/** Read whatever the edge attached to this request. Never throws. */
export function edgeGeo(event: H3Event): GeoLocation {
  const cf = cfProperties(event)
  if (cf) {
    const countryCode = text(cf.country)
    return {
      city: text(cf.city),
      region: text(cf.region) ?? text(cf.regionCode),
      country: null, // request.cf carries the code, not the display name
      countryCode: countryCode && !CF_UNKNOWN_COUNTRY.has(countryCode) ? countryCode : null,
      latitude: num(cf.latitude),
      longitude: num(cf.longitude),
      timezone: text(cf.timezone),
      org: text(cf.asOrganization)
    }
  }

  // Header fallbacks. Cloudflare always sends cf-ipcountry; the city/lat/long
  // headers exist only when the zone has "Add visitor location headers" on. Vercel
  // percent-encodes its city values ("San%20Francisco").
  const header = (name: string) => text(getRequestHeader(event, name))
  const decode = (value: string | null) => {
    if (!value) return null
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }
  const countryCode = header('cf-ipcountry') ?? header('x-vercel-ip-country')
  return {
    city: decode(header('cf-ipcity') ?? header('x-vercel-ip-city')),
    region: decode(header('cf-region') ?? header('x-vercel-ip-country-region')),
    country: null,
    countryCode: countryCode && !CF_UNKNOWN_COUNTRY.has(countryCode) ? countryCode : null,
    latitude: num(header('cf-iplatitude') ?? header('x-vercel-ip-latitude')),
    longitude: num(header('cf-iplongitude') ?? header('x-vercel-ip-longitude')),
    timezone: header('cf-timezone') ?? header('x-vercel-ip-timezone'),
    org: null
  }
}

/** Whether a resolved location says anything at all. */
export function hasLocation(geo: GeoLocation): boolean {
  return !!(geo.city || geo.countryCode || geo.country || geo.latitude !== null)
}

/**
 * Just the country the edge attached to this request, or null.
 *
 * Deliberately the EDGE only, never the optional geo-IP lookup: this is what the
 * location guard consults on every authenticated request, so it has to be free —
 * no round trip, no third party learning an address on every page load. An address
 * the edge won't place returns null, and the guard treats that as "allow" (see
 * countryAllowed).
 */
export function edgeCountryCode(event: H3Event): string | null {
  return edgeGeo(event).countryCode
}

/** Shape returned by the common geo-IP services (ipapi.co, ip-api.com, ipinfo.io). */
interface GeoLookupResponse {
  city?: unknown
  region?: unknown
  region_name?: unknown
  regionName?: unknown
  country?: unknown
  country_name?: unknown
  countryCode?: unknown
  country_code?: unknown
  latitude?: unknown
  longitude?: unknown
  lat?: unknown
  lon?: unknown
  loc?: unknown // ipinfo.io: "37.77,-122.41"
  timezone?: unknown
  org?: unknown
  isp?: unknown
  as?: unknown
}

const LOOKUP_TIMEOUT_MS = 2_500

/**
 * Optional operator-configured geo-IP lookup. `NEXOW_GEOIP_URL` is a template with
 * `{ip}` in it, e.g. `https://ipapi.co/{ip}/json/`.
 *
 * Best-effort by design: any failure (no config, timeout, non-JSON, rate limit)
 * returns null and the caller keeps whatever the edge gave it. The IP is
 * percent-encoded into the URL — it has already been through normalizeIp, so it is
 * digits, dots and colons, but a template is still a URL being built from a value
 * that arrived over the wire.
 */
export async function lookupGeo(event: H3Event, ip: string): Promise<GeoLocation | null> {
  const template = readEventEnv(event, 'NEXOW_GEOIP_URL')
  if (!template || !template.includes('{ip}')) return null

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS)
  try {
    const res = await fetch(template.replace('{ip}', encodeURIComponent(ip)), {
      signal: controller.signal,
      headers: { accept: 'application/json' }
    })
    if (!res.ok) return null
    const body = (await res.json()) as GeoLookupResponse
    let latitude = num(body.latitude) ?? num(body.lat)
    let longitude = num(body.longitude) ?? num(body.lon)
    if (latitude === null && typeof body.loc === 'string') {
      const [la, lo] = body.loc.split(',')
      latitude = num(la)
      longitude = num(lo)
    }
    return {
      city: text(body.city),
      region: text(body.region) ?? text(body.region_name) ?? text(body.regionName),
      country: text(body.country_name) ?? (text(body.country)?.length === 2 ? null : text(body.country)),
      countryCode: text(body.country_code) ?? text(body.countryCode) ?? (text(body.country)?.length === 2 ? text(body.country) : null),
      latitude,
      longitude,
      timezone: text(body.timezone),
      org: text(body.org) ?? text(body.isp) ?? text(body.as)
    }
  } catch {
    // Timed out, offline, blocked, or the service changed shape — the edge's own
    // answer (or none) is still a correct answer.
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Best available location for `ip`: the edge's answer, topped up by the optional
 * lookup only where the edge left blanks (the edge is closer to the truth and free).
 * The lookup is skipped entirely when the edge already placed the request.
 */
export async function resolveGeo(event: H3Event, ip: string | null): Promise<GeoLocation> {
  const edge = edgeGeo(event)
  if (!ip || hasLocation(edge)) return edge
  const looked = await lookupGeo(event, ip)
  if (!looked) return edge
  return {
    city: edge.city ?? looked.city,
    region: edge.region ?? looked.region,
    country: edge.country ?? looked.country,
    countryCode: edge.countryCode ?? looked.countryCode,
    latitude: edge.latitude ?? looked.latitude,
    longitude: edge.longitude ?? looked.longitude,
    timezone: edge.timezone ?? looked.timezone,
    org: edge.org ?? looked.org
  }
}
