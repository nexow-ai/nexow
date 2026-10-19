// @vitest-environment node
//
// Bot → app widget. Every processor kind goes through the converter and the generated
// backend is EXECUTED against a stub ctx, so the delivery surface (bus topic, push
// summary + collapse tag, webhook body, sink columns) is asserted on what the backend
// does, not on what its source looks like.

import { describe, it, expect } from 'vitest'
import { fromBot, botSlug, LEGACY_BOT_DOC_PATH, README_PATH } from '~/widgets/apps/convert/fromBot'
import { parseManifest, validateManifest } from '~/widgets/apps/manifest'
import { PROCESSORS } from '~/widgets/apps/processors'
import { SINK_COLUMNS } from '~/bots/contract'
import { serializeBotDoc } from '~/bots/source'
import { hashWidgetFiles } from '~/widgets/db/codeHash'
import { BACKEND_ENTRY, ENTRY_PATH, MANIFEST_PATH, validateFiles } from '~/widgets/files'
import { validateBackendFiles } from '~/widgets/apps/manifest'
import { BOT_ID, KINDS, assertRenderParses, candles, docFor, loadBackend, stubCtx } from './harness'

const EXPECTED_PATHS = [ENTRY_PATH, MANIFEST_PATH, BACKEND_ENTRY, LEGACY_BOT_DOC_PATH, README_PATH].sort()

const pathsOf = (files: { path: string }[]) => files.map((f) => f.path).sort()
const fileOf = (files: { path: string; code: string }[], path: string) => files.find((f) => f.path === path)!.code

describe('fromBot — every processor kind', () => {
  for (const kind of KINDS) {
    it(`${kind}: five files, a valid manifest, a parseable backend`, () => {
      const doc = docFor(kind)
      const out = fromBot({ botId: BOT_ID, doc, enabled: true })
      expect(pathsOf(out.files)).toEqual(EXPECTED_PATHS)
      expect(validateFiles(out.files)).toBeNull()
      expect(validateBackendFiles(out.files)).toBeNull()
      expect(validateManifest(out.manifest).ok).toBe(true)

      // app.json round-trips through the parser to the same manifest object.
      const parsed = parseManifest(fileOf(out.files, MANIFEST_PATH))
      expect(parsed.ok).toBe(true)
      expect(parsed.manifest).toEqual(out.manifest)
      expect(out.manifest.slug).toBe(botSlug(BOT_ID))
      expect(out.manifest.jobs).toEqual({ tick: { schedule: '15m' } })
      expect(out.manifest.legacy).toMatchObject({ kind: 'bot', id: BOT_ID, processor: kind })
      expect(out.manifest.collections?.signals?.schema).toEqual({ topic: 'string', payload: 'json', at: 'number' })
      expect(out.legacyTopic).toBe(`bot:${BOT_ID}`)
      expect(out.title).toBe(doc.title)

      const backend = fileOf(out.files, BACKEND_ENTRY)
      expect(backend).toContain("from '@nexow/processors'")
      expect(backend).toContain("'bot:'")
      const mod = loadBackend(backend)
      expect(typeof mod.jobs?.tick).toBe('function')

      assertRenderParses(fileOf(out.files, ENTRY_PATH))
      expect(fileOf(out.files, LEGACY_BOT_DOC_PATH)).toBe(serializeBotDoc(doc))
      expect(fileOf(out.files, README_PATH)).toContain(PROCESSORS[kind].label)
    })
  }

  it('is deterministic: the same doc hashes to the same tree twice', () => {
    for (const kind of KINDS) {
      const a = fromBot({ botId: BOT_ID, doc: docFor(kind), enabled: false })
      const b = fromBot({ botId: BOT_ID, doc: docFor(kind), enabled: false })
      expect(hashWidgetFiles(a.files), kind).toBe(hashWidgetFiles(b.files))
      expect(a.files).toEqual(b.files)
    }
  })

  it('declares the connection the processor reads through', () => {
    // keyless candle venue and wallet venue ids are the connection ids the host resolves
    expect(fromBot({ botId: BOT_ID, doc: docFor('threshold'), enabled: true }).manifest.permissions?.connections).toEqual(['binance'])
    expect(fromBot({ botId: BOT_ID, doc: docFor('wallet-activity'), enabled: true }).manifest.permissions?.connections).toEqual(['metamask'])
    // account processors read through the stored connection, not the venue id
    expect(fromBot({ botId: BOT_ID, doc: docFor('new-trade'), enabled: true }).manifest.permissions?.connections).toEqual(['conn-oanda-1'])
  })
})

