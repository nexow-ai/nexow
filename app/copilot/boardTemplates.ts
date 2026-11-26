// Board templates for `canvas_elements op:"template"`: a mind map, kanban, timeline,
// SWOT, 2×2 matrix, org chart or research board from a few fields. Each one is a pure
// expansion into the plain ops the planner already runs (add / diagram), laid out from
// an origin the planner picks (empty space right of what's on the board). Geometry is
// canvas fractions; a template may run past one viewport — the board scrolls and zooms.

export const BOARD_TEMPLATES = ['mindmap', 'kanban', 'timeline', 'swot', 'matrix2x2', 'org_chart', 'research_board'] as const
export type BoardTemplate = (typeof BOARD_TEMPLATES)[number]

type Op = Record<string, unknown>
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown, max = 400) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const strs = (v: unknown, max = 40) => (Array.isArray(v) ? v.map((x) => str(x)).filter(Boolean).slice(0, max) : [])

const NOTE = ['#fef08a', '#fed7aa', '#fbcfe8', '#bbf7d0', '#bfdbfe', '#e9d5ff'] as const
const FRAME = { title: 0.05 }

/** A nested outline (`"label"` or `{label, children}`) as diagram nodes + edges. */
function outline(items: unknown, rootLabel: string) {
  const nodes: Array<{ ref: string, label: string, shape?: string, color?: string }> = []
  const edges: Array<{ from: string, to: string }> = []
  let n = 0
  const walk = (list: unknown, parent: string, depth: number) => {
    if (!Array.isArray(list)) return
    for (const it of list) {
      if (nodes.length >= 80) return
      const label = typeof it === 'string' ? str(it, 200) : isObj(it) ? str(it.label, 200) : ''
      if (!label) continue
      const ref = `t${++n}`
      nodes.push({ ref, label, shape: depth === 1 ? 'rect' : 'note', ...(depth === 1 ? {} : { color: NOTE[(n % NOTE.length)] }) })
      edges.push({ from: parent, to: ref })
      if (isObj(it)) walk(it.children, ref, depth + 1)
    }
  }
  nodes.push({ ref: 'root', label: rootLabel, shape: 'ellipse' })
  walk(items, 'root', 1)
  return { nodes, edges }
}

