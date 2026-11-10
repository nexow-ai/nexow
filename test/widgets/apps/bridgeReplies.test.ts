// @vitest-environment node
// The pure decisions behind ctx.backend / ctx.app / ctx.db in the bridge (plan C3).
// What this protects:
//
//   * The failure split. An ENVIRONMENTAL state (nothing deployed, a `reason`
//     case, a signed-out viewer) resolves to the call's empty value; a PROGRAM
//     error (the route threw, a bad query) rejects with the message. A proxy's
//     HTML error page is neither — it reads as "unreachable", never as a result.
//   * Target resolution: `own` is answered from the record alone, `canonical`
//     asks the server exactly once, and a failed lookup is "none", not a throw.
//   * The client-side query planner: equality only (every other operator names
//     the fix), field names that can be spliced into a PostgREST order clause
//     without escaping, a hard cap on limit, and a cursor that is only ever the
//     offset a previous page handed out.

import { describe, it, expect, vi } from 'vitest'
import {
  APP_EVENT_PAYLOAD_MAX,
  appMeFromResponse,
  appMembersFromResponse,
  backendReply,
  BACKEND_UNREACHABLE,
  checkAppPublish,
  DB_QUERY_MAX_LIMIT,
  DB_UNSUPPORTED_OP,
  backendNotDeployedLog,
  isBackendNotDeployedLog,
  isValidChannelName,
  membersMayPublish,
  pageFromRows,
  planDbQuery,
  resolveAppTarget,
  toAppMember
} from '~/widgets/apps/bridgeReplies'
import { NAME_RE } from '~/widgets/apps/manifest'

describe('backendReply — the reply envelope', () => {
  it('passes a result through, nulling an absent one', () => {
    expect(backendReply({ ok: true, result: { price: 1 } })).toEqual({ ok: true, result: { price: 1 } })
    expect(backendReply({ ok: true, result: null, reason: 'notDeployed' })).toEqual({ ok: true, result: null })
    expect(backendReply({ ok: true })).toEqual({ ok: true, result: null })
  })

  it("carries the backend's own message on ok:false, with a fallback for an empty one", () => {
    expect(backendReply({ ok: false, error: 'quote: symbol required' })).toEqual({ ok: false, error: 'quote: symbol required' })
    expect(backendReply({ ok: false, error: '' })).toEqual({ ok: false, error: 'backend error' })
  })

  it('reads anything off-contract as unreachable rather than as a result', () => {
    expect(backendReply('<html>502</html>')).toEqual({ ok: false, error: BACKEND_UNREACHABLE })
    expect(backendReply(null)).toEqual({ ok: false, error: BACKEND_UNREACHABLE })
    expect(backendReply({ result: 1 })).toEqual({ ok: false, error: BACKEND_UNREACHABLE })
  })
})

describe('resolveAppTarget', () => {
  it("answers an 'own' target from the record without asking the server", async () => {
    const resolver = vi.fn()
    const t = await resolveAppTarget(
      { target: 'own', deploymentId: 'dep-own', status: { state: 'live', at: 1 } },
      'lin-1',
      resolver
    )
    expect(t).toEqual({ target: 'own', lineageId: 'lin-1', deploymentId: 'dep-own', live: true })
    expect(resolver).not.toHaveBeenCalled()
  })

  it("an 'own' target that is not live says so", async () => {
    const t = await resolveAppTarget({ target: 'own', deploymentId: 'dep-own', status: { state: 'error', at: 1 } }, 'lin-1', vi.fn())
    expect(t.live).toBe(false)
    expect(t.deploymentId).toBe('dep-own')
  })

  it('resolves the canonical deployment through the server', async () => {
    const resolver = vi.fn(async () => ({ deploymentId: 'dep-canon', live: true }))
    const t = await resolveAppTarget({ target: 'canonical' }, 'lin-1', resolver)
    expect(resolver).toHaveBeenCalledWith('lin-1')
    expect(t).toEqual({ target: 'canonical', lineageId: 'lin-1', deploymentId: 'dep-canon', live: true })
  })

  it("an 'own' record with no deployment id falls back to canonical", async () => {
    const resolver = vi.fn(async () => ({ deploymentId: 'dep-canon', live: false }))
    const t = await resolveAppTarget({ target: 'own' }, 'lin-1', resolver)
    expect(t.target).toBe('canonical')
    expect(t.deploymentId).toBe('dep-canon')
    expect(t.live).toBe(false)
  })

  it('a widget with no lineage has nothing to call — and never hits the server', async () => {
    const resolver = vi.fn()
    const t = await resolveAppTarget(null, null, resolver)
    expect(t).toEqual({ target: 'canonical', lineageId: null, deploymentId: null, live: false })
    expect(resolver).not.toHaveBeenCalled()
  })

  it('a failed or empty lookup is "none", not a throw', async () => {
    await expect(resolveAppTarget(undefined, 'lin-1', async () => { throw new Error('HTTP 500') }))
      .resolves.toEqual({ target: 'canonical', lineageId: 'lin-1', deploymentId: null, live: false })
    await expect(resolveAppTarget(undefined, 'lin-1', async () => ({ deploymentId: null, live: false })))
      .resolves.toMatchObject({ deploymentId: null, live: false })
    await expect(resolveAppTarget(undefined, 'lin-1', async () => null))
      .resolves.toMatchObject({ deploymentId: null })
  })
})

