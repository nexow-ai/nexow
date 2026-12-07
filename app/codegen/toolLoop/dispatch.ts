// One tool call of a widget round: validated, checked against the lane's policy, then
// answered in the loop (write_api_spec, set_todos, plot_data, delegation) or by the
// caller's executor.

import { parseWidgetDesign, designSummary } from '../widgetDesign'
import { parsePlotSpec } from '../replTool'
import { toolMetaFromResult, type ToolExecution, type WidgetToolMeta } from '../turnEvents'
import { applyApiSpecTool } from '~/codegen/apiSpecTool'
import { invalidToolInput, normalizeTodos, normalizeToolResult } from './toolInput'
import { runSubagent, runTeam } from './subagents'
import type { LoopRun } from './run'
import type { ContentBlock, ToolDef, ToolResultBlock } from './types'

/** Execute one tool call and shape its tool_result. Shared by the round runner's
 *  parallel dispatch below. Every path — refusal, invalid input, internal tool,
 *  executor — emits exactly one onToolStart and one onToolEnd, so the transcript is
 *  a complete account of what the model asked for. */
export async function executeOne(loop: LoopRun, tu: ContentBlock, raw: string | undefined): Promise<ToolResultBlock> {
  const { opts, tools, policy, probed, noteTouched } = loop
  const name = tu.name ?? ''
  const input = (tu.input ?? {}) as Record<string, unknown>
  const id = tu.id
  const began = Date.now()
  opts.onToolStart?.({ id, name, input })
  const end = (ok: boolean, result: string, meta?: WidgetToolMeta) => {
    opts.onToolEnd?.({ id, name, input, ok, result, meta: meta ?? toolMetaFromResult(name, result), ms: Date.now() - began })
  }
  const refuse = (content: string): ToolResultBlock => {
    end(false, content)
    return { type: 'tool_result', tool_use_id: tu.id, is_error: true, content }
  }
  // Strict-parse an eager-streamed input first (the API did not validate it), then
  // the lane's policy — a plan-mode write or a subagent reaching past its whitelist.
  const bad = invalidToolInput(tools.find((t) => t.name === name) as ToolDef | undefined, tu.input, raw)
  if (bad) return refuse(bad)
  const refusal = policy?.(name, input) ?? null
  if (refusal) return refuse(refusal)
  // Only a widget with no code yet is held to this (the executors pass requireDesign for a new
  // one): on an existing widget it turned every one-line fix into a refused batch of edits, a
  // fourteen-field form and the same edits sent again.
  if (opts.requireDesign && !loop.designRecorded && tools.some(t => t.name === 'set_design') && ['write_widget', 'write_file', 'edit_file', 'delete_file', 'move_file'].includes(name)) {
    return refuse('Call set_design with a concise product contract before changing files. Include information hierarchy, freshness, layout, states, preservation and accessibility.')
  }
  if (name === 'set_design') {
    const design = parseWidgetDesign(input)
    if (!design) return refuse('Provide all design fields as short nonempty strings, at most 400 characters each.')
    loop.designRecorded = true
    const message = designSummary(design)
    end(true, message)
    return { type: 'tool_result', tool_use_id: tu.id, content: message }
  }
  if (name === 'probe_url' && typeof input.url === 'string') probed.push(input.url)
  if (name === 'write_widget' && typeof input.code === 'string' && input.code.trim()) loop.writtenCode = input.code
  // Handled HERE, not in any executor's dispatcher: all four executors share
  // this loop, so arming it once arms it everywhere and none of them can
  // answer "Unknown tool: write_api_spec" (see ~/codegen/apiSpecTool).
  if (name === 'write_api_spec' && opts.onApiSpec) {
    const outcome = applyApiSpecTool(input)
    if (outcome.spec) opts.onApiSpec(outcome.spec)
    end(Boolean(outcome.spec), outcome.message)
    return { type: 'tool_result' as const, tool_use_id: tu.id, content: outcome.message }
  }
  if (name === 'set_todos') {
    const items = normalizeTodos(input)
    if (!items) return refuse('set_todos needs items: [{ text, status: "pending" | "in_progress" | "done" }], 1 to 10 of them.')
    const key = JSON.stringify(items)
    if (key === loop.lastTodos) {
      const msg = 'Todo list unchanged — call set_todos only when a status changes.'
      end(true, msg)
      return { type: 'tool_result' as const, tool_use_id: tu.id, content: msg }
    }
    loop.lastTodos = key
    opts.onTodo?.(items)
    const msg = `Todos: ${items.filter((it) => it.status === 'done').length}/${items.length} done.`
    end(true, msg)
    return { type: 'tool_result' as const, tool_use_id: tu.id, content: msg }
  }
  if (name === 'plot_data') {
    const spec = parsePlotSpec(input)
    if (!spec) return refuse('plot_data needs type (line|bar|area|scatter) and series: [{ name, values: number[] }] with at least one finite number.')
    opts.onPlot?.(spec)
    const msg = `Plotted ${spec.series.length} series (${spec.series[0]!.values.length} points) as a ${spec.type} chart in the chat.`
    end(true, msg)
    return { type: 'tool_result' as const, tool_use_id: tu.id, content: msg }
  }
  if (name === 'run_agent') return runSubagent(loop, tu, input, end)
  if (name === 'run_agents') return runTeam(loop, tu, input, end)
  let out: ToolExecution
  try {
    // The tool_use id rides along so a browser-executed tool (run_js) can be keyed by it.
    out = normalizeToolResult(await opts.executeTool(name, input, { toolUseId: id }))
    if (out.ok !== false) noteTouched(name, input)
  } catch (e) {
    out = { content: `Error reading doc: ${e instanceof Error ? e.message : String(e)}`, ok: false }
  }
  end(out.ok !== false, out.content, out.meta)
  return { type: 'tool_result' as const, tool_use_id: tu.id, content: out.content }
}
