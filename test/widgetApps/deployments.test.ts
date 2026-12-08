// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  __resetDeploymentCache,
  deploymentLimits,
  invokeDeployment,
  loadDeployment,
  runStatusOf,
  type DeploymentRow,
  type InvocationEnvelope
} from '~~/server/utils/widgetApps/deployments'
import type { WidgetAppEngine } from '~~/server/utils/widgetApps/engine'
import { verifyInvocationToken } from '~~/server/utils/widgetApps/invocationToken'

const KEY = 'test-signing-key'

function row(partial: Partial<DeploymentRow> = {}): DeploymentRow {
  return {
    id: 'dep-1', lineage_id: 'lin-1', deployer_id: 'user-1', widget_id: 'w1', slug: 'app',
    manifest: { version: 1, slug: 'app', name: 'App', jobs: { poll: { schedule: '5m', timeoutMs: 45_000 } }, permissions: { egress: ['api.x.com'], ai: {} } },
    version_id: 'v1', tree_hash: null, script_name: 'w-dep-1', status: 'active', status_error: null,
    plan_key: 'supporter', limits: { subRequests: 7 }, enabled: true, pause_reason: null, consecutive_failures: 0,
    lease_until: null, attempts: 0, last_run_at: null, last_ok_at: null, last_status: null, last_error: null,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', deployed_at: null,
    ...partial
  }
}

function fakeEngine(answer: (req: Request) => unknown): WidgetAppEngine & { calls: Request[] } {
  const calls: Request[] = []
  return {
    calls,
    deploy: vi.fn(async () => ({ ok: true as const })),
    remove: vi.fn(async () => {}),
    invoke: vi.fn(async ({ request }) => {
      calls.push(request)
      const body = answer(request)
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200 })
    })
  }
}