/** The ops for `name` at `origin`, or a reason it can't be built. */
export function expandTemplate(input: Record<string, unknown>, origin: { x: number, y: number }): { ops: Op[] } | { error: string } {
  const name = input.name as BoardTemplate
  const title = str(input.title, 120)
  const { x, y } = origin

  switch (name) {
    case 'mindmap':
    case 'org_chart': {
      const { nodes, edges } = outline(input.items, title || (name === 'mindmap' ? 'Topic' : 'Organisation'))
      if (nodes.length < 2) return { error: `${name} needs items: ["idea", {label, children:[…]}].` }
      return {
        ops: [{
          op: 'diagram', nodes, edges,
          layout: name === 'mindmap' ? 'radial' : 'tree',
          direction: 'down',
          route: name === 'org_chart' ? 'elbow' : 'curve',
          origin: { x, y }
        }]
      }
    }

    case 'kanban': {
      const cols = (Array.isArray(input.columns) ? input.columns : []).filter(isObj).slice(0, 8)
      if (!cols.length) return { error: 'kanban needs columns: [{title, cards:["…"]}].' }
      const cw = 0.22, gap = 0.02, cardH = 0.12
      const tallest = Math.max(1, ...cols.map((c) => strs(c.cards, 20).length))
      const h = FRAME.title + 0.02 + tallest * (cardH + 0.015) + 0.02
      const ops: Op[] = []
      if (title) ops.push({ op: 'add', kind: 'text', content: title, x, y, w: cols.length * (cw + gap), h: 0.06, fontSize: 24 })
      const top = title ? y + 0.08 : y
      cols.forEach((c, i) => {
        const fx = x + i * (cw + gap)
        ops.push({ op: 'add', kind: 'frame', content: str(c.title, 80) || `Column ${i + 1}`, x: fx, y: top, w: cw, h })
        strs(c.cards, 20).forEach((card, k) => {
          ops.push({ op: 'add', kind: 'note', content: card, color: NOTE[i % NOTE.length], x: fx + 0.01, y: top + FRAME.title + 0.02 + k * (cardH + 0.015), w: cw - 0.02, h: cardH, fontSize: 14 })
        })
      })
      return { ops }
    }

    case 'timeline': {
      const items = (Array.isArray(input.items) ? input.items : []).slice(0, 24)
        .map((it) => (typeof it === 'string' ? { label: str(it, 200), date: '' } : isObj(it) ? { label: str(it.label, 200), date: str(it.date, 40) } : null))
        .filter((it): it is { label: string, date: string } => !!it && !!it.label)
      if (items.length < 2) return { error: 'timeline needs items: [{label, date?}, …] (two or more).' }
      const step = 0.2, w = 0.17, h = 0.12
      const ops: Op[] = []
      if (title) ops.push({ op: 'add', kind: 'text', content: title, x, y, w: items.length * step, h: 0.06, fontSize: 24 })
      const lineY = y + (title ? 0.08 : 0) + h + 0.06
      items.forEach((it, i) => {
        const up = i % 2 === 0
        ops.push({
          op: 'add', kind: 'note', ref: `t${i}`, color: NOTE[i % NOTE.length], fontSize: 14,
          content: it.date ? `${it.date}\n${it.label}` : it.label,
          x: x + i * step, y: up ? lineY - h - 0.04 : lineY + 0.04, w, h
        })
      })
      for (let i = 1; i < items.length; i++) ops.push({ op: 'connect', from: `t${i - 1}`, to: `t${i}`, route: 'curve' })
      return { ops }
    }

    case 'swot': {
      const q = [
        ['Strengths', input.strengths, '#22c55e'],
        ['Weaknesses', input.weaknesses, '#ef4444'],
        ['Opportunities', input.opportunities, '#3b82f6'],
        ['Threats', input.threats, '#f97316']
      ] as const
      if (q.every(([, v]) => !strs(v).length)) return { error: 'swot needs strengths, weaknesses, opportunities and/or threats: ["…"].' }
      return { ops: quadrants(x, y, title, q.map(([label, v, color]) => ({ label, items: strs(v), color }))) }
    }

    case 'matrix2x2': {
      const labels = strs(input.quadrants, 4)
      const ops = quadrants(x, y, title, [0, 1, 2, 3].map((i) => ({ label: labels[i] ?? '', items: [] as string[], color: '' })))
      const top = y + (title ? 0.08 : 0)
      const size = { w: 0.8, h: 0.8 }
      const xa = strs(input.x_axis, 2)
      const ya = strs(input.y_axis, 2)
      if (xa.length) ops.push({ op: 'add', kind: 'text', content: `${xa[0] ?? ''}  →  ${xa[1] ?? ''}`, x, y: top + size.h + 0.01, w: size.w, h: 0.05, fontSize: 13 })
      if (ya.length) ops.push({ op: 'add', kind: 'text', content: `↑ ${ya[1] ?? ''}\n\n↓ ${ya[0] ?? ''}`, x: x + size.w + 0.01, y: top, w: 0.12, h: 0.2, fontSize: 13 })
      // Items placed by their own 0..1 coordinates inside the matrix (x right, y up).
      for (const it of (Array.isArray(input.items) ? input.items : []).filter(isObj).slice(0, 30)) {
        const label = str(it.label, 120)
        const ix = typeof it.x === 'number' ? Math.min(1, Math.max(0, it.x)) : 0.5
        const iy = typeof it.y === 'number' ? Math.min(1, Math.max(0, it.y)) : 0.5
        if (label) ops.push({ op: 'add', kind: 'note', content: label, fontSize: 13, w: 0.11, h: 0.08, x: x + ix * (size.w - 0.11), y: top + (1 - iy) * (size.h - 0.08) })
      }
      return { ops }
    }

    case 'research_board': {
      const summary = str(input.summary, 20000)
      const sources = (Array.isArray(input.sources) ? input.sources : []).filter(isObj).slice(0, 16)
      const findings = strs(input.findings, 16)
      const questions = strs(input.questions, 16)
      const chart = str(input.chart, 8000)
      if (!summary && !sources.length && !findings.length) return { error: 'research_board needs a summary (markdown), sources [{title,url,note?}] and/or findings ["…"].' }
      const ops: Op[] = []
      const inner = { x: x + 0.02, y: y + FRAME.title + 0.03 }
      // Left column: the write-up, then open questions. Middle: findings, then a chart.
      // Right: one link card per source.
      const docH = 0.9
      ops.push({ op: 'add', kind: 'doc', content: summary || `# ${title || 'Research'}`, x: inner.x, y: inner.y, w: 0.42, h: docH })
      let leftBottom = inner.y + docH
      if (questions.length) {
        ops.push({ op: 'add', kind: 'checklist', content: questions.map((q) => `- [ ] ${q}`).join('\n'), x: inner.x, y: leftBottom + 0.03, w: 0.42, h: Math.min(0.5, 0.08 + questions.length * 0.045) })
        leftBottom += 0.03 + Math.min(0.5, 0.08 + questions.length * 0.045)
      }
      const midX = inner.x + 0.45
      const cols = 2, fw = 0.19, fh = 0.15
      findings.forEach((f, i) => {
        ops.push({ op: 'add', kind: 'note', content: f, color: NOTE[i % NOTE.length], fontSize: 14, x: midX + (i % cols) * (fw + 0.015), y: inner.y + Math.floor(i / cols) * (fh + 0.015), w: fw, h: fh })
      })
      let midBottom = inner.y + Math.ceil(findings.length / cols) * (fh + 0.015)
      if (chart) {
        ops.push({ op: 'add', kind: 'mermaid', content: chart, x: midX, y: midBottom + 0.02, w: 0.395, h: 0.45 })
        midBottom += 0.47
      }
      const rightX = midX + 0.42
      sources.forEach((src, i) => {
        const t = str(src.title, 160)
        const note = str(src.note, 300)
        ops.push({ op: 'add', kind: 'link', src: str(src.url, 2048), content: note ? `${t}\n${note}` : t, x: rightX, y: inner.y + i * 0.125, w: 0.26, h: 0.11, fontSize: 13 })
      })
      const rightBottom = inner.y + sources.length * 0.125
      const w = (sources.length ? rightX + 0.26 : findings.length || chart ? midX + 0.4 : inner.x + 0.42) - x + 0.02
      const h = Math.max(leftBottom, midBottom, rightBottom) - y + 0.03
      // The frame goes first so it paints under its contents.
      ops.unshift({ op: 'add', kind: 'frame', content: title || 'Research', x, y, w, h })
      return { ops }
    }

    default:
      return { error: `Unknown template "${String(input.name)}". Templates: ${BOARD_TEMPLATES.join(', ')}.` }
  }
}

/** Four titled frames in a 2×2, each with its items as a bullet list. */
function quadrants(x: number, y: number, title: string, qs: Array<{ label: string, items: string[], color: string }>): Op[] {
  const ops: Op[] = []
  const top = y + (title ? 0.08 : 0)
  const w = 0.39, h = 0.39, gap = 0.02
  if (title) ops.push({ op: 'add', kind: 'text', content: title, x, y, w: 2 * w + gap, h: 0.06, fontSize: 24 })
  qs.forEach((q, i) => {
    const fx = x + (i % 2) * (w + gap)
    const fy = top + Math.floor(i / 2) * (h + gap)
    ops.push({ op: 'add', kind: 'frame', content: q.label, x: fx, y: fy, w, h, ...(q.color ? { color: q.color } : {}) })
    if (q.items.length) {
      ops.push({ op: 'add', kind: 'text', content: q.items.map((s) => `• ${s}`).join('\n'), x: fx + 0.015, y: fy + FRAME.title + 0.01, w: w - 0.03, h: h - FRAME.title - 0.025, fontSize: 14 })
    }
  })
  return ops
}
