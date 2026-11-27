// Board templates for `canvas_elements op:"template"`: a mind map, kanban, timeline,
// SWOT, 2×2 matrix, org chart or research board from a few fields. Each one is a pure
// expansion into the plain ops the planner already runs (add / diagram), laid out from
// an origin the planner picks (empty space right of what's on the board). Geometry is
// canvas fractions; a template may run past one viewport — the board scrolls and zooms.

export const BOARD_TEMPLATES = [
  'mindmap', 'kanban', 'timeline', 'swot', 'matrix2x2', 'org_chart', 'research_board',
  'flowchart', 'swimlane', 'retro', 'fishbone', 'customer_journey'
] as const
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
          origin: { x, y }
        }]
      }
    }

    case 'kanban': {
      const cols = (Array.isArray(input.columns) ? input.columns : []).filter(isObj).slice(0, 8)
      if (!cols.length) return { error: 'kanban needs columns: [{title, cards:["…"]}].' }
      return { ops: columns(x, y, title, cols.map((c, i) => ({ title: str(c.title, 80) || `Column ${i + 1}`, cards: strs(c.cards, 20), color: NOTE[i % NOTE.length]! }))) }
    }

    case 'retro': {
      const cols = [
        { title: 'Went well', cards: strs(input.went_well, 20), color: '#bbf7d0' },
        { title: 'To improve', cards: strs(input.to_improve, 20), color: '#fbcfe8' },
        { title: 'Actions', cards: strs(input.actions, 20), color: '#bfdbfe' }
      ]
      return { ops: columns(x, y, title || 'Retrospective', cols) }
    }

    case 'flowchart': {
      // Steps run in order; a step with `next` goes where it says instead ([] = stops).
      const steps: Array<{ ref: string, label: string, shape?: string, next?: unknown }> = []
      ;(Array.isArray(input.steps) ? input.steps : []).slice(0, 60).forEach((it, i) => {
        const s = typeof it === 'string' ? { ref: `s${i}`, label: str(it, 200) } : isObj(it) ? { ref: str(it.id, 40) || `s${i}`, label: str(it.label, 200), shape: str(it.shape, 20), next: it.next } : null
        if (s?.label) steps.push(s)
      })
      if (steps.length < 2) return { error: 'flowchart needs steps: ["Start", "Do X", {label:"OK?", next:[{to:"…", label:"yes"}, …]}, …, "End"] (two or more).' }
      const find = (k: string) => steps.find((s) => s.ref === k) ?? steps.find((s) => s.label.toLowerCase() === k.toLowerCase())
      const nodes = steps.map((s, i) => ({
        ref: s.ref,
        label: s.label,
        shape: s.shape || (i === 0 || i === steps.length - 1 ? 'ellipse' : s.label.endsWith('?') ? 'diamond' : 'rect')
      }))
      const edges: Array<{ from: string, to: string, label?: string }> = []
      steps.forEach((s, i) => {
        if (s.next === undefined) {
          if (steps[i + 1]) edges.push({ from: s.ref, to: steps[i + 1]!.ref })
          return
        }
        for (const n of Array.isArray(s.next) ? s.next : [s.next]) {
          const to = find(typeof n === 'string' ? n : isObj(n) ? str(n.to, 200) : '')
          const label = isObj(n) ? str(n.label, 60) : ''
          if (to) edges.push({ from: s.ref, to: to.ref, ...(label ? { label } : {}) })
        }
      })
      return { ops: [{ op: 'diagram', nodes, edges, layout: 'flow', direction: input.direction === 'right' ? 'right' : 'down', ...(title ? { frame: title } : {}), origin: { x, y } }] }
    }

    case 'swimlane': {
      const lanes = strs(input.lanes, 8)
      const steps = (Array.isArray(input.steps) ? input.steps : []).filter(isObj).slice(0, 24)
        .map((s) => ({ lane: lanes.indexOf(str(s.lane, 80)), label: str(s.label, 160) }))
        .filter((s) => s.lane >= 0 && s.label)
      if (!lanes.length || !steps.length) return { error: 'swimlane needs lanes:["Customer", …] and steps:[{lane, label}, …] in order.' }
      const laneH = 0.22, sw = 0.15, gap = 0.035
      const top = title ? y + 0.08 : y
      const w = 0.03 + steps.length * (sw + gap)
      const ops: Op[] = []
      if (title) ops.push({ op: 'add', kind: 'text', content: title, x, y, w, h: 0.06, fontSize: 24 })
      lanes.forEach((lane, i) => ops.push({ op: 'add', kind: 'frame', content: lane, x, y: top + i * laneH, w, h: laneH }))
      steps.forEach((s, i) => ops.push({
        op: 'add', kind: 'rect', ref: `w${i}`, content: s.label, fontSize: 13, filled: true,
        x: x + 0.03 + i * (sw + gap), y: top + s.lane * laneH + FRAME.title + 0.03, w: sw, h: 0.11
      }))
      for (let i = 1; i < steps.length; i++) ops.push({ op: 'connect', from: `w${i - 1}`, to: `w${i}` })
      return { ops }
    }

    case 'fishbone': {
      const problem = str(input.problem, 200) || title
      const causes = (Array.isArray(input.causes) ? input.causes : []).filter(isObj).slice(0, 8)
        .map((c) => ({ category: str(c.category, 80), items: strs(c.items, 8) }))
        .filter((c) => c.category)
      if (!problem || !causes.length) return { error: 'fishbone needs problem and causes:[{category, items:[…]}].' }
      const cs = 0.24, top = title ? y + 0.08 : y
      const spineY = top + 0.34
      const cols = Math.ceil(causes.length / 2)
      const ops: Op[] = []
      if (title) ops.push({ op: 'add', kind: 'text', content: title, x, y, w: cols * cs + 0.2, h: 0.06, fontSize: 24 })
      const headX = x + 0.02 + cols * cs
      ops.push({ op: 'add', kind: 'rect', ref: 'head', content: problem, color: '#ef4444', filled: true, fontSize: 15, x: headX, y: spineY - 0.07, w: 0.18, h: 0.14 })
      ops.push({ op: 'connect', from: { x, y: spineY }, to: 'head', toSide: 'l', route: 'straight', thickness: 3 })
      causes.forEach((c, i) => {
        const above = i % 2 === 0
        const cx = x + 0.02 + Math.floor(i / 2) * cs
        const by = above ? spineY - 0.32 : spineY + 0.25
        ops.push({ op: 'add', kind: 'rect', ref: `c${i}`, content: c.category, filled: true, fontSize: 14, x: cx, y: by, w: 0.17, h: 0.07 })
        ops.push({ op: 'connect', kind: 'line', from: `c${i}`, fromSide: above ? 'b' : 't', to: { x: cx + 0.085, y: spineY }, route: 'straight', thickness: 2 })
        if (c.items.length) {
          ops.push({ op: 'add', kind: 'text', content: c.items.map((s) => `• ${s}`).join('\n'), fontSize: 12, x: cx + 0.095, y: above ? by + 0.08 : spineY + 0.02, w: 0.14, h: 0.22 })
        }
      })
      return { ops }
    }

    case 'customer_journey': {
      const stages = (Array.isArray(input.stages) ? input.stages : []).filter(isObj).slice(0, 8)
      if (!stages.length) return { error: 'customer_journey needs stages:[{name, actions?, thoughts?, pains?, opportunities?}].' }
      const ROWS = [
        ['actions', 'Actions', '#bfdbfe'],
        ['thoughts', 'Thinking', '#fef08a'],
        ['pains', 'Pain points', '#fbcfe8'],
        ['opportunities', 'Opportunities', '#bbf7d0']
      ] as const
      const rows = ROWS.filter(([k]) => stages.some((s) => strs(s[k], 10).length))
      const labelW = 0.13, sw = 0.2, gap = 0.015, rowH = 0.17
      const top = title ? y + 0.08 : y
      const ops: Op[] = []
      if (title) ops.push({ op: 'add', kind: 'text', content: title, x, y, w: labelW + stages.length * (sw + gap), h: 0.06, fontSize: 24 })
      const frameH = FRAME.title + 0.02 + rows.length * (rowH + gap)
      rows.forEach(([, label], r) => ops.push({ op: 'add', kind: 'text', content: label, fontSize: 14, x, y: top + FRAME.title + 0.02 + r * (rowH + gap), w: labelW - 0.01, h: 0.05 }))
      stages.forEach((st, i) => {
        const fx = x + labelW + i * (sw + gap)
        ops.push({ op: 'add', kind: 'frame', ref: `j${i}`, content: str(st.name, 80) || `Stage ${i + 1}`, x: fx, y: top, w: sw, h: frameH })
        rows.forEach(([k, , color], r) => {
          const items = strs(st[k], 10)
          if (items.length) ops.push({ op: 'add', kind: 'note', color, fontSize: 12, content: items.map((s) => `• ${s}`).join('\n'), x: fx + 0.008, y: top + FRAME.title + 0.02 + r * (rowH + gap), w: sw - 0.016, h: rowH })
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
      for (let i = 1; i < items.length; i++) ops.push({ op: 'connect', from: `t${i - 1}`, to: `t${i}` })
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

/** Titled frames side by side, each with its cards as notes stacked down it. */
function columns(x: number, y: number, title: string, cols: Array<{ title: string, cards: string[], color: string }>): Op[] {
  const cw = 0.22, gap = 0.02, cardH = 0.12
  const tallest = Math.max(1, ...cols.map((c) => c.cards.length))
  const h = FRAME.title + 0.02 + tallest * (cardH + 0.015) + 0.02
  const ops: Op[] = []
  if (title) ops.push({ op: 'add', kind: 'text', content: title, x, y, w: cols.length * (cw + gap), h: 0.06, fontSize: 24 })
  const top = title ? y + 0.08 : y
  cols.forEach((c, i) => {
    const fx = x + i * (cw + gap)
    ops.push({ op: 'add', kind: 'frame', content: c.title, x: fx, y: top, w: cw, h })
    c.cards.forEach((card, k) => {
      ops.push({ op: 'add', kind: 'note', content: card, color: c.color, x: fx + 0.01, y: top + FRAME.title + 0.02 + k * (cardH + 0.015), w: cw - 0.02, h: cardH, fontSize: 14 })
    })
  })
  return ops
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
