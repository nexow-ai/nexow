// @vitest-environment node
//
// The broker a Copilot server run uses to ask the user's open tab to carry out an app
// tool (server/utils/copilotBrowserCalls.ts). The guarantees under test:
//
//   * a call is a row + a `browserCall` progress patch naming the origin tab (and the
//     layout revision to wait for), and resolves with the tab's answer;
//   * every way of NOT getting an answer — timeout, Stop on the row, a closed window, a
//     missing table — resolves as an error result, clears the patch, and closes the row
//     so a late claim can't act;
//   * a non-idempotent call already done in this run (claimed + answered) is answered
//     from the ledger on resume, never repeated;
//   * answer bodies are validated (content, image count/type/size).

import { describe, it, expect } from 'vitest'
import {
  BROWSER_CALL_DETACHED_GRACE_MS,
  NO_APP_WINDOW,
  createBrowserCallBroker,
  parseBrowserCallResult
} from '~~/server/utils/copilotBrowserCalls'
import { callInputHash } from '~/copilot/appActions'

type Row = Record<string, unknown>

/** An in-memory PostgREST-ish fake over copilot_run_calls + copilot_runs. */
function fakeDb(opts: { missing?: boolean } = {}) {
  const tables: Record<string, Row[]> = { copilot_run_calls: [], copilot_runs: [{ id: 'run1', cancelled_at: null }] }
  const db = {
    tables,
    from(table: string) {
      const preds: Array<(r: Row) => boolean> = []
      let op: 'select' | 'update' | 'insert' | 'delete' = 'select'
      let patch: Row | null = null
      let wantRows = false
      let limit = Infinity
      const rows = () => (tables[table] ?? []).filter((r) => preds.every((p) => p(r)))
      const missingErr = { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` }
      const run = () => {
        if (opts.missing && table === 'copilot_run_calls') return { data: null, error: missingErr }
        if (op === 'update') {
          const hit = rows()
          for (const r of hit) Object.assign(r, patch)
          return { data: wantRows ? hit.map((r) => ({ ...r })) : null, error: null }
        }
        if (op === 'delete') {
          tables[table] = (tables[table] ?? []).filter((r) => !preds.every((p) => p(r)))
          return { data: null, error: null }
        }
        return { data: rows().slice(0, limit).map((r) => ({ ...r })), error: null }
      }
      const q = {
        select() {
          wantRows = true
          return q
        },
        insert(row: Row) {
          if (opts.missing && table === 'copilot_run_calls') return Promise.resolve({ error: missingErr })
          tables[table]!.push({ claimed_at: null, result: null, answered_at: null, ...row })
          return Promise.resolve({ error: null })
        },
        update(p: Row) {
          op = 'update'
          patch = p
          return q
        },
        delete() {
          op = 'delete'
          return q
        },
        eq(col: string, v: unknown) {
          preds.push((r) => r[col] === v)
          return q
        },
        neq(col: string, v: unknown) {
          preds.push((r) => r[col] !== v)
          return q
        },
        in(col: string, vs: unknown[]) {
          preds.push((r) => vs.includes(r[col]))
          return q
        },
        is(col: string, v: null) {
          preds.push((r) => (r[col] ?? null) === v)
          return q
        },
        not(col: string, _op: 'is', v: null) {
          preds.push((r) => (r[col] ?? null) !== v)
          return q
        },
        lt(col: string, v: string) {
          preds.push((r) => String(r[col]) < v)
          return q
        },
        limit(n: number) {
          limit = n
          return q
        },
        async maybeSingle() {
          const res = run()
          const list = (res.data as Row[] | null) ?? []
          return { data: list[0] ?? null, error: res.error }
        },
        then(resolve: (v: unknown) => void, reject?: (e: unknown) => void) {
          try {
            resolve(run())
          } catch (e) {
            reject?.(e)
          }
        }
      }
      return q
    }
  }
  return db
}

/** A broker on a fake clock: sleep advances it, so timeouts take no real time. */
function setup(over: { attached?: () => boolean, missing?: boolean, onTick?: (db: ReturnType<typeof fakeDb>, t: number) => void } = {}) {
  const db = fakeDb({ missing: over.missing })
  let clock = 1_000_000
  const patches: Array<{ toolUseId: string, patch: unknown }> = []
  const ac = new AbortController()
  const broker = createBrowserCallBroker(db as never, {
    runId: 'run1',
    userId: 'u1',
    originTab: 'dev1:tab1',
    onProgress: (toolUseId, patch) => patches.push({ toolUseId, patch }),
    signal: ac.signal,
    isAttached: over.attached ?? (() => true),
    now: () => clock,
    sleep: async (ms) => {
      clock += ms
      over.onTick?.(db, clock)
      await Promise.resolve()
    }
  })
  return { db, broker, patches, ac, advance: (ms: number) => { clock += ms } }
}

const answer = (db: ReturnType<typeof fakeDb>, content: string, extra: Row = {}) => {
  for (const r of db.tables.copilot_run_calls!) {
    if (!r.answered_at) Object.assign(r, { result: { content, ...extra }, answered_at: new Date().toISOString() })
  }
}

describe('createBrowserCallBroker', () => {
  it('asks the origin tab through a progress patch and resolves with its answer', async () => {
    let ticks = 0
    const { broker, patches, db } = setup({ onTick: (d) => { if (++ticks === 2) answer(d, 'Opened settings.') } })
    const res = await broker.ask('tu1', 'open_surface', { surface: 'settings' }, { afterRev: 7 })
    expect(res).toEqual({ content: 'Opened settings.' })
    const first = patches[0]!.patch as { browserCall: Record<string, unknown> }
    expect(first.browserCall).toMatchObject({ callId: 'tu1:1', runId: 'run1', name: 'open_surface', originTab: 'dev1:tab1', afterRev: 7 })
    // Cleared once the server stops waiting.
    expect(patches.at(-1)).toEqual({ toolUseId: 'tu1', patch: { browserCall: null } })
    expect(db.tables.copilot_run_calls).toHaveLength(1)
  })

  it('times out as an error result and closes the row so a late claim fails', async () => {
    const { broker, db, patches } = setup()
    const res = await broker.ask('tu1', 'open_surface', { surface: 'settings' })
    expect(res.isError).toBe(true)
    expect(res.content).toMatch(/did not finish/)
    expect(db.tables.copilot_run_calls![0]!.answered_at).toBeTruthy()
    expect(patches.at(-1)!.patch).toEqual({ browserCall: null })
  })

  it('a confirmation that nobody answers does nothing', async () => {
    const { broker } = setup()
    const res = await broker.ask('tu1', '__confirm', { action: 'sendMessage', args: {} })
    expect(res.isError).toBe(true)
    expect(res.content).toMatch(/nothing was done/)
  })

  it('a Stop on the run row ends the wait', async () => {
    const { broker } = setup({ onTick: (d) => { d.tables.copilot_runs![0]!.cancelled_at = 'now' } })
    const res = await broker.ask('tu1', 'look', {})
    expect(res).toMatchObject({ isError: true, content: 'The user stopped this turn.' })
  })

  it('says the app is not open once the stream has been gone past the grace', async () => {
    const { broker } = setup({ attached: () => false })
    const res = await broker.ask('tu1', 'messages', { op: 'send', peer: '@a', text: 'hi' })
    expect(res).toMatchObject({ isError: true, content: NO_APP_WINDOW })
    expect(BROWSER_CALL_DETACHED_GRACE_MS).toBeGreaterThan(0)
  })

  it('treats a missing table as "no window" and stops offering calls', async () => {
    const { broker } = setup({ missing: true })
    const res = await broker.ask('tu1', 'open_surface', { surface: 'settings' })
    expect(res).toMatchObject({ isError: true, content: NO_APP_WINDOW })
    expect(broker.available()).toBe(false)
  })

  it('answers a non-idempotent call done earlier in the run from the ledger', async () => {
    const { broker, db } = setup()
    const input = { op: 'send', peer: '@ana', text: 'see you at 5' }
    db.tables.copilot_run_calls!.push({
      run_id: 'run1',
      call_id: 'old:1',
      user_id: 'u1',
      name: 'messages',
      input_hash: callInputHash('messages', input),
      claimed_at: 'then',
      answered_at: 'then',
      result: { content: 'Sent to @ana: "see you at 5"' }
    })
    const res = await broker.ask('tu9', 'messages', input)
    expect(res.content).toMatch(/^Sent to @ana/)
    expect(res.content).toMatch(/not repeated/)
    expect(db.tables.copilot_run_calls).toHaveLength(1)
  })

  it('dispose resolves every open call', async () => {
    const { broker } = setup({ onTick: () => broker.dispose('The turn ended.') })
    const res = await broker.ask('tu1', 'look', {})
    expect(res).toMatchObject({ isError: true, content: 'The turn ended.' })
  })
})

describe('parseBrowserCallResult', () => {
  it('accepts text and a few small images', () => {
    const r = parseBrowserCallResult({ content: 'ok', images: [{ mediaType: 'image/jpeg', data: 'QUJD' }] })
    expect(r.ok && r.result.images).toHaveLength(1)
  })

  it('refuses malformed bodies', () => {
    expect(parseBrowserCallResult(null).ok).toBe(false)
    expect(parseBrowserCallResult({}).ok).toBe(false)
    expect(parseBrowserCallResult({ content: 'x', images: [{ mediaType: 'text/html', data: 'QUJD' }] }).ok).toBe(false)
    expect(parseBrowserCallResult({ content: 'x', images: [{ mediaType: 'image/png', data: 'not base64!' }] }).ok).toBe(false)
    expect(parseBrowserCallResult({ content: 'x', images: Array.from({ length: 5 }, () => ({ mediaType: 'image/png', data: 'QUJD' })) }).ok).toBe(false)
  })
})
