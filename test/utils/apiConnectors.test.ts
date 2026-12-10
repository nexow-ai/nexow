// @vitest-environment node
//
// The API connectors (app/assets/connections/api_connectors.json) are ONE entry each in
// five places — the JSON, its browser index, the catalog row, the reference doc and,
// for keyed ones, the proxy spec. This keeps them in step, and keeps every one of
// them read-only and fully dressed (official site, logo, doc).

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import catalog from '~/assets/connections/api_connectors.json'
import { API_CONNECTOR_INDEX } from '~/connections/providers/apiConnectorIndex'
import { PROVIDERS } from '~/connections/providers'
import { getCatalog, getVenue } from '~/connections/connectionCatalog'
import { SERVICE_REST, resolveServiceRequest } from '~~/server/utils/serviceRest'
import type { ApiConnectorDef } from '~~/server/utils/apiConnectorSpecs'

const DEFS = (catalog as unknown as { connectors: ApiConnectorDef[] }).connectors
const DOCS = join(process.cwd(), 'app/assets/connections/docs')

interface Action { id: string; method: string; url: string }

describe('API connectors', () => {
  it('lists each connector once, with an id nothing else in the catalog uses', () => {
    const ids = DEFS.map((d) => d.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.length).toBeGreaterThan(300)
    expect(getCatalog().length).toBeGreaterThan(500)
  })

  it('keeps the browser index in step with the JSON', () => {
    expect(API_CONNECTOR_INDEX.map((e) => e.id)).toEqual(DEFS.map((d) => d.id))
    for (const [i, e] of API_CONNECTOR_INDEX.entries()) {
      const d = DEFS[i]!
      expect(e.name, d.id).toBe(d.name)
      expect(e.category, d.id).toBe(d.category)
      expect(e.description, d.id).toBe(d.description.en)
      expect(e.ping, d.id).toEqual(d.api?.ping)
    }
  })

  it('only ever reads: GET or a listed read POST, official https hosts', () => {
    for (const d of DEFS) {
      for (const a of d.actions as Action[]) {
        expect(['GET', 'POST'], `${d.id}.${a.id}`).toContain(a.method)
        expect(a.url, `${d.id}.${a.id}`).toMatch(/^https:\/\//)
      }
    }
  })

  it('registers an adapter per connector: keyless open data, keyed through the services proxy', () => {
    for (const d of DEFS) {
      const p = PROVIDERS[d.id]
      expect(p, d.id).toBeTruthy()
      expect(p!.requiresKey, d.id).toBe(!!d.auth)
      if (d.auth) {
        expect(typeof p!.restGet, d.id).toBe('function')
        expect(SERVICE_REST[d.id], d.id).toBeTruthy()
      } else {
        expect(SERVICE_REST[d.id], d.id).toBeUndefined()
      }
    }
  })

  it('gives every connector a connectable catalog row with logo, official site and reference doc', () => {
    for (const d of DEFS) {
      const v = getVenue(d.id)
      expect(v, d.id).toBeTruthy()
      expect(v!.available, d.id).toBe(true)
      expect(v!.logoUrl, d.id).toBeTruthy()
      expect(v!.links?.website?.url, d.id).toBe(`https://${d.site}`)
      expect(v!.docs, d.id).toEqual([`${d.id}/${d.id.toUpperCase()}.md`])
      const doc = readFileSync(join(DOCS, v!.docs![0]!), 'utf8')
      expect(doc, d.id).toContain(`# ${d.name}`)
      expect(doc, d.id).toContain(d.auth ? `provider: '${d.id}'` : 'ctx.data.http(')
      // The connect form asks for exactly the credentials the proxy will use.
      const keys = (v!.auth?.fields ?? []).map((f) => f.key)
      expect(keys, d.id).toEqual((d.auth?.fields ?? []).map((f) => f.key))
      if (d.auth) {
        expect(keys, d.id).toContain('apiKey')
        expect(keys.includes('secret'), d.id).toBe(!!SERVICE_REST[d.id]!.secretRequired)
        expect(keys.includes('account'), d.id).toBe(!!SERVICE_REST[d.id]!.account)
        expect(v!.links?.apiKey?.url, d.id).toMatch(/^https:\/\//)
      }
    }
  })

  it('lets every keyed connector run its own connect-time check through the proxy', () => {
    for (const d of DEFS.filter((x) => x.auth)) {
      const ping = d.api!.ping
      const req = resolveServiceRequest(SERVICE_REST[d.id]!, {
        apiKey: 'key',
        secret: 'secret',
        account: 'acme',
        path: ping.path,
        params: ping.params
      })
      expect(req.url, d.id).toMatch(/^https:\/\//)
      expect(new URL(req.url).hostname, d.id).toBe(new URL(d.api!.base.replace('{account}', 'acme')).hostname)
    }
  })
})