describe('toAppMember', () => {
  it('normalises to the all-null-not-omitted shape with role/status defaults', () => {
    expect(toAppMember({ id: 'u1', username: 'alice' })).toEqual({
      id: 'u1', username: 'alice', name: null, avatarUrl: null, role: 'member', status: 'active'
    })
    expect(toAppMember({ id: 'u2', role: 'owner', status: 'pending', name: 'Bob', avatarUrl: 'b.png' }))
      .toMatchObject({ role: 'owner', status: 'pending', name: 'Bob', avatarUrl: 'b.png' })
  })

  it('is null for anything without an id', () => {
    expect(toAppMember(null)).toBeNull()
    expect(toAppMember({ username: 'ghost' })).toBeNull()
    expect(toAppMember('u1')).toBeNull()
  })
})

describe('planDbQuery — the client-side DSL', () => {
  it('plans a bare query with the defaults', () => {
    expect(planDbQuery('orders', undefined)).toEqual({
      ok: true,
      plan: { collection: 'orders', eq: [], sort: null, limit: 50, offset: 0 }
    })
  })

  it('turns where into equality predicates, including the explicit { eq } spelling', () => {
    const r = planDbQuery('orders', { where: { status: 'open', owner: { eq: 'u1' }, tags: { a: 1 }, skip: undefined } })
    expect(r).toEqual({
      ok: true,
      plan: expect.objectContaining({
        eq: [['status', 'open'], ['owner', 'u1'], ['tags', { a: 1 }]]
      })
    })
  })

  it('reads { op: "eq", value } as equality, the spelling the backend DSL documents', () => {
    const r = planDbQuery('orders', { where: { status: { op: 'eq', value: 'open' } } })
    expect(r).toEqual({ ok: true, plan: expect.objectContaining({ eq: [['status', 'open']] }) })
  })

  it('refuses { op: "eq" } on an object or array: the backend compares those exactly, the client could only test containment', () => {
    for (const value of [{ venue: 'x' }, ['a', 'b']]) {
      expect(planDbQuery('orders', { where: { meta: { op: 'eq', value } } })).toEqual({ ok: false, error: DB_UNSUPPORTED_OP })
      expect(planDbQuery('orders', { where: { meta: { eq: value } } })).toEqual({ ok: false, error: DB_UNSUPPORTED_OP })
    }
    // The plain spelling is containment on both sides, so it stays.
    expect(planDbQuery('orders', { where: { meta: { venue: 'x' } } })).toMatchObject({ ok: true })
    expect(planDbQuery('orders', { where: { meta: { op: 'eq', value: null } } })).toMatchObject({ ok: true })
  })

  it('refuses every non-equality operator with the message that names the fix', () => {
    for (const where of [
      { score: { gt: 10 } }, { id: { in: ['a'] } }, { score: { eq: 1, lt: 5 } },
      { score: { op: 'gt', value: 10 } }, { score: { op: 'bogus', value: 1 } }, { name: { like: 'a%' } }, { score: { $gt: 1 } }
    ]) {
      expect(planDbQuery('orders', { where })).toEqual({ ok: false, error: DB_UNSUPPORTED_OP })
    }
  })

  it('refuses a filter on id, which is a column and never in the stored document', () => {
    expect(planDbQuery('orders', { where: { id: 'a' } })).toEqual({ ok: false, error: expect.stringMatching(/ctx\.db\.query: where\.id/) })
  })

  it('maps sort spellings onto a column and direction', () => {
    const sortOf = (sort: unknown) => {
      const r = planDbQuery('orders', { sort })
      return r.ok ? r.plan.sort : r.error
    }
    expect(sortOf('price')).toEqual({ column: 'data->>price', ascending: true })
    expect(sortOf('-price')).toEqual({ column: 'data->>price', ascending: false })
    expect(sortOf({ field: 'price', dir: 'desc' })).toEqual({ column: 'data->>price', ascending: false })
    expect(sortOf('createdAt')).toEqual({ column: 'created_at', ascending: true })
    expect(sortOf('-updated_at')).toEqual({ column: 'updated_at', ascending: false })
    expect(sortOf('id')).toEqual({ column: 'id', ascending: true })
  })

  it('rejects a field name that could not be spliced safely into an order clause', () => {
    expect(planDbQuery('orders', { sort: 'price.desc,id' })).toMatchObject({ ok: false })
    expect(planDbQuery('orders', { sort: "x'); drop" })).toMatchObject({ ok: false })
    expect(planDbQuery('orders', { where: { 'a b': 1 } })).toMatchObject({ ok: false })
    expect(planDbQuery('orders', { sort: 42 })).toMatchObject({ ok: false })
  })

  it('caps limit and only accepts a cursor shaped like an offset it handed out', () => {
    expect(planDbQuery('orders', { limit: 10_000 })).toMatchObject({ ok: true, plan: { limit: DB_QUERY_MAX_LIMIT } })
    expect(planDbQuery('orders', { limit: 0 })).toMatchObject({ ok: false })
    expect(planDbQuery('orders', { limit: 'ten' })).toMatchObject({ ok: false })
    expect(planDbQuery('orders', { cursor: '100' })).toMatchObject({ ok: true, plan: { offset: 100 } })
    expect(planDbQuery('orders', { cursor: 100 })).toMatchObject({ ok: true, plan: { offset: 100 } })
    expect(planDbQuery('orders', { cursor: null })).toMatchObject({ ok: true, plan: { offset: 0 } })
    expect(planDbQuery('orders', { cursor: 'eyJhIjoxfQ==' })).toMatchObject({ ok: false })
  })

  it('accepts every collection name a manifest can declare', () => {
    for (const name of ['orders', 'user-scores', 'user_scores', '2fa', 'a', 'a'.repeat(48)]) {
      expect(NAME_RE.test(name), name).toBe(true)
      expect(planDbQuery(name, {}), name).toMatchObject({ ok: true, plan: { collection: name } })
    }
    expect(planDbQuery('_state', {})).toMatchObject({ ok: false })
    expect(planDbQuery('-x', {})).toMatchObject({ ok: false })
    expect(planDbQuery('a'.repeat(49), {})).toMatchObject({ ok: false })
  })

  it('refuses a collection name outside the manifest key shape, and a non-object query', () => {
    expect(planDbQuery('Orders', {})).toMatchObject({ ok: false })
    expect(planDbQuery('orders; drop', {})).toMatchObject({ ok: false })
    expect(planDbQuery('', {})).toMatchObject({ ok: false })
    expect(planDbQuery('orders', 'status=open')).toMatchObject({ ok: false })
    expect(planDbQuery('orders', { where: ['status', 'open'] })).toMatchObject({ ok: false })
  })
})

