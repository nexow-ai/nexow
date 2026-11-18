import { describe, it, expect } from 'vitest'
import { SPINE_STEP, buildChatTree, clampScroll, groupAnchor, groupChatTree, layoutChatTree, spinePosition, travelAim, wheelPixels } from '~/kwami/chatTree'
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

describe('groupChatTree — one node per exchange', () => {
  const nodes = buildChatTree(conversation)
  const groups = groupChatTree(nodes)

  it('folds a question, its answer and every action into one group', () => {
    expect(groups.map((g) => g.id)).toEqual(['g:u1', 'g:u2'])
    expect(groups[0]).toMatchObject({ userId: 'u1', assistantId: 'a1', voice: true, label: 'Open the BTC dashboard and build me a funding c…', preview: 'Opened BTC and started the chart.' })
    expect(groups[0]!.nodeIds).toEqual(['u1', 'a1', 'a1:t1', 'a1:s1', 'a1:t2'])
    expect(groups[0]!.counts).toEqual({ action: 2, search: 1, error: 0 })
    expect(groups[0]!.durationMs).toBe(120)
  })

  it('rolls the status up: error beats running beats done', () => {
    expect(groups[0]!.status).toBe('running')
    expect(groups[1]!.status).toBe('error')
    expect(groups[1]!.counts.error).toBe(1)
  })

  it('keeps summaries and unanswered / unasked turns as their own groups', () => {
    const g = groupChatTree(buildChatTree([
      { id: 's', role: 'user', summary: { text: 'Earlier', droppedMessages: 1, tokensBefore: 1, tokensAfter: 1, at: 1 } },
      { id: 'a', role: 'assistant', status: 'done', events: [{ id: 'x', type: 'text', text: 'hi' }] },
      { id: 'u', role: 'user', parts: [{ type: 'text', text: 'q' }] }
    ]))
    expect(g.map((x) => [x.id, x.kind, x.assistantId ?? null])).toEqual([['g:s', 'summary', null], ['g:a', 'exchange', 'a'], ['g:u', 'exchange', null]])
  })

  it('never moves a group when the conversation grows', () => {
    const grown = groupChatTree(buildChatTree([...conversation, { id: 'u3', role: 'user', parts: [{ type: 'text', text: 'more' }] }]))
    groups.forEach((g, i) => expect(groupAnchor(grown[i]!)).toEqual(groupAnchor(g)))
  })
})

describe('travelAim — scrolling slides the camera down the helix', () => {
  const groups = groupChatTree(buildChatTree(conversation))
  it('lands on an anchor at whole positions and blends between them', () => {
    expect(travelAim(0, groups)).toEqual(groupAnchor(groups[0]!))
    expect(travelAim(1, groups)).toEqual(groupAnchor(groups[1]!))
    const mid = travelAim(0.5, groups)!
    expect(mid.y).toBeCloseTo((groupAnchor(groups[0]!).y + groupAnchor(groups[1]!).y) / 2)
  })
  it('clamps, and has nothing to aim at when empty', () => {
    expect(travelAim(99, groups)).toEqual(groupAnchor(groups[1]!))
    expect(travelAim(-3, groups)).toEqual(groupAnchor(groups[0]!))
    expect(travelAim(0, [])).toBeNull()
  })
  it('reads wheel deltas in pixels whatever the unit', () => {
    expect(wheelPixels({ deltaY: 3, deltaMode: 1 })).toBe(48)
    expect(wheelPixels({ deltaY: 10 })).toBe(10)
    expect(clampScroll(5, 3)).toBe(2)
  })
})
