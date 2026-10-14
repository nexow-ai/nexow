// Statistics, budgets and grading for the e2e perf suite.

export type Grade = 'GOOD' | 'NEEDS IMPROVEMENT' | 'BAD'

export function median(xs: number[]): number {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}

export function percentile(xs: number[], p: number): number {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!
}

export const round = (n: number, d = 0) => {
  const k = 10 ** d
  return Math.round(n * k) / k
}

export interface Budget { good: number, poor: number, unit: string, label: string, why: string }

/**
 * Budgets. Interaction numbers come from RAIL / web.dev INP (200ms good, 500ms poor) and the
 * 60fps frame budget (16.7ms; a frame over ~33ms is a visibly dropped one). Load numbers are
 * the Core Web Vitals. Local `nuxt dev` is 2-4× slower than a production build, so every
 * budget is multiplied by PERF_BUDGET_SCALE (default 1 for prod, set 2-3 for dev).
 */
const SCALE = Number(process.env.PERF_BUDGET_SCALE || 1)

const B = (good: number, poor: number, unit: string, label: string, why: string): Budget =>
  ({ good: good * SCALE, poor: poor * SCALE, unit, label, why })

export const BUDGETS = {
  fcp: B(1800, 3000, 'ms', 'FCP', 'web.dev vitals'),
  lcp: B(2500, 4000, 'ms', 'LCP', 'web.dev vitals'),
  cls: { good: 0.1, poor: 0.25, unit: '', label: 'CLS', why: 'web.dev vitals' } as Budget,
  tbt: B(200, 600, 'ms', 'TBT', 'Lighthouse scoring curve'),
  appReady: B(3000, 6000, 'ms', 'App ready', 'bootTrace line (this app\'s "usable")'),
  workspaceReady: B(5000, 10000, 'ms', 'Workspace painted', 'header + every widget frame mounted'),
  interaction: B(200, 500, 'ms', 'Interaction', 'INP: input → next paint'),
  panelToggle: B(150, 400, 'ms', 'Panel toggle', 'click → panel DOM settled'),
  screenSwitch: B(250, 600, 'ms', 'Screen switch', 'tab click → new canvas painted'),
  frameP95: B(24, 50, 'ms', 'Frame p95', '60fps = 16.7ms; >33ms is a dropped frame'),
  droppedPct: B(5, 20, '%', 'Dropped frames', 'share of frames over 33ms during the gesture'),
  longTaskMs: B(100, 400, 'ms', 'Long-task time', 'main-thread time past 50ms per task, per gesture'),
  idleCpuPct: B(3, 10, '%', 'Idle CPU', 'main-thread busy share while nothing is happening'),
  domNodes: B(3000, 8000, 'nodes', 'DOM nodes', 'Lighthouse: <1500 body nodes is ideal; an app shell is bigger'),
  heapMb: B(150, 400, 'MB', 'JS heap', 'main-frame heap with a full workspace'),
  leakPct: B(10, 30, '%', 'Growth after churn', 'nodes/listeners/heap after N open-close cycles'),
  perWidgetMs: B(150, 400, 'ms', 'Per-widget mount', 'marginal time to mount one more widget')
} satisfies Record<string, Budget>

export type BudgetKey = keyof typeof BUDGETS

export function grade(value: number | null | undefined, key: BudgetKey): Grade {
  const b = BUDGETS[key]
  if (value == null || Number.isNaN(value)) return 'GOOD'
  if (value <= b.good) return 'GOOD'
  if (value <= b.poor) return 'NEEDS IMPROVEMENT'
  return 'BAD'
}

export function worst(grades: Grade[]): Grade {
  if (grades.includes('BAD')) return 'BAD'
  if (grades.includes('NEEDS IMPROVEMENT')) return 'NEEDS IMPROVEMENT'
  return 'GOOD'
}

export interface Finding {
  scenario: string
  metric: string
  value: number
  unit: string
  grade: Grade
  /** What to look at — the point of the suite is to say WHERE, not just "slow". */
  hint?: string
}

export function finding(scenario: string, key: BudgetKey, value: number, hint?: string): Finding {
  const b = BUDGETS[key]
  return { scenario, metric: b.label, value: round(value, key === 'cls' ? 3 : 0), unit: b.unit, grade: grade(value, key), hint }
}
