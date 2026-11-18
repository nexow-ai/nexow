// Kwami's conversation as a TREE — pure, so the 3D live view (components/kwami/LiveView)
// only draws and the shape is tested here.
//
// The spine is the conversation: every turn, in order, each the child of the one before it.
// An assistant turn's ACTIONS hang off it as branches — every tool step (open a panel, build
// a dashboard, place an order…), every web search, every error — in the order they ran, so
// "what Kwami did" reads as a fan of leaves around the answer that did it, not as prose.
//
// Layout: the spine climbs DOWN a slow helix (time is depth), and each turn's actions fan out
// on a ring around it, outward from the helix's axis — a tree you can orbit, not a list
// lying flat. Positions are pure functions of the order, so a live update only ADDS nodes:
// nothing already on screen moves when the next turn arrives.

import type { CopilotEvent, CopilotMessage } from '~/copilot/copilotTypes'
import { copilotKindIcon } from '~/copilot/copilotTypes'

export type ChatNodeKind = 'user' | 'assistant' | 'action' | 'search' | 'error' | 'summary'
export type ChatNodeStatus = 'running' | 'done' | 'error'

export interface ChatTreeNode {
  id: string
  kind: ChatNodeKind
  parentId: string | null
  /** Position on the spine (the turn's index), shared by a turn's actions. */
  turn: number
  /** Order among a turn's actions (0 for spine nodes). */
  index: number
  /** How many actions the turn has (for the fan's spread). */
  siblings: number
  /** A short caption for the label. */
  label: string
  /** The whole thing: what was said, or what the action did. */
  text: string
  status?: ChatNodeStatus
  /** A user turn that was SPOKEN to Kwami. */
  voice?: boolean
  at?: number
  /** UI icon (actions: by tool kind). */
  icon: string
  /** Action detail: the tool's name, its input and its result, as text. */
  detail?: { name?: string; input?: string; result?: string; durationMs?: number }
}

export interface Vec3 { x: number; y: number; z: number }

const LABEL_MAX = 48
const DETAIL_MAX = 1200

function clip(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one
}

function userText(m: CopilotMessage): string {
  return (m.parts ?? [])
    .map((p) => (p.type === 'text' ? p.text : `[${p.attachment?.name ?? 'attachment'}]`))
    .join(' ')
    .trim()
}

function answerText(events: readonly CopilotEvent[]): string {
  return events
    .filter((e): e is Extract<CopilotEvent, { type: 'text' }> => e.type === 'text')
    .map((e) => e.text)
    .join('\n')
    .trim()
}

function json(value: unknown): string | undefined {
  if (value === undefined) return undefined
  try {
    return clip(JSON.stringify(value), DETAIL_MAX)
  } catch {
    return undefined
  }
}

/** The branches an assistant turn grows: its tool steps, searches and errors, in order. */
function actionsOf(m: CopilotMessage): Array<Omit<ChatTreeNode, 'parentId' | 'turn' | 'index' | 'siblings'>> {
  const out: Array<Omit<ChatTreeNode, 'parentId' | 'turn' | 'index' | 'siblings'>> = []
  for (const e of m.events ?? []) {
    if (e.type === 'tool') {
      out.push({
        id: `${m.id}:${e.id}`,
        kind: 'action',
        label: clip(e.title || e.name, LABEL_MAX),
        text: clip(e.resultText ?? '', DETAIL_MAX),
        status: e.status,
        at: e.startedAt,
        icon: copilotKindIcon(e.kind),
        detail: { name: e.name, input: json(e.input), result: e.resultText ? clip(e.resultText, DETAIL_MAX) : undefined, durationMs: e.durationMs }
      })
    } else if (e.type === 'search') {
      out.push({
        id: `${m.id}:${e.id}`,
        kind: 'search',
        label: clip(e.query ? `search: ${e.query}` : 'search', LABEL_MAX),
        text: (e.results ?? []).map((r) => `${r.title} — ${r.url}`).join('\n') || (e.error ?? ''),
        status: e.status,
        at: e.startedAt,
        icon: 'i-lucide-globe'
      })
    } else if (e.type === 'error') {
      out.push({
        id: `${m.id}:${e.id}`,
        kind: 'error',
        label: clip(e.message, LABEL_MAX),
        text: e.message,
        status: 'error',
        icon: 'i-lucide-triangle-alert'
      })
    }
  }
  return out
}