describe('the backend-not-deployed log line', () => {
  it('is recognisable, names the call, and says what to do for each kind of widget', () => {
    const app = backendNotDeployedLog('ctx.db.query', 'orders', true)
    expect(isBackendNotDeployedLog(app)).toBe(true)
    expect(app).toContain("ctx.db.query('orders') resolved an empty page")
    expect(app).toContain('Backend tab')
    const none = backendNotDeployedLog('ctx.backend.call', 'quote', false)
    expect(isBackendNotDeployedLog(none)).toBe(true)
    expect(none).toContain("ctx.backend.call('quote') resolved null")
    expect(none).toContain('app.json')
    expect(isBackendNotDeployedLog('TypeError: boom')).toBe(false)
    expect(isBackendNotDeployedLog(undefined)).toBe(false)
  })
})

describe('pageFromRows', () => {
  const row = (id: string) => ({
    id, data: { n: 1 }, created_by: 'u1', created_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-10-02T00:00:00.000Z'
  })

  it('camel-cases rows and hands out the next offset only when the page was full', () => {
    const page = pageFromRows([row('a'), row('b')], { limit: 2, offset: 10 })
    expect(page.rows[0]).toEqual({
      id: 'a', data: { n: 1 }, createdBy: 'u1',
      createdAt: Date.parse('2026-10-01T00:00:00.000Z'),
      updatedAt: Date.parse('2026-10-02T00:00:00.000Z')
    })
    expect(page.cursor).toBe('12')
    expect(pageFromRows([row('a')], { limit: 2, offset: 10 }).cursor).toBeNull()
  })

  it('drops rows without an id and tolerates a missing body', () => {
    const page = pageFromRows([{ id: 'x' }, { data: {} }, null], { limit: 50, offset: 0 })
    expect(page.rows).toEqual([{ id: 'x', data: {}, createdBy: null, createdAt: 0, updatedAt: 0 }])
    expect(pageFromRows(null, { limit: 50, offset: 0 })).toEqual({ rows: [], cursor: null })
  })
})

