// The brief a SUBAGENT of the widget builder receives as its one user message. The
// subagent shares the parent's cached prefix (same system prompt, same tools, same
// leading context block) and sees nothing else of the conversation — so everything it
// needs, including which tools it may use and the report format the parent will parse,
// lives here. Pure: the loop interpolates, the tests pin the wording.

export type SubagentRole = 'research' | 'review'

export const SUBAGENT_TASK_MAX_CHARS = 2_000
export const SUBAGENT_REPORT_MAX_CHARS = 3_000
/** The tools each role may call; everything else is refused by the loop with a steer. */
export const SUBAGENT_TOOLS: Record<SubagentRole, readonly string[]> = {
  research: ['search_public_apis', 'get_venue_doc', 'probe_url', 'run_js', 'read_file', 'list_files'],
  review: ['list_files', 'read_file', 'probe_url']
}
export const SUBAGENT_MAX_ROUNDS: Record<SubagentRole, number> = { research: 4, review: 3 }

export interface AgentBriefOptions {
  role: SubagentRole
  task: string
  maxRounds?: number
  reportMax?: number
  /** The turn carries the web_search server tool (research may use it; the loop cannot refuse a server tool). */
  webSearch?: boolean
}

export function buildAgentBrief(o: AgentBriefOptions): string {
  const task = o.task.trim().slice(0, SUBAGENT_TASK_MAX_CHARS)
  const maxRounds = o.maxRounds ?? SUBAGENT_MAX_ROUNDS[o.role]
  const reportMax = o.reportMax ?? SUBAGENT_REPORT_MAX_CHARS
  if (o.role === 'review') {
    return [
      "You are the REVIEW agent of the widget builder. Read the widget's current files and report defects; you cannot change anything. Tools you may use: list_files, read_file, probe_url. Do not search the web. Do not address the user; your report goes to the builder.",
      '',
      `TASK: ${task}`,
      '',
      `Start with list_files, then read every file the task names (all files if it names none). Check: CSP rules (no fetch()/WebSocket/raw external <img>/<video> src — only ctx.*), every ctx.data rejection caught and rendered, loading/empty/error states, one requestAnimationFrame re-arm, timers/charts/subscriptions cleaned up in ctx.onCleanup, relative .js imports that resolve to real exports, parsing that matches the verified response shape, and for trading/account code a confirmation step before ctx.data.order plus handling of every OrderResult status. Probe an endpoint only when the parsing looks wrong for it. You have at most ${maxRounds} tool rounds.`,
      '',
      `Reply with ONLY this report, under ${reportMax} characters: the single line NO ISSUES, or numbered findings, highest severity first, max 8, one line each:`,
      'N. [high|medium|low] <file>:<line> — <defect, one sentence> — <fix, one sentence>',
      'Never paste rewritten code, functions or files — describe the fix.'
    ].join('\n')
  }
  const web = o.webSearch ? ', web_search' : ''
  return [
    `You are the RESEARCH agent of the widget builder. Find and VERIFY a data source for the task below, then report. You cannot write files, delegate or set todos. Tools you may use: search_public_apis, get_venue_doc, probe_url, run_js (the widget's console — fetch through ctx.data.* to see a venue's real response), read_file, list_files${web}. Do not address the user; your report goes to the builder.`,
    '',
    `TASK: ${task}`,
    '',
    `Method: work the data-source ladder from the contract. Probe every endpoint you recommend (POST probes too for SPARQL/Overpass/GraphQL) and write the shape from what the probe RETURNED, never from docs or memory. You have at most ${maxRounds} tool rounds — report what you have before they run out.`,
    '',
    `Reply with ONLY this report, under ${reportMax} characters:`,
    'ENDPOINT: <method + full URL with real example params, or "none found" and the best alternative rung>',
    'VERIFIED SHAPE: <trimmed real sample from the probe, max 25 lines, exact field names, note nulls and units>',
    'GOTCHAS: <rate limits, required headers, pagination, date formats, anything that would break the widget>',
    'UNRESOLVED: <what you could not verify, or "none">'
  ].join('\n')
}

/** A review report must describe fixes, never ship them: fenced code becomes a marker. */
export function stripFencedCode(report: string): string {
  return report.replace(/```[\s\S]*?```/g, '[code omitted — describe the fix]')
}
