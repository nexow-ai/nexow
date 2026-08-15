// @vitest-environment node
//
// A bot's source document — the text the code editor edits and the history commits.
//
// Two guarantees carry the whole feature and are what this file exists to hold:
//
//  1. The serialization is CANONICAL. Same bot in, same text out, regardless of the key
//     order the value happens to have — because a version's identity is the hash of this
//     text and jsonb does not preserve key order (see the header of ~/bots/source). If
//     this breaks, two devices holding the same bot compute two different hashes and the
//     version rail calls one of them tampered.
//  2. Parsing REFUSES anything the executor would refuse. The editor is a way to write a
//     bot that runs unattended in the cloud; a document that only fails at 3am is not an
//     acceptable outcome for a typo.

import { describe, it, expect } from 'vitest'
import { validateSpec } from '~/bots/contract'
import { emptyBuilder, withProcessor, type BotBuilder } from '~/bots/builder'
import {
  BOT_ENTRY_PATH,
  builderToDoc,
  docDeliveryError,
  docToBuilder,
  docToRowPatch,
  parseBotDoc,
  rowToDoc,
  sameBotDoc,
  serializeBotDoc,
  type BotDoc
} from '~/bots/source'

const doc = (over: Partial<BotDoc> = {}): BotDoc => ({ ...builderToDoc(emptyBuilder()), ...over })

