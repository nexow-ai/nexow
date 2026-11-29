// Agent → app widget. PURE: an Agent (+ its deploy snapshot) in, a tree out.
//
// A deployed agent was a snapshot row the agents:tick sweep ran through the shared tool
// loop; interactively it was the Test tab. As an app widget the SAME snapshot becomes a
// backend module: the composed system prompt is baked as plain text (so the Worker needs
// nothing from app/agents at runtime), the grant → tool-set mapping is baked as a list,
// and `ctx.ai.agent` runs the loop in Nitro under the deployer's credits. Memory lives
// in the `memory` collection (one row, id 'main'); every run is a row in `runs`, capped
// at 50. Signals keep the `agent:<id>` topic the Test tab announced to widgets.
//
// Same determinism rule as fromBot.ts: no clock, stable JSON, normalized tree.

import type { Agent } from '~/agents/contract'
import {
  AGENT_DEPLOY_MAX_ROUNDS,
  buildDeploySpec,
  type AgentDeploySpec,
  type AgentToolsConfig
} from '~/agents/deployContract'
import { composeAgentSystemPrompt } from '~/agents/runContract'
import { stableStringify } from '~/widgets/apps/stableJson'
import {
  formatManifestIssues,
  validateManifest,
  type AppManifest,
  type AppPermissions
} from '~/widgets/apps/manifest'
import { BACKEND_ENTRY, ENTRY_PATH, MANIFEST_PATH, normalizeFiles, type WidgetFile } from '~/widgets/files'
import { agentRunFeedCode } from './agentFeedTemplate'
import { README_PATH } from './fromBot'
import type { ConvertedWidget } from './types'

export const LEGACY_AGENT_DOC_PATH = 'docs/legacy/agent.json'
/** The prompt of the version a conversion mints (the bot twin is versions.ts CONVERTED_PROMPT). */
export const CONVERTED_AGENT_PROMPT = 'Converted from agent'

/** How many `runs` rows a converted agent keeps (the legacy agent_runs retention). */
export const AGENT_RUNS_KEPT = 50

/** The built-in tool sets `ctx.ai.agent` accepts, plus the backend's own tools by name. */
export type AgentToolSet = 'market' | 'account' | 'db' | 'trading'

export function agentTopic(agentId: string): string {
  return `agent:${agentId}`
}

export function agentSlug(agentId: string): string {
  const head = agentId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'legacy'
  return `agent-${head}`
}

/**
 * Grants → the tool sets a DEPLOYED run gets. The same decisions allowedCopilotNames in
 * ~/agents/agentTools.ts makes for the non-interactive mode: a db/account/trading grant
 * only counts with the cloud connection it needs, trading additionally needs the
 * unattended opt-in; the agent's own `emit_signal` tool rides on the signals grant.
 */
export function agentToolNames(tools: AgentToolsConfig): string[] {
  const g = tools.grants
  const out: string[] = []
  if (g.market) out.push('market')
  if (g.account && tools.brokerConnectionId) out.push('account')
  if (g.db && tools.dbConnectionId) out.push('db')
  if (g.trading && tools.unattendedTrading && tools.brokerConnectionId) out.push('trading')
  if (g.signals) out.push('emit_signal')
  return out
}

export interface FromAgentInput {
  agentId: string
  agent: Agent
  /** The deployed snapshot, or null for an agent that was never deployed (the live
   *  builder doc is snapshotted the way Deploy would have). */
  deploy: AgentDeploySpec | null
  deployment?: { enabled: boolean; pauseReason?: string | null }
}

function cap(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) : s
}

export function agentManifest(input: FromAgentInput, spec: AgentDeploySpec): AppManifest {
  const tools = spec.tools
  const connections = [tools.dbConnectionId, tools.brokerConnectionId].filter((id): id is string => !!id)
  const unattended = tools.unattendedTrading && !!tools.brokerConnectionId
  const permissions: AppPermissions = {
    ai: { models: [spec.model], webSearch: !!tools.grants.web, maxRounds: AGENT_DEPLOY_MAX_ROUNDS },
    notify: true
  }
  if (connections.length) permissions.connections = [...new Set(connections)]
  if (unattended) permissions.trading = { unattended: true, maxOrdersPerRun: tools.maxOrdersPerRun }

  const manifest: AppManifest = {
    version: 1,
    slug: agentSlug(input.agentId),
    name: cap(spec.name.trim() || 'Agent', 80),
    api: {
      'run-now': { method: 'POST', auth: 'owner' },
      recent: { method: 'GET', auth: 'owner' }
    },
    events: [],
    tools: {
      emit_signal: {
        description: 'Send a signal from this agent. delivery "notify" lands in the owner\'s notices (use for findings worth interrupting for); "bus" broadcasts to dashboard widgets listening on this agent\'s channel (use for data updates widgets react to).',
        input: { topic: 'string', payload: 'json', delivery: 'string' }
      }
    },
    collections: {
      memory: { read: 'members', schema: { text: 'string', updatedAt: 'number' } },
      runs: { read: 'members', schema: { at: 'number', status: 'string', summary: 'string' } }
    },
    permissions,
    legacy: {
      kind: 'agent',
      id: input.agentId,
      cadence: spec.cadence,
      ...(input.deployment ? { enabled: input.deployment.enabled, pauseReason: input.deployment.pauseReason ?? null } : {})
    }
  }
  if (spec.cadence !== 'manual') manifest.jobs = { run: { schedule: spec.cadence } }
  return manifest
}

