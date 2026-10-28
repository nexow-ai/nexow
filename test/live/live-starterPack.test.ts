// @vitest-environment node
//
// LIVE check that the built-in examples still have data to show.
//
// The starter widgets are the first thing a new account sees, and every one of them
// reads a public keyless API. When one of those APIs moves, renames a field or simply
// dies, nothing in this repo changes — the widget just renders an error on somebody's
// first day, and we find out from them. This is the alarm for that.
//
// It is DERIVED, not hand-maintained: the endpoints come out of the committed widget
// code itself, so a widget that starts calling somewhere new is covered the moment it is
// built, and one that stops calling an API stops being checked for it. Nothing to keep
// in sync.
//
// NOT EXHAUSTIVE, and deliberately so. It reads the code through `extractHttpCallUrls`,
// the same extractor the codegen verifier uses, which sees a URL literal at a
// `ctx.data.http()` call site. A widget that assembles its URL into a variable several
// lines earlier is out of reach — the alternative (scan every https string in the file)
// pulls in CDN imports, image arguments and the outbound links a widget renders for the
// user, and reports a perfectly good 404 on a link as a broken data source. A partial
// alarm that never cries wolf is worth more here than a total one that does.
//
// Gated: only runs with NEXOW_LIVE=1 (hermetic CI collects + skips).

import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  LIVE,
  NET,
  liveGet,
  livePost,
  skipIfConnectFailure,
  skipIfEgressRefused,
  skipIfTransientServerError
} from './liveHelpers'
import { extractHttpCallUrls } from '~/codegen/probe'
import { parseTemplate } from '~/onboarding/starterPack'

const WIDGETS = resolve(process.cwd(), 'starter/widgets')

/** The active version's code for every committed example. */
function activeCode(): { slug: string; code: string }[] {
  if (!existsSync(WIDGETS)) return []
  const out: { slug: string; code: string }[] = []
  for (const entry of readdirSync(WIDGETS, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = resolve(WIDGETS, entry.name)
    const templatePath = resolve(dir, 'template.json')
    if (!existsSync(templatePath)) continue
    const template = parseTemplate(JSON.parse(readFileSync(templatePath, 'utf8')))
    if (!template) continue
    const active = template.versions.find((v) => v.id === template.activeVersionId)
      ?? template.versions[template.versions.length - 1]
    const path = active && resolve(dir, active.file)
    if (path && existsSync(path)) out.push({ slug: entry.name, code: readFileSync(path, 'utf8') })
  }
  return out
}

/**
 * The endpoints a widget actually READS, and how strictly each can be judged.
 *
 * `extractHttpCallUrls` is the app's own extractor (it drives the codegen verifier), so
 * this checks exactly the `ctx.data.http()` call sites — not CDN imports, not
 * `ctx.image()` arguments, and not the outbound links a widget renders for the user,
 * all of which are URLs and none of which is a data source.
 *
 * A widget builds most of its URLs from state (`${lat}`, `${symbol}`). Those can only be
 * probed as far as their static prefix, and a prefix legitimately 404s for the missing
 * half — so a templated endpoint is judged on whether the SERVICE is there at all, and
 * only a fully static URL is held to "this exact request still works".
 */
function endpointsIn(code: string): { url: string; exact: boolean }[] {
  const out: { url: string; exact: boolean }[] = []
  const seen = new Set<string>()
  for (const raw of extractHttpCallUrls(code)) {
    const exact = !raw.includes('${')
    const url = raw.split('${')[0]!.replace(/[?&]$/, '')
    try {
      const parsed = new URL(url)
      if (parsed.pathname === '/' && !parsed.search) continue
    } catch {
      continue
    }
    if (seen.has(url)) continue
    seen.add(url)
    out.push({ url, exact })
  }
  return out
}

/**
 * Endpoints that only answer a POST carrying a query, keyed by host.
 *
 * A GET is simply the wrong probe for these and says nothing about whether the service
 * is alive: Overpass answers 400 ("no query"), and WDQS holds the connection open until
 * the test times out. Both were reported as broken widgets when they were nothing of
 * the sort — the widgets POST, as their reference docs instruct. Each is checked with
 * the smallest query that still proves the service is answering.
 */
const POST_QUERY_PROBES: Record<string, { body: string; contentType: string }> = {
  'overpass-api.de': {
    body: '[out:json][timeout:10];node(1);out ids 1;',
    contentType: 'text/plain'
  },
  'query.wikidata.org': {
    body: 'SELECT ?label WHERE { wd:Q42 rdfs:label ?label FILTER(lang(?label) = "en") } LIMIT 1',
    contentType: 'application/sparql-query'
  },
  // Hyperliquid has no GET surface at all: /info IS the API, and it answers 405 to a
  // GET. `{"type":"meta"}` is its cheapest read (the perp universe).
  'api.hyperliquid.xyz': {
    body: '{"type":"meta"}',
    contentType: 'application/json'
  }
}

function postProbeFor(url: string): { body: string; contentType: string } | null {
  try {
    return POST_QUERY_PROBES[new URL(url).host] ?? null
  } catch {
    return null
  }
}

const targets = activeCode().flatMap(({ slug, code }) =>
  endpointsIn(code).map((e) => ({ slug, ...e }))
)

describe.runIf(LIVE)('live: the data behind the built-in examples', () => {
  it('the pack names at least one endpoint to check', () => {
    // A pack that reads nothing is either not captured yet or a mistake worth seeing;
    // either way, silently checking zero URLs is what this guards against.
    expect(activeCode().length, 'no examples committed yet').toBeGreaterThan(0)
    expect(targets.length).toBeGreaterThan(0)
  })

  // `it.for`, not `it.each`: only `for` hands the callback a test CONTEXT, and the
  // egress / connect-failure / transient-5xx branches below need ctx.skip. With
  // `each` the first argument is the case object (no .skip), so those helpers throw.
  it.for(targets)('$slug → $url', NET, async ({ url, exact, slug }, ctx) => {
    const probe = postProbeFor(url)
    let status: number
    try {
      ;({ status } = probe
        ? await livePost(url, probe.body, { headers: { 'content-type': probe.contentType } })
        : await liveGet(url))
    } catch (err) {
      skipIfConnectFailure(ctx, slug, err)
      throw err
    }
    // BitMEX (and friends) refuse US cloud IPs with 403 — same class as Bybit in
    // liveHelpers.isEgressRefused. That is a runner region block, not "needs a key".
    skipIfEgressRefused(ctx, slug, status)
    // Volunteer APIs (Overpass, …) answer 5xx on a bad day; skip rather than keep
    // the tracking issue open for weeks when the advertised URL is still right.
    skipIfTransientServerError(ctx, slug, status)
    // True for both: the host resolves, TLS works, and the service is not down.
    expect(status, `upstream returned ${status}`).toBeLessThan(500)
    // A keyless endpoint that starts demanding credentials breaks the pack's one
    // hard rule — that every example works with nothing connected.
    expect(status, 'endpoint now needs a key').not.toBe(401)
    expect(status, 'endpoint now needs a key').not.toBe(403)
    // Only a complete URL can be held to "this request still works": a truncated
    // template is SUPPOSED to 404 without the half that was interpolated in.
    if (exact) expect(status, 'endpoint is gone').toBe(200)
  })
})