describe('fromBot — deliveries → permissions', () => {
  it('notify → permissions.notify, nothing else', () => {
    const { manifest } = fromBot({ botId: BOT_ID, doc: docFor('threshold', { delivery: ['notify'] }), enabled: true })
    expect(manifest.permissions).toEqual({ connections: ['binance'], notify: true })
  })

  it('bus → no extra grant (ctx.emit is always allowed)', () => {
    const { manifest } = fromBot({ botId: BOT_ID, doc: docFor('threshold', { delivery: ['bus'] }), enabled: true })
    expect(manifest.permissions).toEqual({ connections: ['binance'] })
    expect(manifest.legacy?.delivery).toEqual(['bus'])
  })

  it('webhook → the webhook host in permissions.egress', () => {
    const doc = docFor('threshold', { delivery: ['webhook'], webhookSink: { url: 'https://hooks.example.com/bot?x=1' } })
    const { manifest } = fromBot({ botId: BOT_ID, doc, enabled: true })
    expect(manifest.permissions?.egress).toEqual(['hooks.example.com'])
  })

  it('db → the sink connection joins permissions.connections (deduped against the source)', () => {
    const doc = docFor('new-trade', { delivery: ['db'], dbSink: { connectionId: 'conn-pg', table: 'public.bot_signals' } })
    const { manifest } = fromBot({ botId: BOT_ID, doc, enabled: true })
    expect(manifest.permissions?.connections).toEqual(['conn-oanda-1', 'conn-pg'])
    const same = docFor('new-trade', { delivery: ['db'], dbSink: { connectionId: 'conn-oanda-1', table: 'signals' } })
    expect(fromBot({ botId: BOT_ID, doc: same, enabled: true }).manifest.permissions?.connections).toEqual(['conn-oanda-1'])
  })
})

