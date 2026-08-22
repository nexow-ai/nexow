// Wikipedia / Wikimedia REST — keyless knowledge API. Service connector for widgets
// (ctx.data.http), AND a bot data source via the pageviews metric.
//
// Daily pageviews are a genuine, public, keyless time series, and they are a decent proxy
// for PUBLIC ATTENTION — which makes them the one thing in this set a bot can watch that is
// neither a price nor a physical measurement. "Tell me when interest in X spikes" is the
// `change` processor pointed at an article. See lib/openSeries.

import type { Candle, DataParams } from '~/connections/contract'
import { openDataProvider } from './lib/openData'
import { boundedLimit, flatCandles, getJson, tail } from './lib/openSeries'

const MAX_CANDLES = 365
/** The metrics API lags roughly a day; asking up to yesterday avoids a trailing empty day. */
const LAG_DAYS = 1

export interface PageviewsTarget {
  /** Wiki project language code, e.g. `en`, `es`. */
  lang: string
  /** Article title in the API's underscore form. */
  article: string
}

/**
 * Parse `Article`, `en:Article` or `es:Artículo`.
 *
 * Spaces become underscores, which is the API's form — a title typed naturally ("Taylor
 * Swift") would 404 otherwise, and that is the shape a user or the AI will write.
 */
export function parsePageviewsSymbol(symbol: string): PageviewsTarget | null {
  const raw = String(symbol || '').trim()
  if (!raw) return null
  // `.*` and not `.+` on purpose: with `.+`, a bare prefix like "en:" failed to match here
  // and fell through to being treated as the whole ARTICLE TITLE, so the adapter went and
  // asked Wikipedia for a page literally called "en:" and reported a 404. Matching the
  // empty tail lets the emptiness check below reject it and say what is actually wrong.
  const m = raw.match(/^([a-z]{2,3})[:/](.*)$/i)
  const lang = m ? m[1]!.toLowerCase() : 'en'
  const article = (m ? m[2]! : raw).trim().replace(/\s+/g, '_')
  if (!article) return null
  return { lang, article }
}

interface PageviewsResponse {
  items?: { timestamp?: string; views?: number }[]
}

const compact = (daysAgo: number) =>
  new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10).replace(/-/g, '')

async function pageviewsHistory(params: DataParams): Promise<Candle[]> {
  const target = parsePageviewsSymbol(params.symbol)
  if (!target) throw new Error(`Wikipedia needs an article title like "Bitcoin" or "es:Madrid" (got "${params.symbol}")`)
  const limit = boundedLimit(params.limit, 60, MAX_CANDLES)
  const url = 'https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article'
    + `/${encodeURIComponent(target.lang)}.wikipedia/all-access/user`
    + `/${encodeURIComponent(target.article)}/daily/${compact(limit + LAG_DAYS)}/${compact(LAG_DAYS)}`
  const json = await getJson<PageviewsResponse>(url)
  const points = (json.items ?? [])
    // Timestamps come as YYYYMMDDHH — parsed explicitly rather than by Date(), which reads
    // a bare 10-digit string as something else entirely.
    .map((it) => {
      const t = String(it.timestamp ?? '')
      const iso = `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}T00:00:00Z`
      return { time: Date.parse(iso), value: Number(it.views) }
    })
    .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.value))
  if (!points.length) {
    throw new Error(`Wikipedia has no pageview data for "${target.article}" on ${target.lang}.wikipedia — check the exact article title.`)
  }
  // One number per day. `volume` mirrors close so the volume-spike processor can be pointed
  // at attention directly ("this article got 5× its usual traffic").
  return tail(flatCandles(points, (p) => p.value), limit)
}

export const wikipedia = openDataProvider({
  id: 'wikipedia',
  name: 'Wikipedia',
  description:
    'Wikimedia REST API for Wikipedia. Daily PAGEVIEWS are chartable and bot-watchable via '
    + 'ctx.data.history({ provider: "wikipedia", symbol: "Bitcoin", interval: "1d" }) — symbol is an article title, '
    + 'optionally language-prefixed ("es:Madrid"); close and volume are that day\'s view count, so it reads as a public '
    + 'attention index. Data lags ~1 day and the series is DAILY whatever interval is asked for. '
    + 'Also keyless via ctx.data.http() against https://en.wikipedia.org/api/rest_v1/page/summary/<Title> '
    + '(underscores for spaces; 404 = not found), full-text search at https://en.wikipedia.org/w/rest.php/v1/search/page?q=…, '
    + 'and "on this day" at /api/rest_v1/feed/onthisday/all/<MM>/<DD>. Any language subdomain works; wrap thumbnails with ctx.image().',
  history: pageviewsHistory,
  spec: {
    symbolFormat: 'Wikipedia article title, optionally language-prefixed ("es:Madrid"). Close and volume are that day\'s pageviews.',
    symbolExamples: ['Bitcoin', 'Artificial_intelligence', 'es:Madrid'],
    // Pageviews are published once per day; anything finer would be invented.
    intervals: ['1d']
  }
})