/** The sentence composeAgentSystemPrompt ends the Memory section with when the memory is
 *  empty; the backend swaps the live memory text in at run time, which is exactly what
 *  the legacy runner's per-run composition produced. */
export const MEMORY_EMPTY_SENTENCE = ' It is currently empty.'

export function agentBackendCode(input: FromAgentInput, spec: AgentDeploySpec): string {
  const instructions = composeAgentSystemPrompt(input.agent, {
    interactive: false,
    memoryText: '',
    cfg: spec.tools
  })
  const baked = {
    model: spec.model,
    cadence: spec.cadence,
    skills: spec.skills,
    knowledge: spec.knowledge,
    memoryEnabled: spec.memoryEnabled,
    maxRounds: AGENT_DEPLOY_MAX_ROUNDS,
    tools: agentToolNames(spec.tools),
    // The connection ids the db / account / trading sets run on. ctx.ai.agent refuses
    // those sets without them, so a converted agent that dropped them failed every run.
    connections: {
      ...(spec.tools.grants.db && spec.tools.dbConnectionId ? { db: spec.tools.dbConnectionId } : {}),
      ...(spec.tools.brokerConnectionId ? { broker: spec.tools.brokerConnectionId } : {})
    },
    maxOrdersPerRun: spec.tools.unattendedTrading ? spec.tools.maxOrdersPerRun : 0
  }
  return `// Converted from a Nexow agent ("${spec.name.replace(/["\\\n]/g, ' ')}").
// INSTRUCTIONS is the system prompt the deployed runner composed from the agent's harness;
// AGENT bakes the model, cadence, grants (as ctx.ai.agent tool sets) and memory switch.
// Edit either to retune — or replace this file entirely.
const AGENT = ${JSON.stringify(baked)}
const INSTRUCTIONS = ${JSON.stringify(instructions)}
const MEMORY_EMPTY = ${JSON.stringify(MEMORY_EMPTY_SENTENCE)}
const RUNS_KEPT = ${AGENT_RUNS_KEPT}

/** One lock-screen line for a signal — the rendering the legacy runner pushed. */
function summarize(topic, payload) {
  const scalars = Object.entries(payload || {})
    .filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
    .slice(0, 3)
    .map(([k, v]) => k + ': ' + v)
  return scalars.length ? topic + ' — ' + scalars.join(', ') : topic
}

async function readMemory(ctx) {
  if (!AGENT.memoryEnabled) return null
  try {
    const row = await ctx.db.get('memory', 'main')
    return row && typeof row.text === 'string' ? row.text : ''
  } catch (err) {
    ctx.log('warn', 'memory read failed: ' + (err && err.message ? err.message : err))
    return ''
  }
}

/** Keep the newest RUNS_KEPT rows; a few deletes per run is enough to converge. */
async function trimRuns(ctx) {
  try {
    const rows = await ctx.db.find('runs', { sort: '-at', limit: RUNS_KEPT + 10 })
    const stale = Array.isArray(rows) ? rows.slice(RUNS_KEPT) : []
    for (const r of stale) if (r && r.id) await ctx.db.delete('runs', r.id)
  } catch (err) {
    ctx.log('warn', 'runs trim failed: ' + (err && err.message ? err.message : err))
  }
}

/** One run of the agent loop. kind: 'job' (schedule) | 'manual' (Run now). */
async function runAgent(ctx, kind) {
  const at = Date.now()
  const memoryText = await readMemory(ctx)
  let instructions = INSTRUCTIONS
  if (memoryText) instructions = instructions.replace(MEMORY_EMPTY, '\\n\\nYour memory currently holds:\\n' + memoryText)
  const req = {
    model: AGENT.model,
    instructions,
    skills: AGENT.skills,
    knowledge: AGENT.knowledge,
    kickoff: kind === 'manual'
      ? 'The owner pressed Run now. Work the errand your instructions describe, then finish with a concise report of what you found and did.'
      : 'Scheduled run. Work the errand your instructions describe, then finish with a concise report of what you found and did.',
    tools: AGENT.tools,
    connections: AGENT.connections,
    maxRounds: AGENT.maxRounds
  }
  if (memoryText !== null) req.memory = { text: memoryText }
  if (AGENT.maxOrdersPerRun) req.maxOrdersPerRun = AGENT.maxOrdersPerRun

  let status = 'ok'
  let summary = ''
  let rounds = 0
  let result = null
  try {
    result = await ctx.ai.agent(req)
    summary = String((result && result.text) || '').slice(0, 2000)
    rounds = Number((result && result.rounds) || 0)
  } catch (err) {
    status = 'error'
    summary = err && err.message ? err.message : String(err)
    ctx.log('error', 'agent run failed: ' + summary)
  }
  if (AGENT.memoryEnabled && result && result.memory && typeof result.memory.text === 'string' && result.memory.text !== memoryText) {
    await ctx.db.insert('memory', { id: 'main', text: result.memory.text, updatedAt: Date.now() })
  }
  const run = { at, kind, status, summary, rounds, durationMs: Date.now() - at }
  await ctx.db.insert('runs', run)
  await trimRuns(ctx)
  return run
}

export default {
  jobs: {
    run: (ctx) => runAgent(ctx, 'job')
  },
  api: {
    'run-now': async (req, ctx) => runAgent(ctx, 'manual'),
    recent: async (req, ctx) => ({ runs: await ctx.db.find('runs', { sort: '-at', limit: 20 }) })
  },
  tools: {
    emit_signal: async (input, ctx) => {
      const topic = String((input && input.topic) || 'signal')
      const payload = input && input.payload && typeof input.payload === 'object' ? input.payload : {}
      const delivery = input && input.delivery === 'bus' ? 'bus' : 'notify'
      const channel = 'agent:' + ctx.app.legacyId
      if (delivery === 'bus') {
        await ctx.emit(channel, { topic, ...payload })
      } else {
        await ctx.notify({ title: ctx.app.name || 'Agent alert', body: summarize(topic, payload), tag: channel, data: { topic, ...payload } })
      }
      return { ok: true, delivery, topic }
    }
  }
}
`
}

