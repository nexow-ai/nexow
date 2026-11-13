// The tools a widget build edits its files with: the file tools and the deprecated
// write_widget alias. Re-exported by ~/codegen/widgetToolLoop.

import type { ToolDef } from '../types'

/** The tool the CHAT loop calls to create or replace the widget's code. Separating
 *  the module source from the assistant's prose (which stays natural language) is
 *  what lets the creator be a conversation: the model asks/answers in text and emits
 *  code ONLY through this tool, so the two channels never bleed into each other. */
export const WRITE_WIDGET_TOOL: ToolDef = {
  name: 'write_widget',
  description:
    'DEPRECATED alias for write_file with path "index.js": replaces the ENTIRE entry module ' +
    'with the COMPLETE ES module source you pass (never a diff or a fragment). The widget\'s ' +
    'other files are kept as they are. Prefer edit_file for a change and write_file for a ' +
    'new module — this re-sends the whole program and past a certain size no longer fits ' +
    'in a turn. Put NO widget code in your chat text. After it runs, tell the user in one ' +
    'or two sentences what you built.',
  input_schema: {
    type: 'object',
    properties: {
      code: { type: 'string', description: 'The full widget module source (the entire render() module).' }
    },
    required: ['code']
  },
  eager_input_streaming: true
}

// ───────────────────────────── file tools ─────────────────────────────
// The widget is a REPO, so the model edits it a file at a time. This replaces
// write_widget's "pass the COMPLETE module", which made every edit of a large widget cost
// the whole program in output tokens, in the assistant block, in the tool_result echo and
// in the next turn's prompt — deterministically past ~20-40KB of source.
//
// `path` is FIRST in every schema on purpose: models emit keys in schema order, and the
// streaming layer needs the path before the content to open the right file.
//
// Results and validation live in ~/codegen/repoDraft, shared by all three executors.

export const LIST_FILES_TOOL: ToolDef = {
  name: 'list_files',
  description:
    "The widget's files, with sizes, exports and cross-file imports. Start here when you do "
    + 'not already know the layout.',
  input_schema: {
    type: 'object',
    properties: { path: { type: 'string', description: 'Optional subtree, e.g. "lib".' } }
  }
}

export const READ_FILE_TOOL: ToolDef = {
  name: 'read_file',
  description:
    'Read one file. Always read a file before editing it — an edit is anchored on exact text, '
    + 'including indentation.',
  input_schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File to read, e.g. "lib/format.js".' },
      offset: { type: 'number', description: 'First line to return (0-based). Use the offset a truncated read reports.' },
      limit: { type: 'number', description: 'How many lines to return.' }
    },
    required: ['path']
  }
}

export const WRITE_FILE_TOOL: ToolDef = {
  name: 'write_file',
  description:
    'Create a new file, or replace one wholesale. Use this for a NEW module and when a file '
    + 'changes so much that editing it piecemeal makes no sense; use edit_file for anything '
    + 'smaller. index.js is the entry point and must export render(ctx). Remember to import a '
    + 'new file from wherever it is used — a module nothing imports never runs.',
  input_schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Relative path, e.g. "lib/format.js".' },
      content: { type: 'string', description: "The file's complete new contents." }
    },
    required: ['path', 'content']
  },
  eager_input_streaming: true
}

export const EDIT_FILE_TOOL: ToolDef = {
  name: 'edit_file',
  description:
    'Change part of a file by replacing an exact string. `old_string` must appear EXACTLY '
    + 'once — copy it verbatim from a read, whitespace and all — or the call fails and nothing '
    + 'changes. Include a line or two of surrounding context to make it unique. This is the '
    + 'cheapest way to change a widget: prefer it over rewriting a file.',
  input_schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File to edit.' },
      old_string: { type: 'string', description: 'Exact text to replace, unique within the file.' },
      new_string: { type: 'string', description: 'Replacement text.' },
      replace_all: { type: 'boolean', description: 'Replace every occurrence instead of requiring uniqueness (e.g. renaming a symbol).' }
    },
    required: ['path', 'old_string', 'new_string']
  },
  eager_input_streaming: true
}

export const DELETE_FILE_TOOL: ToolDef = {
  name: 'delete_file',
  description: 'Remove a file. Fix anything that imported it in the same turn. index.js cannot be deleted.',
  input_schema: {
    type: 'object',
    properties: { path: { type: 'string', description: 'File to delete.' } },
    required: ['path']
  }
}

export const MOVE_FILE_TOOL: ToolDef = {
  name: 'move_file',
  description: 'Rename or move a file. Imports pointing at it are rewritten for you. index.js cannot be moved.',
  input_schema: {
    type: 'object',
    properties: {
      from: { type: 'string', description: 'Current path.' },
      to: { type: 'string', description: 'New path.' }
    },
    required: ['from', 'to']
  }
}

export const REPO_TOOLS: ToolDef[] = [
  LIST_FILES_TOOL,
  READ_FILE_TOOL,
  WRITE_FILE_TOOL,
  EDIT_FILE_TOOL,
  DELETE_FILE_TOOL,
  MOVE_FILE_TOOL
]