describe('fromBot — the backend, executed', () => {
  const allDoc = () => docFor('threshold', {
    delivery: ['notify', 'bus', 'webhook', 'db'],
    webhookSink: { url: 'https://hooks.example.com/bot' },
    dbSink: { connectionId: 'conn-pg', table: 'public.bot_signals' }
  })

  it('first run seeds state and fires nothing', async () => {
    const out = fromBot({ botId: BOT_ID, doc: allDoc(), enabled: true })
    const mod = loadBackend(fileOf(out.files, BACKEND_ENTRY))
    const stub = stubCtx({ legacyId: BOT_ID, name: out.title, state: null, history: candles(3000, 5000) })
    const res = await mod.jobs!.tick!(stub.ctx)
    expect(res).toEqual({ signals: 0 })
    expect(stub.calls.map((c) => c.method)).toEqual(['state.get', 'connections.history', 'state.set'])
    expect(stub.calls[1]!.args).toEqual(['binance', { symbol: 'ETHUSDT', interval: '15m', limit: 200 }])
    expect(stub.state).toMatchObject({ matched: true })
    expect(stub.logs).toContain('seeded')
  })

  it('an edge fires every delivery with the legacy shapes', async () => {
    const out = fromBot({ botId: BOT_ID, doc: allDoc(), enabled: true })
    const mod = loadBackend(fileOf(out.files, BACKEND_ENTRY))
    const stub = stubCtx({ legacyId: BOT_ID, name: out.title, state: { matched: false }, history: candles(3000, 5000) })
    const res = await mod.jobs!.tick!(stub.ctx)
    expect(res).toEqual({ signals: 1 })
    const by = (m: string) => stub.calls.filter((c) => c.method === m)

    // the app's own feed
    expect(by('db.insert')).toHaveLength(1)
    expect(by('db.insert')[0]!.args[0]).toBe('signals')
    expect(by('db.insert')[0]!.args[1]).toMatchObject({ topic: 'eth-level', payload: { symbol: 'ETHUSDT', observed: 5000 } })

    // bus: same topic the Bots panel's monitors subscribe to, topic folded into the payload
    expect(by('emit')[0]!.args[0]).toBe(`bot:${BOT_ID}`)
    expect(by('emit')[0]!.args[1]).toMatchObject({ topic: 'eth-level', observed: 5000 })

    // notify: the push summary line + the per-bot collapse tag of botRunner.notifyByPush
    const notice = by('notify')[0]!.args[0] as Record<string, unknown>
    expect(notice.title).toBe(out.title)
    expect(notice.tag).toBe(`bot:${BOT_ID}`)
    expect(notice.body).toMatch(/^eth-level — symbol: ETHUSDT, field: close, op: gt$/)

    // webhook: byte-compatible with deliverToWebhook's body
    const [url, init] = by('http')[0]!.args as [string, { method: string; headers: Record<string, string>; body: string }]
    expect(url).toBe('https://hooks.example.com/bot')
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({ 'content-type': 'application/json' })
    const body = JSON.parse(init.body)
    expect(Object.keys(body)).toEqual(['botId', 'bot', 'topic', 'firedAt', 'payload'])
    expect(body.botId).toBe(BOT_ID)
    expect(body.topic).toBe('eth-level')
    expect(new Date(body.firedAt).toISOString()).toBe(body.firedAt)

    // db sink: SINK_COLUMNS rows through the one write primitive
    const [connId, sink] = by('connections.sinkInsert')[0]!.args as [string, { table: string; columns: string[]; rows: Record<string, unknown>[] }]
    expect(connId).toBe('conn-pg')
    expect(sink.table).toBe('public.bot_signals')
    expect(sink.columns).toEqual([...SINK_COLUMNS])
    expect(Object.keys(sink.rows[0]!)).toEqual([...SINK_COLUMNS])
    expect(sink.rows[0]!.bot_id).toBe(BOT_ID)
    expect(typeof sink.rows[0]!.payload).toBe('string')
  })

  it('a bot with only bus delivery neither notifies nor posts', async () => {
    const out = fromBot({ botId: BOT_ID, doc: docFor('threshold', { delivery: ['bus'] }), enabled: true })
    const mod = loadBackend(fileOf(out.files, BACKEND_ENTRY))
    const stub = stubCtx({ legacyId: BOT_ID, name: out.title, state: { matched: false }, history: candles(3000, 5000) })
    await mod.jobs!.tick!(stub.ctx)
    const methods = stub.calls.map((c) => c.method)
    expect(methods).toContain('emit')
    expect(methods).not.toContain('notify')
    expect(methods).not.toContain('http')
    expect(methods).not.toContain('connections.sinkInsert')
  })

  it('a failing webhook is logged, never thrown', async () => {
    const out = fromBot({ botId: BOT_ID, doc: docFor('threshold', { delivery: ['webhook'], webhookSink: { url: 'https://hooks.example.com/bot' } }), enabled: true })
    const mod = loadBackend(fileOf(out.files, BACKEND_ENTRY))
    const stub = stubCtx({ legacyId: BOT_ID, name: out.title, state: { matched: false }, history: candles(3000, 5000), httpOk: false })
    await expect(mod.jobs!.tick!(stub.ctx)).resolves.toEqual({ signals: 1 })
    expect(stub.logs.some((l) => l.includes('webhook: endpoint answered 500'))).toBe(true)
  })

  it('account and wallet processors fetch through their own ctx.connections method', async () => {
    const acct = fromBot({ botId: BOT_ID, doc: docFor('new-trade'), enabled: true })
    const a = stubCtx({ legacyId: BOT_ID, name: 'a', account: [] })
    await loadBackend(fileOf(acct.files, BACKEND_ENTRY)).jobs!.tick!(a.ctx)
    expect(a.calls.find((c) => c.method === 'connections.account')!.args).toEqual(['conn-oanda-1', {}])

    const wallet = fromBot({ botId: BOT_ID, doc: docFor('wallet-activity'), enabled: true })
    const w = stubCtx({ legacyId: BOT_ID, name: 'w', wallet: { address: '0x', nav: 1, balance: 1, positionCount: 0, txs: [] } })
    await loadBackend(fileOf(wallet.files, BACKEND_ENTRY)).jobs!.tick!(w.ctx)
    expect(w.calls.find((c) => c.method === 'connections.wallet')!.args).toEqual(['metamask', { address: '0x' + 'ab'.repeat(20), chain: 'base' }])
  })
})