export function agentReadme(input: FromAgentInput, spec: AgentDeploySpec, manifest: AppManifest): string {
  const tools = agentToolNames(spec.tools)
  const lines = [
    `# ${manifest.name}`,
    '',
    `Converted from a Nexow agent (\`${input.agentId}\`).`,
    '',
    `- **Model:** ${spec.model}`,
    `- **Runs:** ${spec.cadence === 'manual' ? 'on demand only (Run now)' : `every ${spec.cadence} (job \`run\`), and on demand`}`,
    `- **Tools:** ${tools.length ? tools.join(', ') : 'none'}${spec.tools.grants.web ? ' + web search' : ''}`,
    `- **Memory:** ${spec.memoryEnabled ? 'on (collection `memory`, row `main`)' : 'off'}`,
    `- **Signal topic:** \`agent:${input.agentId}\``
  ]
  if (manifest.permissions?.trading) lines.push(`- **Unattended trading:** up to ${manifest.permissions.trading.maxOrdersPerRun} order(s) per run`)
  if (input.deployment) lines.push(`- **Was ${input.deployment.enabled ? 'deployed' : 'paused'}** at conversion time${input.deployment.pauseReason ? ` (${input.deployment.pauseReason})` : ''}.`)
  lines.push(
    '',
    '## Files',
    '',
    `- \`${ENTRY_PATH}\` — Run now, recent runs, live signals.`,
    `- \`${BACKEND_ENTRY}\` — the run loop (\`ctx.ai.agent\`), memory, the \`runs\` log and the \`emit_signal\` tool.`,
    `- \`${MANIFEST_PATH}\` — cadence, AI grant, connections and collections.`,
    `- \`${LEGACY_AGENT_DOC_PATH}\` — the original agent and its deploy snapshot, verbatim.`,
    ''
  )
  return lines.join('\n')
}

/** Convert one agent into an app widget tree. Throws only on a converter bug. */
export function fromAgent(input: FromAgentInput): ConvertedWidget {
  const spec = input.deploy ?? buildDeploySpec(input.agent)
  const manifest = agentManifest(input, spec)
  const check = validateManifest(manifest)
  if (!check.ok) {
    throw new Error(`fromAgent built an invalid manifest for agent ${input.agentId}: ${formatManifestIssues(check.issues)}`)
  }
  const files: WidgetFile[] = normalizeFiles([
    {
      path: ENTRY_PATH,
      code: agentRunFeedCode({ agentId: input.agentId, name: manifest.name, accent: input.agent.accent, cadence: spec.cadence, model: spec.model })
    },
    { path: MANIFEST_PATH, code: `${stableStringify(manifest)}\n` },
    { path: BACKEND_ENTRY, code: agentBackendCode(input, spec) },
    { path: LEGACY_AGENT_DOC_PATH, code: `${stableStringify({ agent: input.agent, deploy: spec })}\n` },
    { path: README_PATH, code: agentReadme(input, spec, manifest) }
  ])
  return { title: manifest.name, files, manifest: check.manifest, legacyTopic: agentTopic(input.agentId) }
}
