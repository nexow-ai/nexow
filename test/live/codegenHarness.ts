// The real widget build turn, wired exactly as server/api/widgets/generate.post.ts wires it
// (same system prompt, chat tools, repo draft, lint and verifier snapshot). Shared by the
// live codegen and design evals; spends money, so only gated live tests import it.
import { platformClient } from '~~/server/utils/platformAi'
import { PLAN_MODE_ADDENDUM, WIDGET_CHAT_SYSTEM, buildVerifierLint } from '~/codegen/widgetPrompt'
import { runWidgetToolLoop, WIDGET_CHAT_TOOLS, type ChatTurn } from '~/codegen/widgetToolLoop'
import { createRepoDraft, isRepoTool } from '~/codegen/repoDraft'
import { formatProbeFailure, formatProbeResult, probeRequestFrom, unprobedHttpUrls, unprobedTreeWarning, writeWidgetToolResult } from '~/codegen/probe'
import type { AgentActivity } from '~/codegen/activity'
import type { TokenUsage } from '~/codegen/usage'
import { openHttpFetch } from '~~/server/utils/openHttp'
import { ENTRY_PATH, entryCode, scannableCode, versionFiles, type WidgetFile } from '~/widgets/files'
import { DEFAULT_CODEGEN_MODEL } from '~/codegen/config'

const KEY = process.env.NUXT_OPENROUTER_API_KEY

export interface BuildResult {
  files: WidgetFile[]
  code: string
  tools: string[]
  /** Every tool call, with the subagent lane that made it (absent = the builder). */
  calls: { name: string; agent?: string }[]
  /** Subagent lifecycle, last state per lane. */
  agents: AgentActivity[]
  todos: number
  /** The last round's prose (what the user reads). */
  text: string
  usage: { round: number; agent?: string; usage: TokenUsage }[]
}

/**
 * Run one real build turn through the shared tool loop, wired the way the platform
 * route wires it. `previousCode`/`previousFiles` seed the repo draft — the same seed
 * the BYOK executor builds from `previousFiles` and the sweep reads from user_docs.
 */
export async function build(
  message: string,
  previous: { code: string, files?: WidgetFile[] },
  opts: { plan?: boolean; agents?: boolean; system?: string } = {}
): Promise<BuildResult> {
  const client = platformClient(KEY!)
  const draft = createRepoDraft(versionFiles({ code: previous.code, files: previous.files }))
  const probedUrls = new Set<string>()
  let probeWarned = false
  let capturedCode: string | null = null
  let capturedFiles: WidgetFile[] | null = null
  const tools: string[] = []
  const calls: BuildResult['calls'] = []
  const agents = new Map<string, AgentActivity>()
  const usage: BuildResult['usage'] = []
  let todos = 0
  let text = ''

  const executeTool = async (name: string, input: Record<string, unknown>): Promise<string> => {
    if (name === 'probe_url') {
      // Same fetch path as the route (and the runtime ctx.data.http proxy).
      const req = probeRequestFrom(input)
      probedUrls.add(req.url)
      try {
        return formatProbeResult(await openHttpFetch(req))
      } catch (err) {
        return formatProbeFailure(err)
      }
    }
    if (isRepoTool(name)) {
      const before = draft.revision
      const result = draft.apply(name, input)
      if (draft.revision !== before) {
        capturedFiles = draft.snapshot()
        capturedCode = entryCode({ files: capturedFiles })
      }
      if (draft.revision === before) return result
      const unprobed = unprobedHttpUrls(scannableCode({ files: draft.snapshot() }), probedUrls)
      const warn = unprobedTreeWarning(unprobed, probeWarned)
      if (!warn) return result
      probeWarned = true
      return `${result}\n\n${warn}`
    }
    if (name === 'write_widget') {
      const code = String((input as { code?: unknown })?.code ?? '')
      if (code.trim()) {
        const before = draft.revision
        const refusal = draft.apply('write_file', { path: ENTRY_PATH, content: code })
        if (draft.revision === before) return refusal
        capturedFiles = draft.snapshot()
        capturedCode = entryCode({ files: capturedFiles })
      }
      const unprobed = unprobedHttpUrls(code, probedUrls)
      const result = writeWidgetToolResult(unprobed, probeWarned)
      if (unprobed.length) probeWarned = true
      return result
    }
    return `Unsupported tool: ${name}`
  }

  // Plan mode is two halves, like the route: the turn's text says so, the loop refuses writes.
  const history: ChatTurn[] = [{ role: 'user', content: opts.plan ? `${message}\n\n${PLAN_MODE_ADDENDUM}` : message }]
  await runWidgetToolLoop({
    client: client as never,
    model: DEFAULT_CODEGEN_MODEL,
    maxTokens: 16_000,
    thinking: true,
    system: opts.system ?? WIDGET_CHAT_SYSTEM,
    userContent: '',
    history,
    tools: [...WIDGET_CHAT_TOOLS],
    maxRounds: 6,
    executeTool,
    plan: opts.plan,
    agents: opts.agents ? { deadlineAt: Date.now() + 280_000 } : undefined,
    onAgent: (ev) => { agents.set(ev.id, { ...agents.get(ev.id), ...ev }) },
    onTodo: () => { todos++ },
    onUsage: (u, info) => { usage.push({ ...info, usage: u }) },
    onTurnBoundary: () => { text = '' },
    verify: {
      lint: buildVerifierLint(),
      snapshot: () => (capturedFiles ? { code: capturedCode ?? '', files: capturedFiles } : null)
    },
    onToolStart: ({ name, input, agent }) => {
      calls.push({ name, agent })
      if (agent) return
      const path = (input as { path?: string }).path
      tools.push(path ? `${name} ${path}` : name)
    },
    onDelta: (d) => { text += d }
  })

  return { files: capturedFiles ?? [], code: capturedCode ?? '', tools, calls, agents: [...agents.values()], todos, text, usage }
}