describe('isValidChannelName', () => {
  it('admits a manifest key and nothing that could not be one', () => {
    expect(isValidChannelName('ticks')).toBe(true)
    expect(isValidChannelName('order-fills_v2')).toBe(true)
    expect(isValidChannelName('')).toBe(false)
    expect(isValidChannelName('widget-app:x')).toBe(false)
    expect(isValidChannelName(' ticks')).toBe(false)
    expect(isValidChannelName(42)).toBe(false)
  })
})

// The two membership routes wrap their rows — `{ member }` and `{ ok, members }`.
// Reading them as a bare row / bare array answered null and [] for everyone.
describe('appMeFromResponse / appMembersFromResponse — the route shapes', () => {
  it('unwraps { member } from /api/widgets/apps/me, null included', () => {
    expect(appMeFromResponse({ member: { id: 'u1', username: 'alice', role: 'owner', status: 'active' } }))
      .toMatchObject({ id: 'u1', username: 'alice', role: 'owner', status: 'active' })
    expect(appMeFromResponse({ member: null })).toBeNull()
    expect(appMeFromResponse({ id: 'u2' })).toMatchObject({ id: 'u2', role: 'member' })
    expect(appMeFromResponse(null)).toBeNull()
  })

  it('unwraps { ok, members } from /api/widgets/apps/members and drops rows without an id', () => {
    expect(appMembersFromResponse({ ok: true, members: [{ id: 'u1', role: 'owner' }, { username: 'ghost' }, { id: 'u2' }] })
      .map((m) => `${m.id}:${m.role}`)).toEqual(['u1:owner', 'u2:member'])
    expect(appMembersFromResponse([{ id: 'u3' }]).map((m) => m.id)).toEqual(['u3'])
    expect(appMembersFromResponse({ ok: true })).toEqual([])
    expect(appMembersFromResponse('nope')).toEqual([])
  })
})

describe('checkAppPublish — the send-side caps', () => {
  it('accepts a JSON payload and hands back a JSON clone (undefined → null)', () => {
    const payload = { x: 1, at: new Date(0) }
    const r = checkAppPublish('cursor', payload)
    expect(r).toEqual({ ok: true, payload: { x: 1, at: '1970-01-01T00:00:00.000Z' } })
    expect(checkAppPublish('ping', undefined)).toEqual({ ok: true, payload: null })
  })

  it('rejects a missing or over-long event name', () => {
    expect(checkAppPublish('', 1)).toMatchObject({ ok: false, error: expect.stringMatching(/event must be 1–64/) })
    expect(checkAppPublish('x'.repeat(65), 1)).toMatchObject({ ok: false })
    expect(checkAppPublish(7, 1)).toMatchObject({ ok: false })
  })

  it('rejects a payload that is not JSON or exceeds 8 KB', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(checkAppPublish('e', cyclic)).toMatchObject({ ok: false, error: expect.stringMatching(/JSON-serializable/) })
    expect(checkAppPublish('e', () => 1)).toMatchObject({ ok: false, error: expect.stringMatching(/JSON-serializable/) })
    expect(checkAppPublish('e', 'x'.repeat(APP_EVENT_PAYLOAD_MAX))).toMatchObject({ ok: false, error: expect.stringMatching(/exceeds/) })
  })
})

describe('membersMayPublish', () => {
  const channels = { room: { publish: 'members' }, ticks: { publish: 'backend' } }
  it("is true only for a declared channel with publish: 'members'", () => {
    expect(membersMayPublish(channels, 'room')).toBe(true)
    expect(membersMayPublish(channels, 'ticks')).toBe(false)
    expect(membersMayPublish(channels, 'nope')).toBe(false)
    expect(membersMayPublish(channels, 'toString')).toBe(false)
    expect(membersMayPublish(null, 'room')).toBe(false)
  })
})
