// The chat-mode toolset. Its ORDER is part of every chat turn's cache prefix (the prewarm
// routes send it too), so entries are never reordered. Re-exported by
// ~/codegen/widgetToolLoop.

import { SET_DESIGN_TOOL } from './design'
import { PLOT_DATA_TOOL, RUN_JS_TOOL } from '../../replTool'
import type { ToolDef } from '../types'
import { PROBE_URL_TOOL, SEARCH_PUBLIC_APIS_TOOL, WIDGET_DOC_TOOLS } from './research'
import { REPO_TOOLS, WRITE_WIDGET_TOOL } from './files'
import { RUN_AGENTS_TOOL, RUN_AGENT_TOOL, SET_TODOS_TOOL } from './agents'

/** Chat-mode toolset: read references and probe endpoints on demand, AND edit the widget's
 *  files through tools, so prose and code stay on separate channels. */
export const WIDGET_CHAT_TOOLS: ToolDef[] = [
  ...WIDGET_DOC_TOOLS,
  PROBE_URL_TOOL,
  SEARCH_PUBLIC_APIS_TOOL,
  ...REPO_TOOLS,
  SET_TODOS_TOOL,
  SET_DESIGN_TOOL,
  RUN_AGENT_TOOL,
  RUN_AGENTS_TOOL,
  RUN_JS_TOOL,
  PLOT_DATA_TOOL,
  // Kept, and kept LAST, as a deprecated alias that writes the entry file. The
  // widgets:build sweep replays payloads recorded before the file tools existed, and a
  // model with a strong prior may still reach for it; both must keep working.
  WRITE_WIDGET_TOOL
]