describe('loadDeployment cache', () => {
  function client(rows: DeploymentRow[]) {
    const reads = { n: 0 }
    const db = {
      from: () => ({
        select: () => ({
          eq: (_c: string, id: string) => ({
            maybeSingle: async () => {
              reads.n++
              return { data: rows.find((r) => r.id === id) ?? null, error: null }
            }
          })
        })
      })
    }
    return { db: db as unknown as SupabaseClient, reads }
  }

  it('keeps an active row for 30 s but re-reads a deploying one after 2 s, so a go-live is seen at once', async () => {
    vi.useFakeTimers()
    try {
      __resetDeploymentCache()
      const rows = [row({ status: 'deploying' })]
      const { db, reads } = client(rows)
      expect((await loadDeployment(db, 'dep-1'))?.status).toBe('deploying')
      rows[0] = row({ status: 'active' })
      expect((await loadDeployment(db, 'dep-1'))?.status).toBe('deploying')
      vi.advanceTimersByTime(2_500)
      expect((await loadDeployment(db, 'dep-1'))?.status).toBe('active')
      rows[0] = row({ status: 'paused' })
      vi.advanceTimersByTime(20_000)
      expect((await loadDeployment(db, 'dep-1'))?.status).toBe('active')
      expect(reads.n).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('deploymentLimits', () => {
  it('overlays the row snapshot on the plan registry per field', () => {
    const l = deploymentLimits(row())
    expect(l.subRequests).toBe(7)
    expect(l.cpuMs).toBe(200) // supporter default
    expect(deploymentLimits({ plan_key: 'bogus', limits: null }).cpuMs).toBe(50)
  })
})

describe('invokeDeployment', () => {
  it('mints a verifiable token, addresses the internal host and parses the envelope', async () => {
    const engine = fakeEngine(() => ({ ok: true, result: { hi: 1 }, logs: [{ level: 'info', message: 'x', time: 1 }], usage: { waCalls: 2, wallMs: 5 } }))
    const r = await invokeDeployment({
      supabase: {} as SupabaseClient<never>,
      deployment: row(),
      kind: 'job', name: 'poll', trigger: 'job',
      caller: { id: null, role: 'owner' },
      keyMaterial: KEY, engine
    })
    expect(r.envelope.ok).toBe(true)
    expect(r.envelope.result).toEqual({ hi: 1 })
    expect(r.envelope.usage.waCalls).toBe(2)
    const req = engine.calls[0]!
    expect(req.url).toBe('https://w.internal/job/poll')
    const token = req.headers.get('x-wa-token')!
    const v = await verifyInvocationToken(token, KEY)
    expect(v.ok).toBe(true)
    if (v.ok) {
      expect(v.payload.d).toBe('dep-1')
      expect(v.payload.b).toEqual({ calls: 7, ai: 1, depth: 0 })
      expect(v.payload.r).toBe('owner')
    }
    // Jobs get their manifest timeout (capped at 60 s); the deadline header carries it.
    const deadline = Number(req.headers.get('x-wa-deadline'))
    expect(deadline - Date.now()).toBeGreaterThan(40_000)
    expect(deadline - Date.now()).toBeLessThanOrEqual(45_000)
    const invoke = engine.invoke as ReturnType<typeof vi.fn>
    expect(invoke.mock.calls[0]![0].egressHosts).toEqual(['api.x.com'])
    expect(invoke.mock.calls[0]![0].limits).toEqual({ cpuMs: 200, subRequests: 7 })
  })

  it('never rejects for a backend failure: non-JSON bodies and engine errors become ok:false', async () => {
    const bad = fakeEngine(() => '<html>oops')
    const r1 = await invokeDeployment({ supabase: {} as never, deployment: row(), kind: 'api', name: 'q', trigger: 'api', caller: { id: 'u', role: 'user' }, keyMaterial: KEY, engine: bad })
    expect(r1.envelope.ok).toBe(false)
    expect(r1.envelope.error?.message).toMatch(/non-JSON/)
    const thrower: WidgetAppEngine = { ...bad, invoke: async () => { throw new Error('dispatcher down') } }
    const r2 = await invokeDeployment({ supabase: {} as never, deployment: row(), kind: 'api', name: 'q', trigger: 'api', caller: { id: 'u', role: 'user' }, keyMaterial: KEY, engine: thrower })
    expect(r2.envelope.error?.message).toBe('dispatcher down')
    expect(runStatusOf(r2.envelope)).toBe('error')
    expect(runStatusOf({ ok: false, error: { message: 'timeout' }, logs: [], usage: { waCalls: 0, wallMs: 0 } } satisfies InvocationEnvelope)).toBe('timeout')
  })

  it('throws (does not swallow) when the server has no signing key', async () => {
    const engine = fakeEngine(() => ({ ok: true }))
    await expect(invokeDeployment({ supabase: {} as never, deployment: row(), kind: 'api', name: 'q', trigger: 'api', caller: { id: null, role: 'anon' }, keyMaterial: '', engine }))
      .rejects.toThrow(/NUXT_WIDGET_APPS_SIGNING_KEY/)
  })
})

describe('native glance invocation limits',()=>{
 it('signs read-only no-AI authority and removes every raw outbound host',async()=>{
   const engine=fakeEngine(()=>({ok:true,result:{glance:null},logs:[],usage:{waCalls:0,wallMs:1}}))
   const deployment=row({manifest:{version:1,slug:'scores',name:'Scores',api:{summary:{method:'GET',auth:'owner'}},nativeGlance:{route:'summary'},permissions:{ai:{},egress:['sports.example.org']}}})
   const result=await invokeDeployment({supabase:{} as SupabaseClient,deployment,engine,keyMaterial:KEY,kind:'api',name:'summary',trigger:'glance',caller:{id:'user-1',role:'owner'},budget:{ai:1,calls:999},deadlineMs:60000})
   expect(result.token).toMatchObject({t:'glance',b:{ai:0,calls:7,depth:0}})
   const input=vi.mocked(engine.invoke).mock.calls[0]![0]
   expect(input.egressHosts).toEqual([])
   expect(input.limits.cpuMs).toBeLessThanOrEqual(20)
   expect(Number(input.request.headers.get('x-wa-deadline'))-Date.now()).toBeLessThanOrEqual(3000)
 })
})
