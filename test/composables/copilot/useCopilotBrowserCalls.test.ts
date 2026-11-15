// @vitest-environment node
//
// The tab's half of a server run's browser calls (useCopilotBrowserCalls):
//   * only the tab that sent the turn acts, once, and only before the deadline;
//   * it waits for the layout revision the server wrote first;
//   * it runs the call through the shared executor and answers with the result;
//   * a consequential call acts only after the user's yes AND a successful claim;
//   * a withdrawn call (cleared patch, Stop) never answers or acts.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { CopilotBrowserCall } from '~/copilot/copilotTypes'

const h = vi.hoisted(() => ({ rev: 10, claims: [] as string[], answers: [] as Array<{ callId: string, result: Record<string, unknown> }>, claimOk: true, claimDelay:null as Promise<void>|null }))

vi.mock('~/sync/outbox', () => ({ originId: () => 'dev:tab' }))
vi.mock('~/sync/layoutSync', () => ({ currentLayoutRev: () => h.rev }))
vi.mock('~/copilot/copilotRunClient', () => ({
  claimBrowserCall: vi.fn(async (_run: string, callId: string) => {
    h.claims.push(callId)
    if (h.claimDelay) await h.claimDelay
    return h.claimOk
  }),
  answerBrowserCall: vi.fn(async (_run: string, callId: string, result: Record<string, unknown>) => {
    h.answers.push({ callId, result })
    return true
  })
}))

const { useCopilotBrowserCalls, __resetBrowserCalls, abortRunBrowserCalls } = await import('~/composables/copilot/useCopilotBrowserCalls')

function call(over: Partial<CopilotBrowserCall> = {}): CopilotBrowserCall {
  return { callId: 'tu1:1', runId: 'run1', name: 'open_surface', input: { surface: 'settings' }, originTab: 'dev:tab', deadline: Date.now() + 60_000, ...over }
}

function deps(over: Record<string, unknown> = {}) {
  const app = {
    tree: () => ({ workspaces: [], activeWorkspaceId: '', activeScreenId: '' }),
    where: () => 'Now somewhere.',
    openSurface: vi.fn(),
    confirm: vi.fn(async () => true),
    findPeople: vi.fn(async () => [{ id: 'p1', username: 'ana', canDm: true }]),
    messages: { send: vi.fn(async () => {}) },
    ...over
  }
  const toolDeps = { buildDeps: vi.fn(() => ({ app })) }
  return { app, toolDeps }
}

const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  __resetBrowserCalls()
  h.rev = 10
  h.claims = []
  h.answers = []
  h.claimOk = true
  h.claimDelay = null
})

describe('useCopilotBrowserCalls', () => {
  it('carries out a call from this tab and answers with the result', async () => {
    const { app, toolDeps } = deps()
    useCopilotBrowserCalls(toolDeps as never).handle(call(), 'tu1')
    await settle()
    expect(app.openSurface).toHaveBeenCalledWith('settings', expect.anything())
    expect(h.answers).toHaveLength(1)
    expect(h.answers[0]!.result.content).toMatch(/Opened settings/)
  })

  it('ignores calls for another tab, expired calls and repeats', async () => {
    const { app, toolDeps } = deps()
    const calls = useCopilotBrowserCalls(toolDeps as never)
    calls.handle(call({ originTab: 'other:tab' }), 'tu1')
    calls.handle(call({ callId: 'tu1:2', deadline: Date.now() - 1 }), 'tu1')
    calls.handle(call({ callId: 'tu1:3' }), 'tu1')
    calls.handle(call({ callId: 'tu1:3' }), 'tu1')
    await settle()
    expect(app.openSurface).toHaveBeenCalledTimes(1)
  })

  it('waits for the layout revision the server wrote', async () => {
    const { app, toolDeps } = deps()
    h.rev = 3
    useCopilotBrowserCalls(toolDeps as never).handle(call({ afterRev: 5 }), 'tu1')
    await settle()
    expect(app.openSurface).not.toHaveBeenCalled()
    h.rev = 5
    await new Promise((r) => setTimeout(r, 150))
    expect(app.openSurface).toHaveBeenCalled()
  })

  it('a __confirm call answers approved only after the yes AND the claim', async () => {
    const { toolDeps } = deps()
    useCopilotBrowserCalls(toolDeps as never).handle(call({ name: '__confirm', input: { action: 'deleteWorkspace', args: {} } }), 'tu1')
    await settle()
    expect(h.claims).toEqual(['tu1:1'])
    expect(h.answers[0]!.result).toEqual({ content: 'approved' })

    h.answers = []
    h.claimOk = false
    useCopilotBrowserCalls(toolDeps as never).handle(call({ callId: 'tu1:2', name: '__confirm', input: { action: 'deleteWorkspace', args: {} } }), 'tu1')
    await settle()
    expect(h.answers[0]!.result).toEqual({ content: 'declined' })
  })

  it('a consequential tool acts only when the claim succeeds', async () => {
    const { app, toolDeps } = deps()
    h.claimOk = false
    useCopilotBrowserCalls(toolDeps as never).handle(call({ name: 'messages', input: { op: 'send', peer: '@ana', text: 'hi' } }), 'tu1')
    await settle()
    await settle()
    expect(app.confirm).toHaveBeenCalled()
    expect(app.messages.send).not.toHaveBeenCalled()
    expect(String(h.answers[0]!.result.content)).toMatch(/declined/)
  })

  it('a withdrawn call never answers', async () => {
    const { toolDeps } = deps({ confirm: vi.fn(() => new Promise<boolean>(() => {})) })
    const calls = useCopilotBrowserCalls(toolDeps as never)
    calls.handle(call({ name: '__confirm', input: { action: 'clearScreen', args: {} } }), 'tu1')
    await settle()
    abortRunBrowserCalls('run1')
    await settle()
    expect(h.answers).toEqual([])
  })

  it('does not send or answer when Stop arrives while its successful claim is in flight', async () => {
    let release!:()=>void
    h.claimDelay=new Promise<void>(resolve=>{release=resolve})
    const {app,toolDeps}=deps()
    useCopilotBrowserCalls(toolDeps as never).handle(call({name:'messages',input:{op:'send',peer:'@ana',text:'hi'}}),'tu1')
    await settle()
    expect(h.claims).toEqual(['tu1:1'])
    abortRunBrowserCalls('run1')
    release()
    await settle()
    expect(app.messages.send).not.toHaveBeenCalled()
    expect(h.answers).toEqual([])
  })
})