/** The conversation as nodes: the spine of turns, each answer's actions branching off it. */
export function buildChatTree(messages: readonly CopilotMessage[]): ChatTreeNode[] {
  const nodes: ChatTreeNode[] = []
  let previous: string | null = null
  messages.forEach((m, turn) => {
    if (m.role === 'user') {
      const summary = m.summary
      const text = summary ? summary.text : userText(m)
      nodes.push({
        id: m.id,
        kind: summary ? 'summary' : 'user',
        parentId: previous,
        turn,
        index: 0,
        siblings: 0,
        label: clip(text || '…', LABEL_MAX),
        text,
        ...(m.via === 'voice' ? { voice: true } : {}),
        at: m.createdAt,
        icon: summary ? 'i-lucide-archive' : m.via === 'voice' ? 'i-lucide-mic' : 'i-lucide-user'
      })
      previous = m.id
      return
    }
    const answer = answerText(m.events ?? [])
    const actions = actionsOf(m)
    nodes.push({
      id: m.id,
      kind: 'assistant',
      parentId: previous,
      turn,
      index: 0,
      siblings: actions.length,
      label: clip(answer || (m.status === 'running' ? '…' : ''), LABEL_MAX),
      text: answer,
      status: m.status,
      at: m.createdAt,
      icon: 'i-lucide-sparkles'
    })
    actions.forEach((a, index) => {
      nodes.push({ ...a, parentId: m.id, turn, index, siblings: actions.length })
    })
    previous = m.id
  })
  return nodes
}

// ---- Layout -----------------------------------------------------------------------------

/** Vertical distance between turns on the spine. */
export const SPINE_STEP = 2.4
/** The helix the spine climbs down, and how far it turns per turn. */
const SPINE_RADIUS = 1.6
const SPINE_TWIST = 0.62
/** The ring a turn's actions sit on, and how far apart they spread. */
const BRANCH_RADIUS = 2.6
const BRANCH_SPREAD = 0.55
const BRANCH_DROP = 0.45

/** Where the spine is at `turn`. */
export function spinePosition(turn: number): Vec3 {
  const a = turn * SPINE_TWIST
  return { x: Math.cos(a) * SPINE_RADIUS, y: -turn * SPINE_STEP, z: Math.sin(a) * SPINE_RADIUS }
}

/** Where every node sits. Pure in the order: adding a turn never moves an earlier node. */
export function layoutChatTree(nodes: readonly ChatTreeNode[]): Map<string, Vec3> {
  const out = new Map<string, Vec3>()
  for (const n of nodes) {
    const spine = spinePosition(n.turn)
    if (n.kind === 'user' || n.kind === 'assistant' || n.kind === 'summary') {
      out.set(n.id, spine)
      continue
    }
    // Fan the actions out on a ring around their answer, centred on the direction pointing
    // AWAY from the helix's axis, so branches never cross back over the spine.
    const outward = n.turn * SPINE_TWIST
    const a = outward + (n.index - (n.siblings - 1) / 2) * BRANCH_SPREAD
    // More than a ring's worth of actions climb down a little, so they don't stack.
    const lap = Math.floor((n.index * BRANCH_SPREAD) / (Math.PI * 2))
    out.set(n.id, {
      x: spine.x + Math.cos(a) * (BRANCH_RADIUS + lap * 0.9),
      y: spine.y - BRANCH_DROP - lap * 0.5,
      z: spine.z + Math.sin(a) * (BRANCH_RADIUS + lap * 0.9)
    })
  }
  return out
}

// ---- Exchanges (groups) -----------------------------------------------------------------
//
// The live view folds each EXCHANGE — a user turn, the answer to it and every action that
// answer took — into one node, so a long conversation reads as a short chain you can open one
// link at a time. Groups are a VIEW over the tree: they add nothing to `buildChatTree` /
// `layoutChatTree`, and a group sits at the spine position of its FIRST turn, so a live
// update (the answer arriving, an action streaming in) never moves it.

