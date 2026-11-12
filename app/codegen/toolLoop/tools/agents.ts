// The planning and delegation tools of a widget build (set_todos, run_agent, run_agents).
// Re-exported by ~/codegen/widgetToolLoop.

import { TURBO_MAX_AGENTS } from '../../teamMode'
import type { ToolDef } from '../types'

// ───────────────────────── planning + delegation tools ─────────────────────────
// Both are handled INSIDE the loop (like write_api_spec), never by an executor, so the
// three executors cannot drift. They sit in the static chat toolset — not armed per
// call — because the prewarm routes send WIDGET_CHAT_TOOLS too, and the tools array is
// part of the cache prefix: arming them per call would put the warm-up and the turn
// on different prefixes.

/** The model's todo list for the turn (Claude Code's TodoWrite): replaced whole on
 *  every call, rendered as a live checklist in the transcript. */
export const SET_TODOS_TOOL: ToolDef = {
  name: 'set_todos',
  description:
    'Replace your todo list for this turn (the whole list, every call). Call it before the first '
    + 'file tool on any request needing 3+ steps, with 3–7 short items, then again only when an '
    + "item's status changes. The user sees it as a live checklist, so never repeat it in prose.",
  input_schema: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        minItems: 1,
        maxItems: 10,
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'One step, imperative, under 80 characters.' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'done'] }
          },
          required: ['text', 'status']
        }
      }
    },
    required: ['items']
  }
}

/** Delegation (Claude Code's Task): a nested loop with the SAME cached prefix, a role
 *  brief as its only message, a tool whitelist, its own time box and a share of the
 *  turn's round budget. See runSubagent. */
export const RUN_AGENT_TOOL: ToolDef = {
  name: 'run_agent',
  description:
    'Delegate a self-contained task to an agent that shares your context (contract, tools) but '
    + "sees none of this conversation. role 'research': find AND verify a data source or API "
    + "shape; returns ENDPOINT / VERIFIED SHAPE / GOTCHAS / UNRESOLVED. role 'review': read the "
    + "current files and report defects as numbered findings, or NO ISSUES. role 'build': WRITE "
    + 'the files listed in `files` (only those) — for a large widget, split the work into modules '
    + 'and run several build agents in ONE message so they write in parallel; give each the exact '
    + 'exports/signatures it must implement and the shared data shapes, then wire their modules '
    + "together yourself. Put everything the agent needs in task (venue, URL, file names, the user's "
    + 'words, interfaces). Calls in one message run in parallel. Per turn: up to 3 research/review '
    + `agents and up to 8 build agents — ${TURBO_MAX_AGENTS} build and 6 research/review when the user turned on Turbo, `
    + 'none when the turn says Turbo is off.',
  input_schema: {
    type: 'object',
    properties: {
      role: { type: 'string', enum: ['research', 'review', 'build'] },
      task: {
        type: 'string',
        description: 'Everything the agent needs, self-contained. Under 2000 characters (6000 for build: include the interface contract).'
      },
      files: {
        type: 'array',
        maxItems: 8,
        items: { type: 'string' },
        description: "role 'build' only: the files this agent owns and writes (e.g. lib/chart.js; a folder ending in / owns everything in it). No two agents may own the same file."
      }
    },
    required: ['role', 'task']
  }
}

/**
 * A TEAM in one call: every entry is a run_agent, and they all start at once.
 *
 * Parallelism used to depend on the model putting several run_agent calls in ONE message
 * — and in a live build it did not: it said "launching all four agents in one shot", then
 * emitted one run_agent per message, so four modules were written one after another. One
 * tool call that carries the whole team makes parallel structural instead of hoped-for.
 */
export const RUN_AGENTS_TOOL: ToolDef = {
  name: 'run_agents',
  description:
    'Launch a TEAM of agents that run IN PARALLEL, in one call — the way to build a large widget: '
    + "one entry per module, each a build agent with the `files` it alone owns (or a research/review "
    + 'agent). Same fields and rules as run_agent. Every agent starts at once and you get all the '
    + 'reports back together, so the team takes as long as its slowest member. Use this — not one '
    + 'run_agent per message — whenever 2+ agents can work at the same time.',
  input_schema: {
    type: 'object',
    properties: {
      agents: {
        type: 'array',
        minItems: 1,
        maxItems: TURBO_MAX_AGENTS,
        items: {
          type: 'object',
          properties: {
            role: { type: 'string', enum: ['research', 'review', 'build'] },
            task: { type: 'string', description: 'Everything this agent needs, self-contained (for build: the exact exports/signatures and shared data shapes).' },
            files: { type: 'array', maxItems: 8, items: { type: 'string' }, description: "build only: the files this agent alone owns and writes." }
          },
          required: ['role', 'task']
        }
      }
    },
    required: ['agents']
  }
}
