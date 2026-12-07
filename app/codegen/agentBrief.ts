// The brief a SUBAGENT of the widget builder receives as its one user message. The
// subagent shares the parent's cached prefix (same system prompt, same tools, same
// leading context block) and sees nothing else of the conversation — so everything it
// needs, including which tools it may use and the report format the parent will parse,
// lives here. Pure: the loop interpolates, the tests pin the wording.

import { MODULE_MAX_LINES, MODULE_TARGET_LINES } from './granularity'

export type SubagentRole = 'research' | 'review' | 'build'

export const SUBAGENT_TASK_MAX_CHARS = 2_000
/** A build agent's task carries the interface contract it must implement — longer. */
export const BUILD_TASK_MAX_CHARS = 6_000
export const SUBAGENT_REPORT_MAX_CHARS = 3_000
/** Paths one build agent may own. */
export const BUILD_AGENT_MAX_FILES = 8
/** The tools each role may call; everything else is refused by the loop with a steer. */
export const SUBAGENT_TOOLS: Record<SubagentRole, readonly string[]> = {
  research: ['search_public_apis', 'get_venue_doc', 'probe_url', 'run_js', 'read_file', 'list_files'],
  review: ['list_files', 'read_file', 'probe_url'],
  // A build agent WRITES — but only the files it owns (the loop enforces the ownership;
  // see ownedPath). No delete/move: restructuring the tree is the builder's call.
  build: ['list_files', 'read_file', 'write_file', 'edit_file', 'probe_url', 'get_venue_doc', 'search_public_apis']
}
export const SUBAGENT_MAX_ROUNDS: Record<SubagentRole, number> = { research: 4, review: 5, build: 8 }

/**
 * Normalize a build agent's ownership list: trimmed relative paths (a trailing '/' owns a
 * whole folder), de-duplicated, capped. Invalid entries are dropped rather than refused —
 * the loop refuses an agent that ends up owning nothing.
 */
export function normalizeOwnedFiles(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const v of raw) {
    if (typeof v !== 'string') continue
    const p = v.trim().replace(/^\.\//, '')
    if (!p || p.startsWith('/') || p.split('/').includes('..') || p.length > 200) continue
    if (!out.includes(p)) out.push(p)
    if (out.length >= BUILD_AGENT_MAX_FILES) break
  }
  return out
}

/** Does `owned` (exact paths, or folders ending in '/') cover `path`? */
export function ownedPath(owned: readonly string[], path: string): boolean {
  const p = path.trim().replace(/^\.\//, '')
  return owned.some((o) => (o.endsWith('/') ? p.startsWith(o) : p === o))
}

export interface AgentBriefOptions {
  role: SubagentRole
  task: string
  maxRounds?: number
  reportMax?: number
  /** The turn carries the web_search server tool (research may use it; the loop cannot refuse a server tool). */
  webSearch?: boolean
  /** A build agent's files — the only ones it may write. */
  files?: readonly string[]
  /** What every agent of a planned team must agree on. Separate from `task` because a task
   *  is cut at BUILD_TASK_MAX_CHARS, and a contract cut short would bind agents to half an
   *  interface with nothing saying so. */
  contract?: string
}

export function buildAgentBrief(o: AgentBriefOptions): string {
  const task = o.task.trim().slice(0, o.role === 'build' ? BUILD_TASK_MAX_CHARS : SUBAGENT_TASK_MAX_CHARS)
  const maxRounds = o.maxRounds ?? SUBAGENT_MAX_ROUNDS[o.role]
  const reportMax = o.reportMax ?? SUBAGENT_REPORT_MAX_CHARS
  if (o.role === 'build') {
    const files = (o.files ?? []).map((f) => `- ${f}${f.endsWith('/') ? ' (any file in this folder)' : ''}`).join('\n')
    return [
      "You are a BUILD agent of the widget builder. Several build agents are writing this widget IN PARALLEL, each owning different files; the builder wires them together afterwards. Write the files you own — completely and correctly, following the widget contract in your context (CSP, ctx.* only, cleanup in ctx.onCleanup, loading/empty/error states). Do not address the user; your report goes to the builder.",
      '',
      'FILES YOU OWN (the only ones you may write or edit):',
      files || '- (none)',
      '',
      ...(o.contract?.trim()
        ? ['SHARED CONTRACT (every agent of this team got these exact words; implement your side exactly, and call the other sides exactly as written):', o.contract.trim(), '']
        : []),
      `TASK: ${task}`,
      '',
      `Method: if the task names shared files (another agent's module, an existing lib), read_file them first and code against what is really there; if they are not written yet, code against the interface the task states, exactly. Export precisely the names the task specifies — the builder imports them by name. Use relative ESM imports with the .js extension. Probe any endpoint your code fetches (probe_url) and parse what the probe RETURNED. Write each file with write_file in full; use edit_file only for small fixes. Keep every file small: ~${MODULE_TARGET_LINES} lines, never more than ${MODULE_MAX_LINES}, one concern each, starting with a one-line \`//\` comment saying what it is for — when you own a folder, split your module across several files in it rather than writing one big one. Never touch a file you do not own — ask for it in your report instead. You have at most ${maxRounds} tool rounds: write early, refine after.`,
      '',
      `When your files are written, reply with ONLY this report, under ${reportMax} characters:`,
      'FILES: <one line per file: path — what it exports (names + signatures)>',
      'INTEGRATION: <exactly how the builder imports and calls your code; events, options, required DOM, cleanup>',
      'VERIFIED: <endpoints probed and their real shape, or "none">',
      'UNRESOLVED: <anything you could not finish or verify, or "none">',
      'Never paste the code itself into the report — it is already in the files.'
    ].join('\n')
  }
  if (o.role === 'review') {
    return [
      "You are the REVIEW agent of the widget builder. Read the widget's current files and report defects; you cannot change anything. Tools you may use: list_files, read_file, probe_url. Do not search the web. Do not address the user; your report goes to the builder.",
      '',
      `TASK: ${task}`,
      '',
      `Start with list_files, then read every file the task names (all files if it names none) in ONE message of parallel read_file calls. You have at most ${maxRounds} tool rounds; report what you have before they run out. Check: CSP rules (no fetch()/WebSocket/raw external <img>/<video> src — only ctx.*), every ctx.data rejection caught and rendered, loading/empty/error states, one requestAnimationFrame re-arm, timers/charts/subscriptions cleaned up in ctx.onCleanup, relative .js imports that resolve to real exports, parsing that matches the verified response shape, and for trading/account code a confirmation step before ctx.data.order plus handling of every OrderResult status. Probe an endpoint only when the parsing looks wrong for it. You have at most ${maxRounds} tool rounds.`,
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