export interface ChatGroup {
  id: string
  /** A normal back-and-forth, or a compacted-history summary standing alone. */
  kind: 'exchange' | 'summary'
  /** The spine turn the group is anchored at (its first). */
  turn: number
  userId?: string
  assistantId?: string
  /** Every node folded in, spine first then actions, in order. */
  nodeIds: string[]
  actionIds: string[]
  counts: { action: number; search: number; error: number }
  status: ChatNodeStatus
  voice: boolean
  at?: number
  durationMs: number
  /** What was asked (or the summary). */
  label: string
  /** The start of the answer. */
  preview: string
}

const PREVIEW_MAX = 240

/** One group per exchange. Pure in the order: a group never changes its id or anchor. */
export function groupChatTree(nodes: readonly ChatTreeNode[]): ChatGroup[] {
  const groups: ChatGroup[] = []
  let open: ChatGroup | null = null
  const byAssistant = new Map<string, ChatGroup>()

  const start = (n: ChatTreeNode): ChatGroup => {
    const g: ChatGroup = {
      id: `g:${n.id}`,
      kind: n.kind === 'summary' ? 'summary' : 'exchange',
      turn: n.turn,
      nodeIds: [n.id],
      actionIds: [],
      counts: { action: 0, search: 0, error: 0 },
      status: 'done',
      voice: false,
      durationMs: 0,
      label: '',
      preview: ''
    }
    groups.push(g)
    return g
  }

  for (const n of nodes) {
    if (n.kind === 'user' || n.kind === 'summary') {
      open = start(n)
      open.label = n.label
      if (n.kind === 'user') open.userId = n.id
      if (n.voice) open.voice = true
      open.at = n.at
      if (n.kind === 'summary') open.preview = clip(n.text, PREVIEW_MAX)
    } else if (n.kind === 'assistant') {
      // An answer joins the exchange that asked it; one with no question stands alone.
      const g: ChatGroup = open && !open.assistantId && open.kind === 'exchange' && open.userId ? open : start(n)
      if (g !== open) g.at = n.at
      g.assistantId = n.id
      if (g.nodeIds[0] !== n.id) g.nodeIds.push(n.id)
      g.preview = clip(n.text, PREVIEW_MAX)
      if (!g.label) g.label = n.label
      if (n.status === 'running') g.status = 'running'
      else if (n.status === 'error') g.status = 'error'
      byAssistant.set(n.id, g)
      open = g
    } else {
      const g = n.parentId ? byAssistant.get(n.parentId) : undefined
      if (!g) continue
      g.nodeIds.push(n.id)
      g.actionIds.push(n.id)
      g.counts[n.kind === 'search' ? 'search' : n.kind === 'error' ? 'error' : 'action']++
      g.durationMs += n.detail?.durationMs ?? 0
      if (n.status === 'error' || n.kind === 'error') g.status = 'error'
      else if (n.status === 'running' && g.status !== 'error') g.status = 'running'
    }
  }
  return groups
}

/** Where a collapsed group sits: the spine position of its first turn. */
export function groupAnchor(g: Pick<ChatGroup, 'turn'>): Vec3 {
  return spinePosition(g.turn)
}

/** How far one pixel of wheel travels, in exchanges. */
export const SCROLL_PER_PX = 1 / 220

/** A wheel delta in pixels, whatever unit the device reports it in. */
export function wheelPixels(e: { deltaY: number; deltaMode?: number }): number {
  if (e.deltaMode === 1) return e.deltaY * 16
  if (e.deltaMode === 2) return e.deltaY * 400
  return e.deltaY
}

export function clampScroll(scroll: number, count: number): number {
  return Math.min(Math.max(0, count - 1), Math.max(0, scroll))
}

/**
 * The point the camera aims at for a fractional position `scroll` along the exchanges
 * (0 = the first, count-1 = the newest). Linear between neighbouring anchors, so travelling
 * slides the camera down the helix — the view angle and distance are not touched here.
 */
export function travelAim(scroll: number, groups: readonly Pick<ChatGroup, 'turn'>[]): Vec3 | null {
  if (!groups.length) return null
  const s = clampScroll(scroll, groups.length)
  const i = Math.floor(s)
  const a = groupAnchor(groups[i]!)
  const b = groupAnchor(groups[Math.min(groups.length - 1, i + 1)]!)
  const f = s - i
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f }
}
