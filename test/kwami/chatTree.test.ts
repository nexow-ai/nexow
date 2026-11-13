import { describe, it, expect } from 'vitest'
import { SPINE_STEP, buildChatTree, layoutChatTree, spinePosition } from '~/kwami/chatTree'
import type { CopilotMessage } from '~/copilot/copilotTypes'

const conversation: CopilotMessage[] = [
  { id: 'u1', role: 'user', via: 'voice', parts: [{ type: 'text', text: 'Open the BTC dashboard and build me a funding chart' }], createdAt: 1 },
  {
    id: 'a1',
    role: 'assistant',
    status: 'done',
    createdAt: 2,
    events: [
      { id: 'th', type: 'thinking', text: 'plan' },
      { id: 't1', type: 'tool', useId: 'x', name: 'open_screen', kind: 'app', title: 'app.open', input: { screen: 'BTC' }, status: 'done', resultText: 'opened', startedAt: 3, durationMs: 120 },
      { id: 's1', type: 'search', useId: 'y', query: 'funding rates', status: 'done', results: [{ title: 'Rates', url: 'https://x.io' }], startedAt: 4 },
      { id: 't2', type: 'tool', useId: 'z', name: 'build_dashboard', kind: 'build', title: 'dashboard.build', status: 'running', startedAt: 5 },
      { id: 'txt', type: 'text', text: 'Opened BTC and started the chart.' }
    ]
  },
  { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'thanks' }] },
  { id: 'a2', role: 'assistant', status: 'error', events: [{ id: 'e1', type: 'error', message: 'Out of credits' }] }
]

describe('buildChatTree — the conversation as a spine with branches', () => {
  const nodes = buildChatTree(conversation)

  it('chains the turns into a spine', () => {
    const spine = nodes.filter((n) => n.kind === 'user' || n.kind === 'assistant')
    expect(spine.map((n) => [n.id, n.parentId])).toEqual([['u1', null], ['a1', 'u1'], ['u2', 'a1'], ['a2', 'u2']])
  })

  it('hangs every action, search and error off the answer that took it, in order', () => {
    // (u2 is a1's child too — on the spine.)
    const branches = nodes.filter((n) => n.parentId === 'a1' && n.kind !== 'user')
    expect(branches.map((n) => [n.kind, n.label, n.status])).toEqual([
      ['action', 'app.open', 'done'],
      ['search', 'search: funding rates', 'done'],
      ['action', 'dashboard.build', 'running']
    ])
    expect(branches.every((n) => n.turn === 1 && n.siblings === 3)).toBe(true)
    expect(nodes.find((n) => n.parentId === 'a2')).toMatchObject({ kind: 'error', label: 'Out of credits' })
  })

  it('keeps what each node said or did, and marks spoken turns', () => {
    expect(nodes.find((n) => n.id === 'u1')).toMatchObject({ voice: true, icon: 'i-lucide-mic' })
    expect(nodes.find((n) => n.id === 'a1')!.text).toBe('Opened BTC and started the chart.')
    const open = nodes.find((n) => n.label === 'app.open')!
    expect(open.detail).toMatchObject({ name: 'open_screen', input: '{"screen":"BTC"}', result: 'opened', durationMs: 120 })
  })

  it('skips the reasoning — it is not an action', () => {
    expect(nodes.some((n) => n.id.endsWith(':th'))).toBe(false)
  })

  it('shows a summary turn as one', () => {
    const tree = buildChatTree([{ id: 's', role: 'user', summary: { text: 'Earlier: built 3 widgets', droppedMessages: 9, tokensBefore: 1, tokensAfter: 1, at: 1 } }])
    expect(tree[0]).toMatchObject({ kind: 'summary', label: 'Earlier: built 3 widgets' })
  })
})

describe('layoutChatTree — a tree you can orbit', () => {
  const nodes = buildChatTree(conversation)
  const pos = layoutChatTree(nodes)

  it('puts each turn further down the helix', () => {
    expect(pos.get('u1')).toEqual(spinePosition(0))
    expect(pos.get('a2')!.y).toBeCloseTo(-3 * SPINE_STEP)
  })

  it('fans a turn\'s actions out around it, below it, none on top of another', () => {
    const answer = pos.get('a1')!
    const branches = nodes.filter((n) => n.parentId === 'a1' && n.kind !== 'user').map((n) => pos.get(n.id)!)
    for (const b of branches) {
      expect(b.y).toBeLessThan(answer.y)
      expect(Math.hypot(b.x - answer.x, b.z - answer.z)).toBeGreaterThan(2)
    }
    const keys = new Set(branches.map((b) => `${b.x.toFixed(2)},${b.z.toFixed(2)}`))
    expect(keys.size).toBe(branches.length)
  })

  it('never moves a node when the conversation grows', () => {
    const grown = layoutChatTree(buildChatTree([...conversation, { id: 'u3', role: 'user', parts: [{ type: 'text', text: 'more' }] }]))
    for (const [id, p] of pos) expect(grown.get(id)).toEqual(p)
  })
})
