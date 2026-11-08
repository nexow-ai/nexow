// @vitest-environment node
//
// `_wa/glance`: a deployed backend's ctx.glance.set — the DEPLOYER's home screen
// widget summary for the widget this deployment serves, validated like the
// frontend's, and nothing for a deployment that serves no widget.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { makeFakeDb, rowsIn } from './fakeAppDb'
import { DEPLOYER, deploymentRow, installSigningKey, makeWaEvent, mintToken } from './waHarness'

const fake = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('./fakeAppDb').makeFakeDb> }))
vi.mock('#supabase/server', () => ({ serverSupabaseServiceRole: () => fake.db.client }))

let body: unknown = {}
vi.mock('h3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('h3')>()),
  readRawBody: vi.fn(async () => JSON.stringify(body))
}))

const route = (await import('~~/server/routes/_wa/glance.post')).default as unknown as (e: unknown) => Promise<any>

async function glance(reqBody: unknown) {
  body = reqBody
  const { event } = makeWaEvent(await mintToken())
  return route(event)
}

function setup(widgetId: string | null = 'widget-1') {
  fake.db = makeFakeDb(['widget_app_deployments', 'user_docs'])
  rowsIn(fake.db, 'widget_app_deployments').push(deploymentRow({ widget_id: widgetId }))
  rowsIn(fake.db, 'user_docs').push({ user_id: DEPLOYER, collection: 'widget', doc_id: 'widget-1', data: {}, deleted: false })
}

beforeEach(() => {
  setup()
  installSigningKey()
})

describe('_wa/glance', () => {
  it("stores the deployer's glance for the deployment's widget", async () => {
    const envelope = await glance({ glance: { template: 'list', title: 'Top bets', items: [{ label: 'A', value: '61%' }] } })
    expect(envelope).toEqual({ ok: true, result: { changed: true } })
    const row = rowsIn(fake.db, 'user_docs').find((r) => r.collection === 'glance')
    expect(row).toMatchObject({
      user_id: DEPLOYER,
      doc_id: 'widget-1',
      deleted: false,
      data: { v: 1, template: 'list', title: 'Top bets', items: [{ label: 'A', value: '61%' }] }
    })
  })

  it('refuses a payload no template can draw', async () => {
    const envelope = await glance({ glance: { template: 'html' } })
    expect(envelope.ok).toBe(false)
    expect(envelope.error.code).toBe('badRequest')
    expect(rowsIn(fake.db, 'user_docs').some((r) => r.collection === 'glance')).toBe(false)
  })

  it('refuses a deployment that serves no widget', async () => {
    setup(null)
    const envelope = await glance({ glance: { template: 'metric', value: 1 } })
    expect(envelope.ok).toBe(false)
    expect(rowsIn(fake.db, 'user_docs').some((r) => r.collection === 'glance')).toBe(false)
  })
})
