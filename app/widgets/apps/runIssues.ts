// What a widget's backend is getting wrong at runtime, from its own recent runs.
//
// The build checks a backend by loading it, never by running a handler (see
// server/utils/widgetApps/preflight), so a route that throws on every call shipped as "checks
// passed". Seen on x-dev: a funding monitor's two read routes threw 110 times in a day
// ("Cannot read properties of undefined") while the builder, the chat and the owner saw
// nothing. These lines go to the next build turn as known issues and to the result card.

import type { AppRunRow } from './api'

/** The environment's failures, not the code's: a fix in the code cannot change them. */
const ENVIRONMENTAL = /deployment not found|not deployed|secret|rate.?limit|quota|paused|insufficient credits|aborted by the caller/i

const ERROR_MAX_CHARS = 300

/** A crash, not an answer. A ROUTE also throws on purpose to refuse bad input ("the target
 *  price must be positive"), which is the caller's mistake, not the code's; only a program
 *  error, or the same refusal over and over, says the route itself is broken. A job has no
 *  caller, so any failure of a job counts. */
const PROGRAM_ERROR = /\b(?:TypeError|ReferenceError|SyntaxError|RangeError)\b|cannot read propert|is not a function|is not defined|is not iterable|unexpected token|timed out|exceeded/i
const ROUTE_REPEATS = 3

export interface BackendRunIssue {
  kind: 'route' | 'job'
  name: string
  /** The newest failure's message. */
  error: string
  /** Failed runs among the recent ones, and how many recent runs it had in all. */
  failed: number
  total: number
}

type RunLike = Pick<AppRunRow, 'trigger' | 'name' | 'status' | 'error' | 'started_at'>
/** `program`: at least one failure looked like a crash (always, for a job). */
type Tally = BackendRunIssue & { program: boolean }

/** Group the recent api/job runs since the live deployment by handler; keep the failing
 *  ones, worst first. `runs` comes newest first, as the status route returns it. */
export function backendRunIssues(runs: readonly RunLike[], since?: string | null, max = 3): BackendRunIssue[] {
  const from = since ? Date.parse(since) : Number.NaN
  const byHandler = new Map<string, Tally>()
  for (const run of runs) {
    if (run.trigger !== 'api' && run.trigger !== 'job') continue
    if (Number.isFinite(from) && run.started_at && Date.parse(run.started_at) < from) continue
    const kind = run.trigger === 'job' ? 'job' : 'route'
    const name = run.name ?? '?'
    const key = `${kind}:${name}`
    const issue: Tally = byHandler.get(key) ?? { kind, name, error: '', failed: 0, total: 0, program: false }
    byHandler.set(key, issue)
    issue.total++
    if (run.status === 'ok') continue
    const error = (run.error ?? (run.status === 'timeout' ? 'timed out' : '')).trim()
    if (!error || ENVIRONMENTAL.test(error)) continue
    issue.failed++
    if (kind === 'job' || PROGRAM_ERROR.test(error)) issue.program = true
    if (!issue.error) issue.error = error.length > ERROR_MAX_CHARS ? `${error.slice(0, ERROR_MAX_CHARS)}…` : error
  }
  return [...byHandler.values()]
    .filter((i) => i.failed > 0 && (i.program || i.failed >= ROUTE_REPEATS))
    .sort((a, b) => b.failed - a.failed)
    .slice(0, max)
    .map(({ kind, name, error, failed, total }) => ({ kind, name, error, failed, total }))
}

/** One known-issue line for the build turn (the model reads English). */
export function backendRunIssueLine(i: BackendRunIssue): string {
  return `Backend ${i.kind} "${i.name}" throws when it runs (${i.failed} of its last ${i.total} runs): ${i.error}`
}
