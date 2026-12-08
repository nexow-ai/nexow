// @vitest-environment node
//
// Hermetic guards for the news outlet connectors (app/connections/providers/news.ts):
// the feed table, the catalog and the codegen doc must agree, every feed must be a URL
// the open-HTTP proxy will actually fetch, and outlets without a working public feed
// must stay "coming soon" rather than advertise headlines they cannot serve.
// test/live/live-openData.test.ts checks the feeds themselves against the internet.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { NEWS_OUTLETS } from '~/connections/providers/news'
import { PROVIDERS } from '~/connections/providers'

const root = fileURLToPath(new URL('../..', import.meta.url))
const catalog = JSON.parse(readFileSync(`${root}/app/assets/connections/connections_venues.json`, 'utf8')) as {
  venues: { id: string; status: string; venue_type: string; kind?: string; docs: string[]; auth: { fields: unknown[] } }[]
}
const venue = (id: string) => catalog.venues.find((v) => v.id === id)
const doc = readFileSync(`${root}/app/assets/connections/docs/news_rss/NEWS_RSS.md`, 'utf8')

describe('news outlets', () => {
  it('registers each outlet as a keyless open-data provider that names its feeds', () => {
    for (const o of NEWS_OUTLETS) {
      const p = PROVIDERS[o.id]
      expect(p, o.id).toBeDefined()
      expect(p!.requiresKey, o.id).toBe(false)
      expect(p!.fields, o.id).toEqual([])
      for (const f of o.feeds) expect(p!.description, `${o.id} ${f.url}`).toContain(f.url)
    }
  })

  it('makes each outlet an available, keyless news venue documented by NEWS_RSS.md', () => {
    for (const o of NEWS_OUTLETS) {
      const v = venue(o.id)
      expect(v, o.id).toBeDefined()
      expect(v).toMatchObject({ status: 'available', venue_type: 'news_service', kind: 'service' })
      expect(v!.auth.fields, `${o.id} must not ask for a key`).toEqual([])
      expect(v!.docs).toContain('news_rss/NEWS_RSS.md')
    }
  })

  it('lists every feed in the doc (the table is generated from the same source)', () => {
    for (const o of NEWS_OUTLETS) {
      expect(doc, o.id).toContain(`\`${o.id}\``)
      for (const f of o.feeds) expect(doc, f.url).toContain(f.url)
    }
  })

  it('only lists https feeds on public hosts, once each', async () => {
    const { parseOpenHttpUrl } = await import('~~/server/utils/openHttp')
    const urls = NEWS_OUTLETS.flatMap((o) => o.feeds.map((f) => f.url))
    expect(new Set(urls).size).toBe(urls.length)
    for (const u of urls) {
      expect(u.startsWith('https://'), u).toBe(true)
      expect(() => parseOpenHttpUrl(u), u).not.toThrow()
    }
  })

  it('serves the outlets without a feed of their own through Google News pinned to their site', () => {
    const viaGoogle = ['reuters', 'ap_news', 'afp', 'cnn', 'nhk', 'emol', 'news24', 'mail_guardian', 'daily_nation', 'al_ahram']
    expect(NEWS_OUTLETS.filter((o) => o.viaGoogleNews).map((o) => o.id)).toEqual(viaGoogle)
    for (const o of NEWS_OUTLETS.filter((x) => x.viaGoogleNews)) {
      const url = new URL(o.feeds[0]!.url)
      expect(url.host, o.id).toBe('news.google.com')
      expect(url.searchParams.get('q'), o.id).toMatch(/^site:[a-z0-9./-]+ when:2d$/)
      expect(PROVIDERS[o.id]!.description, o.id).toContain('news.google.com redirect')
    }
    // An outlet with its own feed never goes through Google.
    for (const o of NEWS_OUTLETS.filter((x) => !x.viaGoogleNews)) {
      for (const f of o.feeds) expect(new URL(f.url).host, f.url).not.toBe('news.google.com')
    }
  })
})
