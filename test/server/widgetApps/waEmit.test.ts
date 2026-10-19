// @vitest-environment node
//
// `_wa/emit`: one widget_app_signals row for the DEPLOYER on the bus, topics
// verbatim (a converted bot keeps `bot:<id>`), payloads capped at 2000 JSON
// characters — a signal is a pointer, not a report.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { makeFakeDb, rowsIn } from './fakeAppDb'
import { DEPLOYER, DEPLOYMENT_ID, deploymentRow, installSigningKey, makeWaEvent, mintToken } from './waHarness'

const fake = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('./fakeAppDb').makeFakeDb> }))
vi.mock('#supabase/server', () => ({ serverSupabaseServiceRole: () => fake.db.client }))

let body: unknown = {}
vi.mock('h3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('h3')>()),
  readRawBody: vi.fn(async () => JSON.stringify(body))
}))

const route = (await import('~~/server/routes/_wa/emit.post')).default as unknown as (e: unknown) => Promise<any>

async function emit(reqBody: unknown) {
  body = reqBody
  const { event, res } = makeWaEvent(await mintToken())
  return { envelope: await route(event), status: res.statusCode }
}

beforeEach(() => {
  fake.db = makeFakeDb(['widget_app_deployments', 'widget_app_signals'])
  rowsIn(fake.db, 'widget_app_deployments').push(deploymentRow())
  installSigningKey()
})

describe('_wa/emit', () => {
  it('inserts a bus signal for the deployer with the topic verbatim', async () => {
    const r = await emit({ topic: 'bot:42', payload: { close: 1 } })
    expect(r.status).toBe(200)
    expect(r.envelope).toEqual({ ok: true, result: { topic: 'bot:42' } })
    expect(rowsIn(fake.db, 'widget_app_signals')).toEqual([{
      id: expect.any(String),
      deployment_id: DEPLOYMENT_ID,
      user_id: DEPLOYER,
      topic: 'bot:42',
      payload: { close: 1 },
      delivery: 'bus'
    }])
  })

  it('a null payload is stored as null; a missing one too', async () => {
    await emit({ topic: 'app:demo:tick' })
    expect(rowsIn(fake.db, 'widget_app_signals')[0]!.payload).toBeNull()
  })

  it('refuses a payload over 2000 JSON characters without inserting', async () => {
    const r = await emit({ topic: 'x', payload: { big: 'y'.repeat(2000) } })
    expect(r.status).toBe(200)
    expect(r.envelope.ok).toBe(false)
    expect(r.envelope.error.code).toBe('payloadTooLarge')
    expect(rowsIn(fake.db, 'widget_app_signals')).toHaveLength(0)
  })

  it('refuses a malformed topic', async () => {
    for (const topic of ['', 'has space', 'a'.repeat(65), 42]) {
      expect((await emit({ topic, payload: {} })).envelope.error.code).toBe('badRequest')
    }
    expect(rowsIn(fake.db, 'widget_app_signals')).toHaveLength(0)
  })
})
