// Shared fixtures for the converter tests: one minimal valid BotDoc per processor kind,
// and a loader that turns a generated `backend/index.js` into its default export WITHOUT
// a bundler — the module's only import is `@nexow/processors`, which is injected as the
// real library, and `export default` becomes a `return`. Same strip-then-`new Function`
// technique as moduleSyntaxError in app/codegen/widgetPrompt.ts, taken one step further:
// the module is EXECUTED, so a test can call `jobs.tick(ctx)` against a stub ctx and
// assert what the backend would do on a Worker.

import { expect } from 'vitest'
import { PROCESSORS, runProcessor, validateSpec, type BotSpec, type ProcessorKind } from '~/widgets/apps/processors'
import type { BotDoc } from '~/bots/source'
import type { Delivery } from '~/bots/contract'

export const KINDS = Object.keys(PROCESSORS) as ProcessorKind[]

export const SPECS: Record<ProcessorKind, BotSpec> = {
  threshold: { processor: 'threshold', source: { provider: 'binance', symbol: 'ETHUSDT', interval: '15m' }, params: { field: 'close', op: 'gt', value: 4000 }, signal: { topic: 'eth-level' } },
  change: { processor: 'change', source: { provider: 'binance', symbol: 'BTCUSDT', interval: '5m' }, params: { lookback: 12, pct: 5, direction: 'down' }, signal: { topic: 'btc-drop' } },
  crossover: { processor: 'crossover', source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' }, params: { fast: 9, slow: 21 }, signal: { topic: 'btc-cross' } },
  rsi: { processor: 'rsi', source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' }, params: { period: 14, level: 30, direction: 'below' }, signal: { topic: 'btc-rsi' } },
  'volume-spike': { processor: 'volume-spike', source: { provider: 'binance', symbol: 'BTCUSDT', interval: '5m' }, params: { lookback: 24, factor: 3 }, signal: { topic: 'btc-volume' } },
  digest: { processor: 'digest', source: { provider: 'binance', symbol: 'BTCUSDT', interval: '15m', limit: 24 }, params: {}, signal: { topic: 'btc-digest', payload: { note: 'daily' } } },
  'new-trade': { processor: 'new-trade', source: { provider: 'oanda', connectionId: 'conn-oanda-1' }, params: {}, signal: { topic: 'new-trade' } },
  'wallet-activity': { processor: 'wallet-activity', source: { provider: 'metamask', address: '0x' + 'ab'.repeat(20), chain: 'base' }, params: {}, signal: { topic: 'wallet-tx' } },
  'wallet-balance': { processor: 'wallet-balance', source: { provider: 'phantom', address: '4Nd1mBQtrMJVYVfKf2PJy9NZaZdEFbzxP8cT7G5Yh2kp' }, params: { pct: 5 }, signal: { topic: 'wallet-nav' } }
}

export const BOT_ID = '6f1d2c3b-4a5e-4f60-9b71-82c93d4e5f60'

export function docFor(kind: ProcessorKind, over: Partial<BotDoc> = {}): BotDoc {
  const check = validateSpec(SPECS[kind])
  if (!check.ok) throw new Error(`fixture for ${kind} is not a valid spec: ${check.error}`)
  return {
    title: `My ${kind} bot`,
    schedule: '15m',
    spec: check.spec,
    delivery: ['notify'] as Delivery[],
    dbSink: null,
    webhookSink: null,
    ...over
  }
}

/** Parse-only check for a generated frontend module (never calls render). */
export function assertRenderParses(code: string): void {
  const src = code.replace('export async function render', 'async function render')
  expect(() => new Function(`${src}\nreturn render;`)).not.toThrow()
  expect(typeof new Function(`${src}\nreturn render;`)()).toBe('function')
}

export interface LoadedBackend {
  jobs?: Record<string, (ctx: unknown) => Promise<unknown>>
  api?: Record<string, (req: unknown, ctx: unknown) => Promise<unknown>>
  tools?: Record<string, (input: unknown, ctx: unknown) => Promise<unknown>>
  events?: Record<string, unknown>
}

/** Execute a generated backend module and return its default export. */
export function loadBackend(code: string): LoadedBackend {
  const stripped = code
    .replace(/^import\s*\{[^}]*\}\s*from\s*'@nexow\/processors'\s*;?\s*$/m, '')
    .replace(/^export\s+default\s+/m, 'return ')
  expect(stripped).not.toMatch(/^\s*(import|export)\b/m)
  // eslint-disable-next-line no-new-func
  const factory = new Function('PROCESSORS', 'runProcessor', stripped)
  const mod = factory(PROCESSORS, runProcessor) as LoadedBackend
  expect(mod && typeof mod).toBe('object')
  return mod
}

/** A recording stub of the backend ctx (server/widgetApps/prelude/ctx.mjs surface). */
export interface StubCtx {
  calls: { method: string; args: unknown[] }[]
  state: Record<string, unknown> | null
  rows: Record<string, Record<string, unknown>[]>
  logs: string[]
  ctx: Record<string, unknown>
}

export function stubCtx(opts: {
  legacyId: string
  name: string
  state?: Record<string, unknown> | null
  history?: unknown
  account?: unknown
  wallet?: unknown
  agent?: (req: Record<string, unknown>) => Promise<unknown>
  httpOk?: boolean
  rows?: Record<string, Record<string, unknown>[]>
}): StubCtx {
  const calls: StubCtx['calls'] = []
  const rows: StubCtx['rows'] = opts.rows ?? {}
  const logs: string[] = []
  const rec = (method: string, ...args: unknown[]) => { calls.push({ method, args }) }
  const self: StubCtx = {
    calls,
    state: opts.state ?? null,
    rows,
    logs,
    ctx: {}
  }
  let nextId = 1
  self.ctx = {
    app: { id: 'dep-1', name: opts.name, slug: 'x', legacyId: opts.legacyId },
    log: (a: unknown, b?: unknown) => { logs.push(b === undefined ? String(a) : `${a}: ${b}`) },
    state: {
      get: async () => { rec('state.get'); return self.state },
      set: async (v: Record<string, unknown>) => { rec('state.set', v); self.state = v; return null }
    },
    db: {
      insert: async (collection: string, data: Record<string, unknown>) => {
        rec('db.insert', collection, data)
        const list = (rows[collection] ??= [])
        const id = typeof data.id === 'string' ? data.id : `row-${nextId++}`
        const idx = list.findIndex((r) => r.id === id)
        const doc = { ...data, id }
        if (idx >= 0) list[idx] = doc
        else list.push(doc)
        return doc
      },
      get: async (collection: string, id: string) => { rec('db.get', collection, id); return rows[collection]?.find((r) => r.id === id) ?? null },
      find: async (collection: string, q: { sort?: string; limit?: number }) => {
        rec('db.find', collection, q)
        let list = [...(rows[collection] ?? [])]
        if (q?.sort) {
          const desc = q.sort.startsWith('-')
          const key = desc ? q.sort.slice(1) : q.sort
          list.sort((a, b) => (desc ? Number(b[key]) - Number(a[key]) : Number(a[key]) - Number(b[key])))
        }
        if (q?.limit) list = list.slice(0, q.limit)
        return list
      },
      delete: async (collection: string, id: string) => {
        rec('db.delete', collection, id)
        const list = rows[collection] ?? []
        const idx = list.findIndex((r) => r.id === id)
        if (idx >= 0) list.splice(idx, 1)
        return { deleted: idx >= 0 }
      },
      update: async () => { throw new Error('not stubbed') },
      count: async () => 0
    },
    connections: {
      history: async (...args: unknown[]) => { rec('connections.history', ...args); return opts.history ?? [] },
      account: async (...args: unknown[]) => { rec('connections.account', ...args); return opts.account ?? [] },
      wallet: async (...args: unknown[]) => { rec('connections.wallet', ...args); return opts.wallet ?? null },
      sinkInsert: async (...args: unknown[]) => { rec('connections.sinkInsert', ...args); return { inserted: 1 } }
    },
    emit: async (...args: unknown[]) => { rec('emit', ...args); return null },
    notify: async (...args: unknown[]) => { rec('notify', ...args); return null },
    http: async (...args: unknown[]) => { rec('http', ...args); return { ok: opts.httpOk ?? true, status: opts.httpOk === false ? 500 : 200 } },
    ai: {
      agent: async (req: Record<string, unknown>) => {
        rec('ai.agent', req)
        return opts.agent ? opts.agent(req) : { text: 'done', rounds: 1, usage: {} }
      }
    }
  }
  return self
}

/** 30 flat candles closing at `close`; `last` overrides the final close. */
export function candles(close: number, last = close) {
  const out = []
  for (let i = 0; i < 30; i++) {
    const c = i === 29 ? last : close
    out.push({ time: 1_700_000_000 + i * 900, open: c, high: c, low: c, close: c, volume: 10 })
  }
  return out
}
