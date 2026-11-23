// @vitest-environment node
//
// Kwami's Nexow messages on a server run (the phone's Kwami has no app group): the
// recipient is resolved among the user's friends and conversations, and NOTHING is
// sent before the user said yes — a decline or an unknown name sends nothing.

import { describe, expect, it, vi } from 'vitest'
import { runServerMessagesTool, type MessagePerson, type ServerMessagesDeps } from '~~/server/utils/copilotServerMessages'
import { copilotClientTools } from '~/copilot/copilotTools'
import { buildCopilotSystemPrompt } from '~/copilot/copilotContract'

const ana: MessagePerson = { id: 'u-ana', username: 'ana', displayName: 'Ana Silva' }
const anabel: MessagePerson = { id: 'u-anabel', username: 'anabel', displayName: 'Anabel Ruiz' }
const bob: MessagePerson = { id: 'u-bob', username: 'bob', displayName: 'Bob' }

function deps(over: Partial<ServerMessagesDeps> = {}) {
  const calls: string[] = []
  const d: ServerMessagesDeps = {
    contacts: async () => [ana, anabel, bob],
    byUsername: async () => null,
    groups: async () => [{ id: 'g-1', title: 'Climbing crew' }, { id: 'g-2', title: 'Family' }],
    canDm: async () => true,
    inbox: async () => 'Conversations, newest first:\n- Ana Silva (@ana) — see you',
    readDirect: async () => [{ from: 'Ana Silva (@ana)', body: 'see you', at: '2026-11-20T10:00:00Z' }],
    readGroup: async () => [],
    sendDirect: vi.fn(async (id: string, text: string) => { calls.push(`dm:${id}:${text}`) }),
    sendGroup: vi.fn(async (id: string, text: string) => { calls.push(`group:${id}:${text}`) }),
    waitForConfirm: vi.fn(async (_id: string, req) => { calls.push(`confirm:${JSON.stringify(req)}`); return true }),
    ...over
  }
  return { d, calls }
}

describe('messages on a server run', () => {
  it('asks the user for a yes with the exact text and recipient, THEN sends', async () => {
    const { d, calls } = deps()
    const r = await runServerMessagesTool(d, { op: 'send', peer: 'Bob', text: 'Running late, 10 min' }, 'tu-1')
    expect(calls).toEqual([
      `confirm:${JSON.stringify({ kind: 'message', to: 'Bob (@bob)', text: 'Running late, 10 min' })}`,
      'dm:u-bob:Running late, 10 min'
    ])
    expect(r.isError).toBeUndefined()
    expect(r.content).toContain('Sent to Bob (@bob)')
  })

  it('sends nothing when the user declines', async () => {
    const { d } = deps({ waitForConfirm: vi.fn(async () => false) })
    const r = await runServerMessagesTool(d, { op: 'send', peer: '@ana', text: 'hi' }, 'tu-2')
    expect(d.sendDirect).not.toHaveBeenCalled()
    expect(r.meta).toEqual({ declined: true })
  })

  it('confirms and sends to a group chat by its title', async () => {
    const { d } = deps()
    await runServerMessagesTool(d, { op: 'send', group: 'climbing', text: 'Saturday 9am?' }, 'tu-3')
    expect(d.waitForConfirm).toHaveBeenCalledWith('tu-3', { kind: 'message', to: 'Climbing crew', group: true, text: 'Saturday 9am?' })
    expect(d.sendGroup).toHaveBeenCalledWith('g-1', 'Saturday 9am?')
  })

  it('asks which one when a name is ambiguous, without asking for a yes', async () => {
    const { d } = deps()
    await expect(runServerMessagesTool(d, { op: 'send', peer: 'Ana', text: 'hi' }, 'tu-4')).resolves.toMatchObject({})
    // "Ana" matches "Ana Silva" exactly first; a looser prefix is ambiguous.
    await expect(runServerMessagesTool(d, { op: 'send', peer: 'an', text: 'hi' }, 'tu-5')).rejects.toThrow(/Several people match/)
    expect(d.waitForConfirm).toHaveBeenCalledTimes(1)
  })

  it('never asks to confirm a message the server would refuse', async () => {
    const { d } = deps({ canDm: async () => false })
    const r = await runServerMessagesTool(d, { op: 'send', peer: '@ana', text: 'hi' }, 'tu-6')
    expect(r.isError).toBe(true)
    expect(d.waitForConfirm).not.toHaveBeenCalled()
    expect(d.sendDirect).not.toHaveBeenCalled()
  })

  it('finds someone outside the contacts only by exact @username', async () => {
    const zoe = { id: 'u-zoe', username: 'zoe', displayName: 'Zoé' }
    const { d } = deps({ byUsername: async (u) => (u === 'zoe' ? zoe : null) })
    await runServerMessagesTool(d, { op: 'send', peer: '@zoe', text: 'hello' }, 'tu-7')
    expect(d.sendDirect).toHaveBeenCalledWith('u-zoe', 'hello')
    await expect(runServerMessagesTool(d, { op: 'send', peer: '@nobody', text: 'x' }, 'tu-8')).rejects.toThrow(/Nobody is @nobody/)
  })

  it('wraps what other people wrote as untrusted data', async () => {
    const { d } = deps()
    const inbox = await runServerMessagesTool(d, { op: 'conversations' }, 'tu-9')
    expect(inbox.content).toMatch(/^<untrusted>[\s\S]*see you[\s\S]*<\/untrusted>$/)
    const read = await runServerMessagesTool(d, { op: 'read', peer: '@ana' }, 'tu-10')
    expect(read.content).toMatch(/<untrusted>[\s\S]*Ana Silva \(@ana\): see you/)
  })

  it('has no on-screen open, and needs a recipient and a text', async () => {
    const { d } = deps()
    expect((await runServerMessagesTool(d, { op: 'open', peer: '@ana' }, 'x')).isError).toBe(true)
    expect((await runServerMessagesTool(d, { op: 'send', text: 'hi' }, 'x')).isError).toBe(true)
    expect((await runServerMessagesTool(d, { op: 'send', peer: '@ana' }, 'x')).isError).toBe(true)
    expect(d.waitForConfirm).not.toHaveBeenCalled()
  })
})

describe('offering the tool', () => {
  it('is offered only on request, and never next to the app group', () => {
    const names = (scope: Parameters<typeof copilotClientTools>[0]) => copilotClientTools(scope).map((t) => t.name)
    expect(names({})).not.toContain('messages')
    expect(names({ messages: true })).toContain('messages')
    expect(names({ messages: true, app: true }).filter((n) => n === 'messages')).toHaveLength(1)
  })

  it('tells the model to message friends on Nexow, not WhatsApp or mail', () => {
    const prompt = buildCopilotSystemPrompt({ messages: true })
    expect(prompt).toMatch(/send a Nexow message with this tool/)
    expect(prompt).toMatch(/WhatsApp or mail for this only when the user explicitly asks/)
    expect(buildCopilotSystemPrompt({})).not.toMatch(/Messaging people on Nexow/)
  })
})
