// @vitest-environment node
//
// LIVE check of every KEYLESS API connector (app/assets/connections/api_connectors.json):
// each documented action is called through Nexow's own open-HTTP proxy core
// (server/utils/openHttp — the same https/SSRF/size rules and user agent a widget's
// ctx.data.http() gets in production), with its params filled from the entry's
// defaults/examples, and must answer 2xx with a body of the documented format.
//
// Data-driven on purpose: test/utils/keylessCoverage.test.ts counts every keyless
// entry of api_connectors.json as covered BY THIS FILE, so a connector added to the
// JSON is checked here without anyone having to remember to.
//
// Gated: only runs with NEXOW_LIVE=1 (hermetic CI collects + skips).

import { describe, it, expect } from 'vitest'
import catalog from '~/assets/connections/api_connectors.json'
import { openHttpFetch } from '~~/server/utils/openHttp'
import { LIVE, NET, skipIfConnectFailure, skipIfTransientServerError } from './liveHelpers'

interface Param { name: string; example: string; default?: string; type?: string }
interface Action { id: string; method: string; url: string; params: Param[]; format?: string; headers?: Record<string, string>; body?: unknown }
interface Entry { id: string; name: string; actions: Action[]; auth?: unknown }

const KEYLESS = (catalog as unknown as { connectors: Entry[] }).connectors.filter((c) => !c.auth)

const value = (a: Action, name: string) => {
  const p = a.params.find((x) => x.name === name)
  return p ? (p.default !== undefined && p.default !== '' ? p.default : p.example) : ''
}
const fillUrl = (a: Action) => a.url.replace(/\{([a-z_]+)\}/gi, (_, k: string) => encodeURIComponent(value(a, k)))
const fillBody = (a: Action) =>
  JSON.parse(JSON.stringify(a.body ?? {}), (_k, v: unknown) =>
    typeof v === 'string' ? v.replace(/\{([a-z_]+)\}/gi, (_m, k: string) => value(a, k)) : v
  )

describe.runIf(LIVE)('live: keyless API connectors (api_connectors.json, through the open-HTTP proxy)', () => {
  for (const c of KEYLESS) {
    for (const a of c.actions) {
      it(`${c.id}.${a.id} answers 2xx`, NET, async (ctx) => {
        let res
        try {
          res = await openHttpFetch({
            url: fillUrl(a),
            as: a.format === 'rss' || a.format === 'text' ? 'text' : 'json',
            headers: a.headers,
            method: a.method === 'POST' ? 'POST' : 'GET',
            body: a.method === 'POST' ? fillBody(a) : undefined,
            cacheSeconds: 0,
            timeoutMs: 30_000
          })
        } catch (err) {
          skipIfConnectFailure(ctx, c.id, err)
          throw err
        }
        skipIfTransientServerError(ctx, c.id, res.status)
        expect(res.status, `${c.id}.${a.id} → HTTP ${res.status}: ${res.text.slice(0, 200)}`).toBeGreaterThanOrEqual(200)
        expect(res.status).toBeLessThan(300)
        if (a.format === 'rss') expect(res.text).toMatch(/<(rss|feed|rdf:RDF)\b/)
        else if (a.format === 'text') expect(res.text.length).toBeGreaterThan(0)
        else expect(res.data, `${c.id}.${a.id} did not answer JSON`).not.toBeNull()
      })
    }
  }
})