describe('serializeBotDoc', () => {
  it('is canonical: key order in the value never reaches the text', () => {
    const a: BotDoc = doc()
    // The same bot, built with its object keys in a different order — which is exactly what
    // a round-trip through Postgres jsonb produces.
    const b: BotDoc = {
      delivery: a.delivery,
      webhookSink: a.webhookSink,
      spec: { params: a.spec.params, signal: a.spec.signal, source: a.spec.source, processor: a.spec.processor },
      dbSink: a.dbSink,
      schedule: a.schedule,
      title: a.title
    }
    expect(serializeBotDoc(b)).toBe(serializeBotDoc(a))
  })

  it('sorts nested keys too, not just the top level', () => {
    const a = doc({ spec: { ...doc().spec, source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' } } })
    const b = doc({ spec: { ...doc().spec, source: { interval: '1h', symbol: 'BTCUSDT', provider: 'binance' } } })
    expect(serializeBotDoc(a)).toBe(serializeBotDoc(b))
  })

  it('omits unwired sinks rather than writing them as null', () => {
    const text = serializeBotDoc(doc({ dbSink: null, webhookSink: null }))
    expect(text).not.toContain('dbSink')
    expect(text).not.toContain('webhookSink')
  })

  it('keeps a wired sink', () => {
    const text = serializeBotDoc(doc({
      delivery: ['notify', 'webhook'],
      webhookSink: { url: 'https://example.com/hook' }
    }))
    expect(text).toContain('webhookSink')
    expect(text).toContain('https://example.com/hook')
  })

  it('ends with a newline (it is a file)', () => {
    expect(serializeBotDoc(doc()).endsWith('\n')).toBe(true)
  })
})

describe('parseBotDoc', () => {
  it('round-trips a serialized document unchanged', () => {
    const original = doc({ title: 'BTC watch', schedule: '1h' })
    const parsed = parseBotDoc(serializeBotDoc(original))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(sameBotDoc(parsed.doc, original)).toBe(true)
  })

  it('is stable under repeated round-trips', () => {
    const once = serializeBotDoc(doc())
    const parsed = parseBotDoc(once)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(serializeBotDoc(parsed.doc)).toBe(once)
  })

  it('reports malformed JSON instead of throwing', () => {
    const r = parseBotDoc('{ not json')
    expect(r.ok).toBe(false)
  })

  it('rejects a non-object document', () => {
    expect(parseBotDoc('[]').ok).toBe(false)
    expect(parseBotDoc('"a bot"').ok).toBe(false)
  })

  it('refuses exactly what the executor refuses', () => {
    const bad = JSON.parse(serializeBotDoc(doc()))
    bad.spec.processor = 'not-a-processor'
    const text = JSON.stringify(bad)
    // The same verdict from both sides: what the editor rejects is what the runtime would.
    expect(validateSpec(bad.spec).ok).toBe(false)
    expect(parseBotDoc(text).ok).toBe(false)
  })

  it('falls back to a working cadence rather than accepting a blank one', () => {
    const raw = JSON.parse(serializeBotDoc(doc()))
    raw.schedule = '   '
    const r = parseBotDoc(JSON.stringify(raw))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.doc.schedule).toBe('15m')
  })

  it('coerces a junk delivery to a reachable output instead of an empty set', () => {
    const raw = JSON.parse(serializeBotDoc(doc()))
    raw.delivery = ['carrier-pigeon']
    const r = parseBotDoc(JSON.stringify(raw))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.doc.delivery).toEqual(['notify'])
  })
})

describe('delivery invariants', () => {
  it('a db output without a destination cannot be saved', () => {
    const r = parseBotDoc(JSON.stringify({
      ...JSON.parse(serializeBotDoc(doc())),
      delivery: ['db']
    }))
    expect(r.ok).toBe(false)
  })

  it('a db output with an unsafe table name cannot be saved', () => {
    expect(docDeliveryError({
      delivery: ['db'],
      dbSink: { connectionId: 'c1', table: 'signals; drop table users' },
      webhookSink: null
    })).toBeTruthy()
  })

  it('a webhook output demands an https URL', () => {
    expect(docDeliveryError({
      delivery: ['webhook'],
      dbSink: null,
      webhookSink: { url: 'http://example.com/hook' }
    })).toBeTruthy()
    expect(docDeliveryError({
      delivery: ['webhook'],
      dbSink: null,
      webhookSink: { url: 'https://example.com/hook' }
    })).toBeNull()
  })

  it('a fully wired db output is accepted', () => {
    expect(docDeliveryError({
      delivery: ['db'],
      dbSink: { connectionId: 'c1', table: 'public.bot_signals' },
      webhookSink: null
    })).toBeNull()
  })
})

describe('builder <-> doc', () => {
  it('round-trips the working draft', () => {
    const b = withProcessor(emptyBuilder(), 'change')
    b.title = 'ETH mover'
    b.schedule = '4h'
    const back = docToBuilder(builderToDoc(b), null)
    expect(back).toEqual({ ...b, id: null })
  })

  it('does not carry identity through the source', () => {
    // A document is SOURCE; the row id is identity. Copying one must never copy the other,
    // or a duplicated bot would silently overwrite the bot it was copied from.
    const b: BotBuilder = { ...emptyBuilder(), id: 'bot-1' }
    const text = serializeBotDoc(builderToDoc(b))
    expect(text).not.toContain('bot-1')
    expect(docToBuilder(builderToDoc(b)).id).toBeNull()
  })

  it('a draft with a reactive-proxy-shaped params object serializes as plain data', () => {
    const b = emptyBuilder()
    b.params = { ...b.params, value: 42 }
    const text = serializeBotDoc(builderToDoc(b))
    expect(text).toContain('"value": 42')
  })
})

describe('rowToDoc', () => {
  it('reads a bot that predates versions', () => {
    const d = rowToDoc({
      title: 'Legacy',
      schedule: '15m',
      // The legacy single-string delivery, from before multi-output existed.
      delivery: 'notify',
      spec: builderToDoc(emptyBuilder()).spec,
      db_sink: null,
      webhook_sink: null
    })
    expect(d.delivery).toEqual(['notify'])
    expect(parseBotDoc(serializeBotDoc(d)).ok).toBe(true)
  })
})

describe('docToRowPatch', () => {
  it('produces exactly the fields useBots.update writes', () => {
    const patch = docToRowPatch(doc({ title: '' }))
    expect(Object.keys(patch).sort()).toEqual(
      ['dbSink', 'delivery', 'schedule', 'spec', 'title', 'webhookSink'].sort()
    )
    // A nameless bot still gets a name — the column is NOT NULL with a default and a
    // blank title would render as an empty row in the fleet.
    expect(patch.title).toBe('Untitled bot')
  })
})

describe('BOT_ENTRY_PATH', () => {
  it('is the file the explorer lists', () => {
    expect(BOT_ENTRY_PATH).toBe('bot.json')
  })
})
