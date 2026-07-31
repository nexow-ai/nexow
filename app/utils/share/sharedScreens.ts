// Pure helpers for dashboard sharing: URL slugs and the per-widget data-mode
// classification the visitor page renders as "Live" / "Snapshot" badges.
//
// Mode rules mirror what actually happens in the visitor's sandbox
// (useWidgetBridge.resolve throws "Connect <venue>" when a provider requires a
// key and no connection exists):
//   snapshot  the code names at least one venue that requires a key the visitor
//             cannot have — the widget would throw, so the owner ships a frozen
//             thumbnail instead;
//   live      every referenced venue is keyless (binance, open-meteo, …) or the
//             widget fetches through the open ctx.data.http() proxy — it runs
//             and refreshes for anyone;
//   static    no data calls detected — pure code, runs live but never fetches.
//
// `requiresKey` is injected so this stays free of the provider registry (and
// trivially testable) — unknown venues default to "keyed" (safe: snapshot).

import { scanWidgetCode } from '~/connections/scanWidgetCode'

export interface WidgetShareModeResult {
  mode: 'live' | 'snapshot' | 'static'
  /** Venue ids that forced snapshot mode (empty for live/static). */
  keyedVenues: string[]
  /** Every venue id the code references. */
  venues: string[]
}

/** ctx.data.http() — the credential-free open-API proxy any visitor can use. */
const OPEN_HTTP_RE = /\bdata\s*\.\s*http\s*\(|\bctx\s*\.\s*data\s*\.\s*http\b/

export function detectWidgetShareMode(
  code: string,
  requiresKey: (venueId: string) => boolean | undefined
): WidgetShareModeResult {
  const { venueIds } = scanWidgetCode(code)
  const keyedVenues = venueIds.filter((id) => requiresKey(id) !== false)
  if (keyedVenues.length) return { mode: 'snapshot', keyedVenues, venues: venueIds }
  if (venueIds.length || OPEN_HTTP_RE.test(code)) {
    return { mode: 'live', keyedVenues: [], venues: venueIds }
  }
  return { mode: 'static', keyedVenues: [], venues: [] }
}

/** URL slug for a screen name: lowercase ascii + hyphens, matching the DB
 *  format constraint. `taken` deduplicates against the profile's existing
 *  slugs ("screen-1", "screen-1-2", …). */
export function screenSlug(name: string, taken: ReadonlySet<string> = new Set()): string {
  const base = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '')
    || 'screen'
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`
    if (!taken.has(candidate)) return candidate
  }
}
