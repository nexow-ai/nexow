// @vitest-environment node
// The /api/vms routes: bad input is refused before the service is reached, and every call
// acts as the session's user, whatever the body says. Ownership itself is the service's
// (test/server/vm/service.test.ts, 'enforces ownership').

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { VM_TERMS_VERSION } from '~/widgets/vm/terms'

const state = vi.hoisted(() => ({ body: undefined as unknown, calls: [] as [string, unknown[]][] }))
const record = (name: string) => vi.fn(async (...args: unknown[]) => { state.calls.push([name, args]); return { id: 'vm-1' } })

vi.mock('~~/server/utils/requestUser', async () =>
  (await import('./requestUserMock')).withRequireUserId({ requestUserId: async () => 'u1' }))
vi.mock('~~/server/utils/vm/service', () => ({
  listVms: record('listVms'),
  launchVm: record('launchVm'),
  vmConsole: record('vmConsole'),
  setSuspendMode: record('setSuspendMode'),
  suspendVm: record('suspendVm'),
  resumeVm: record('resumeVm'),
  removeVm: record('removeVm'),
  removeVmByKey: record('removeVmByKey')
}))
vi.mock('~~/server/utils/vm/routeContext', () => ({
  vmDeps: () => ({ supabase: { rpc: record('rpc') } }),
  requireVmEngine: () => {},
  requireVmTerms: record('requireVmTerms'),
  requireVmLaunchAllowed: record('requireVmLaunchAllowed')
}))

type Handler = (event: unknown) => Promise<unknown>
const r = {} as Record<'console' | 'list' | 'launch' | 'mode' | 'power' | 'remove' | 'terms', Handler>

beforeAll(async () => {
  Object.assign(globalThis, { defineEventHandler, createError, readBody: async () => state.body })
  r.console = (await import('~~/server/api/vms/console.post')).default as unknown as Handler
  r.list = (await import('~~/server/api/vms/index.get')).default as unknown as Handler
  r.launch = (await import('~~/server/api/vms/index.post')).default as unknown as Handler
  r.mode = (await import('~~/server/api/vms/mode.post')).default as unknown as Handler
  r.power = (await import('~~/server/api/vms/power.post')).default as unknown as Handler
  r.remove = (await import('~~/server/api/vms/remove.post')).default as unknown as Handler
  r.terms = (await import('~~/server/api/vms/terms.post')).default as unknown as Handler
})

beforeEach(() => {
  state.body = undefined
  state.calls = []
})

async function status(route: Handler, body: unknown): Promise<number | undefined> {
  state.body = body
  try {
    await route({})
    return 200
  } catch (err) {
    return (err as { statusCode?: number }).statusCode
  }
}

const LINUX = { os: 'ubuntu', size: 'small', username: 'alice', password: 'correct-horse-battery' }

describe('/api/vms input', () => {
  it.each([
    ['console', {}],
    ['mode', { suspendMode: 'hibernate' }],
    ['mode', { id: 'vm-1', suspendMode: 'forever' }],
    ['power', {}],
    ['power', { id: 'vm-1', action: 'reboot' }],
    ['remove', {}],
    ['remove', { id: 42 }],
    ['terms', { version: VM_TERMS_VERSION - 1 }],
    ['launch', { os: 'templeos' }],
    ['launch', { ...LINUX, size: 'huge' }],
    ['launch', { ...LINUX, suspendMode: 'forever' }],
    ['launch', { ...LINUX, username: 'root' }],
    ['launch', { ...LINUX, username: 'Bad Name!' }],
    ['launch', { ...LINUX, password: 'short' }]
  ] as const)('%s refuses %j with 400 and reaches nothing', async (name, body) => {
    expect(await status(r[name], body)).toBe(400)
    expect(state.calls).toEqual([])
  })
})

describe('/api/vms identity', () => {
  it('acts as the session user, never one named in the body', async () => {
    const spoof = { userId: 'u2', user_id: 'u2', p_user: 'u2' }
    await status(r.list, spoof)
    await status(r.console, { ...spoof, id: 'vm-1' })
    await status(r.mode, { ...spoof, id: 'vm-1', suspendMode: 'keep_alive' })
    await status(r.power, { ...spoof, id: 'vm-1', action: 'stop' })
    await status(r.power, { ...spoof, id: 'vm-1', action: 'start' })
    await status(r.remove, { ...spoof, id: 'vm-1' })
    await status(r.remove, { ...spoof, vmKey: 'k1' })
    await status(r.terms, { ...spoof, version: VM_TERMS_VERSION })
    expect(state.calls.length).toBe(8)
    for (const [name, args] of state.calls) {
      const user = name === 'rpc' ? (args[1] as { p_user: string }).p_user : args[1]
      expect(user, name).toBe('u1')
    }
  })

  it('checks the terms and the plan before launching', async () => {
    expect(await status(r.launch, { ...LINUX, userId: 'u2' })).toBe(200)
    expect(state.calls.map(([name]) => name)).toEqual(['requireVmTerms', 'requireVmLaunchAllowed', 'launchVm'])
    expect(state.calls.map(([, args]) => args[1])).toEqual(['u1', 'u1', expect.objectContaining({ userId: 'u1' })])
  })
})
