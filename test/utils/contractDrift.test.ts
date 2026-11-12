// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { WIDGET_CONTRACT_PROMPT } from '~/codegen/widgetPrompt'
import {
  PROBE_URL_TOOL,
  SEARCH_PUBLIC_APIS_TOOL,
  WIDGET_CHAT_TOOLS,
  widgetGenerationTools
} from '~/codegen/widgetToolLoop'
import { SANDBOX_SRCDOC } from '~/widgets/sandbox'

// Drift guard (#44): the contract prompt describes the ctx surface as prose, while
// the runtime ctx is built inside the sandbox srcdoc. Nothing ties them, so a
// rename/removal in the runtime would leave the prompt telling the model to call a
// method that no longer exists. These checks fail CI on that divergence.

// The distinctive data + lifecycle methods the prompt documents. Short/common
// names (on/emit/state) are skipped — substring matching can't assert them
// reliably — but the load-bearing data/trading/persistence calls are covered.
const REQUIRED_CTX_METHODS = [
  'history',
  'account',
  'positions',
  'order',
  'closePosition',
  'query',
  'collections',
  'search',
  'retrieve',
  'scroll',
  'upsert',
  'delete',
  'subscribe',
  'setState',
  'onThemeChange',
  'onResume',
  'onPause',
  'onCleanup',
  'image',
  'usage',
  // ctx.api: a widget calling a published widget API. Documented in the prompt
  // and built in the srcdoc — the pair this guard exists to keep in step.
  'api',
  // The APP surface (sandbox-v37). Pinned as dotted paths rather than bare
  // names: 'app', 'db' and 'backend' are far too common as substrings to prove
  // anything, while 'ctx.backend.call' can only be there on purpose — the
  // srcdoc carries each one in the comment above its RPC and the prompt in its
  // catalogue line.
  'ctx.backend.call',
  'ctx.app.me',
  'ctx.realtime.subscribe',
  'ctx.db.query',
  // Member realtime (sandbox-v38).
  'ctx.realtime.publish',
  'ctx.realtime.presence',
  // The game leaderboard (sandbox-v40).
  'ctx.scores.submit',
  'ctx.scores.top',
  'ctx.scores.me',
  'ctx.scores.render',
  // The native home screen widget summary (sandbox-v41).
  'ctx.glance.set',
  'ctx.glance.clear',
  // The widget's own uploaded files (sandbox-v43 embed, v44 ctx.files).
  'ctx.embed.file',
  'ctx.files.list',
  'ctx.files.url',
  'ctx.files.read',
  'ctx.files.pick',
  'ctx.files.save',
  'ctx.files.remove',
  'ctx.files.open',
  'ctx.files.onChange',
  'ctx.files.onDrop'
]

describe('widget contract ↔ runtime drift (#44)', () => {
  it('every documented ctx method is present in both the prompt and the runtime', () => {
    for (const name of REQUIRED_CTX_METHODS) {
      expect(WIDGET_CONTRACT_PROMPT, `prompt no longer documents ctx method "${name}"`).toContain(name)
      expect(SANDBOX_SRCDOC, `runtime sandbox no longer exposes ctx method "${name}"`).toContain(name)
    }
  })

  // ctx.embed.phone is the one method the prompt documents as FORBIDDEN: the
  // runtime must still expose it (the Phone starter calls it) and the prompt must
  // still tell the model never to.
  it('keeps the reserved ctx.embed.phone in the runtime and off limits in the prompt', () => {
    expect(SANDBOX_SRCDOC).toContain("embedRequest('phone'")
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.embed.phone')
    expect(WIDGET_CONTRACT_PROMPT).toMatch(/ctx\.embed\.phone[\s\S]{0,200}NEVER call it/)
  })

  it('documents every OrderResult status the providers can return', () => {
    const prompt = WIDGET_CONTRACT_PROMPT.toLowerCase()
    for (const status of ['filled', 'pending', 'cancelled', 'rejected']) {
      expect(prompt, `prompt no longer documents the "${status}" order status`).toContain(status)
    }
  })

  // The data-source reliability contract: the prompt must keep teaching the source
  // ladder and the verify-before-ship rule, and the tool it names must be the tool
  // the loop actually exposes — a rename on either side silently unteaches probing.
  it('keeps the data-source ladder and the probe tool in sync with the toolset', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('CHOOSING THE DATA SOURCE')
    expect(WIDGET_CONTRACT_PROMPT).toContain('VERIFY BEFORE YOU SHIP')
    expect(WIDGET_CONTRACT_PROMPT).toContain(PROBE_URL_TOOL.name)
    expect(WIDGET_CHAT_TOOLS.some((t) => t.name === PROBE_URL_TOOL.name)).toBe(true)
    // The ladder's universal fallback must keep naming the directory venue.
    expect(WIDGET_CONTRACT_PROMPT).toContain('public_apis')
    // ...and the tool that searches it. The prompt can only afford the 47 category
    // NAMES, so if this tool is renamed away the ladder's rung 4 tells the model to
    // call something that does not exist and it falls back to guessing endpoints.
    expect(WIDGET_CONTRACT_PROMPT).toContain(SEARCH_PUBLIC_APIS_TOOL.name)
    expect(WIDGET_CHAT_TOOLS.some((t) => t.name === SEARCH_PUBLIC_APIS_TOOL.name)).toBe(true)
    expect(widgetGenerationTools(false).some((t) => t.name === SEARCH_PUBLIC_APIS_TOOL.name)).toBe(true)
  })
})

// The planning/delegation tools are chat-only: the directive names them, the chat
// toolset carries them, one-shot generation (no conversation, no files to plan over)
// never does.
describe('planning + delegation tools ↔ prompt', () => {
  it('names set_todos and run_agent in the conversation directive, and only the chat toolset has them', async () => {
    const { WIDGET_CHAT_DIRECTIVE } = await import('~/codegen/widgetPrompt')
    const { SET_TODOS_TOOL, RUN_AGENT_TOOL } = await import('~/codegen/widgetToolLoop')
    for (const t of [SET_TODOS_TOOL, RUN_AGENT_TOOL]) {
      expect(WIDGET_CHAT_DIRECTIVE).toContain(t.name)
      expect(WIDGET_CHAT_TOOLS.some((x) => x.name === t.name)).toBe(true)
      expect(widgetGenerationTools(true).some((x) => x.name === t.name)).toBe(false)
      expect(widgetGenerationTools(false).some((x) => x.name === t.name)).toBe(false)
    }
    expect(RUN_AGENT_TOOL.input_schema.properties).toHaveProperty('role')
    expect((RUN_AGENT_TOOL.input_schema.properties as { role: { enum: string[] } }).role.enum).toEqual(['research', 'review', 'build'])
    // A build agent is told which files it owns — the schema and the directive agree.
    expect(RUN_AGENT_TOOL.input_schema.properties).toHaveProperty('files')
    expect(WIDGET_CHAT_DIRECTIVE).toContain('role \`build\`')
  })
})
