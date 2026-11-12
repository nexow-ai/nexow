// Tables for the Word editor. Nuxt UI's editor ships no table extension (and
// @tiptap/extension-table isn't installed), so a document's tables would otherwise melt
// into loose paragraphs on the way in. These four nodes keep them as tables — every cell
// stays editable — and a few row/column commands cover everyday changes. Their names match
// Tiptap's own table nodes, which is what ~/files/docxConvert writes back to Word.

import { Node, mergeAttributes } from '@tiptap/vue-3'
// Core's Editor (not Vue's subclass), so the commands take any Tiptap editor.
import type { Editor, JSONContent } from '@tiptap/core'
import type { Node as PMNode, ResolvedPos } from '@tiptap/pm/model'

const spanAttr = (name: 'colspan' | 'rowspan') => ({
  default: 1,
  parseHTML: (el: HTMLElement) => Math.max(1, Number(el.getAttribute(name)) || 1),
  renderHTML: (attrs: Record<string, unknown>) => (Number(attrs[name]) > 1 ? { [name]: attrs[name] } : {})
})

function cellNode(name: 'tableCell' | 'tableHeader', tag: 'td' | 'th') {
  return Node.create({
    name,
    content: 'block+',
    isolating: true,
    addAttributes: () => ({ colspan: spanAttr('colspan'), rowspan: spanAttr('rowspan') }),
    parseHTML: () => [{ tag }],
    renderHTML: ({ HTMLAttributes }) => [tag, mergeAttributes(HTMLAttributes), 0]
  })
}

export const wordTableExtensions = [
  Node.create({
    name: 'table',
    group: 'block',
    content: 'tableRow+',
    isolating: true,
    parseHTML: () => [{ tag: 'table' }],
    renderHTML: ({ HTMLAttributes }) => ['div', { class: 'word-table' }, ['table', mergeAttributes(HTMLAttributes), ['tbody', 0]]]
  }),
  Node.create({
    name: 'tableRow',
    content: '(tableCell | tableHeader)+',
    parseHTML: () => [{ tag: 'tr' }],
    renderHTML: ({ HTMLAttributes }) => ['tr', mergeAttributes(HTMLAttributes), 0]
  }),
  cellNode('tableCell', 'td'),
  cellNode('tableHeader', 'th')
]

const CELL_TYPES = new Set(['tableCell', 'tableHeader'])
const emptyCell = (type = 'tableCell'): JSONContent => ({ type, content: [{ type: 'paragraph' }] })

interface CellAt {
  $from: ResolvedPos
  cellDepth: number
  table: PMNode
  tablePos: number
  row: PMNode
  /** First grid column of the selected cell. */
  col: number
}

function cellAt(editor: Editor): CellAt | null {
  const { $from } = editor.state.selection
  for (let depth = $from.depth; depth >= 3; depth--) {
    if (!CELL_TYPES.has($from.node(depth).type.name)) continue
    const row = $from.node(depth - 1)
    let col = 0
    for (let i = 0; i < $from.index(depth - 1); i++) col += Number(row.child(i).attrs.colspan) || 1
    return { $from, cellDepth: depth, table: $from.node(depth - 2), tablePos: $from.before(depth - 2), row, col }
  }
  return null
}

/** The cell of `row` that covers grid column `col`, and its offset in the row. */
function cellCovering(row: PMNode, col: number): { cell: PMNode; offset: number } | null {
  let c = 0
  let found: { cell: PMNode; offset: number } | null = null
  row.forEach((cell, offset) => {
    const span = Number(cell.attrs.colspan) || 1
    if (!found && col >= c && col < c + span) found = { cell, offset }
    c += span
  })
  return found
}

export type WordTableAction = 'insert' | 'addRow' | 'addColumn' | 'deleteRow' | 'deleteColumn' | 'deleteTable'

export function canRunTableAction(editor: Editor, action: WordTableAction): boolean {
  if (!editor.isEditable) return false
  return action === 'insert' ? !cellAt(editor) : !!cellAt(editor)
}

export function runTableAction(editor: Editor, action: WordTableAction): boolean {
  if (action === 'insert') {
    const row = (type: string) => ({ type: 'tableRow', content: [emptyCell(type), emptyCell(type), emptyCell(type)] })
    return editor.chain().focus().insertContent({ type: 'table', content: [row('tableHeader'), row('tableCell'), row('tableCell')] }).run()
  }
  const at = cellAt(editor)
  if (!at) return false
  const { $from, cellDepth, table, tablePos, col } = at
  const schema = editor.schema
  const removeTable = () => editor.chain().focus().deleteRange({ from: tablePos, to: tablePos + table.nodeSize }).run()

  return editor.chain().focus().command(({ tr }) => {
    if (action === 'deleteTable') return false
    if (action === 'addRow' || action === 'deleteRow') {
      const rowStart = $from.before(cellDepth - 1)
      const rowEnd = $from.after(cellDepth - 1)
      if (action === 'deleteRow') {
        if (table.childCount <= 1) return false
        tr.delete(rowStart, rowEnd)
        return true
      }
      const cells: PMNode[] = []
      at.row.forEach((cell) => {
        cells.push(schema.nodes.tableCell!.createAndFill({ colspan: cell.attrs.colspan })!)
      })
      tr.insert(rowEnd, schema.nodes.tableRow!.create(null, cells))
      return true
    }
    // Columns: every row, bottom-up so the positions still to visit stay put.
    const rows: { node: PMNode; pos: number }[] = []
    table.forEach((node, offset) => rows.push({ node, pos: tablePos + 1 + offset }))
    let changed = false
    for (const { node, pos } of rows.reverse()) {
      const hit = cellCovering(node, col)
      if (!hit) continue
      const cellPos = pos + 1 + hit.offset
      if (action === 'addColumn') {
        const type = hit.cell.type.name === 'tableHeader' ? schema.nodes.tableHeader! : schema.nodes.tableCell!
        tr.insert(cellPos + hit.cell.nodeSize, type.createAndFill()!)
        changed = true
      } else if ((Number(hit.cell.attrs.colspan) || 1) > 1) {
        tr.setNodeMarkup(cellPos, undefined, { ...hit.cell.attrs, colspan: Number(hit.cell.attrs.colspan) - 1 })
        changed = true
      } else if (node.childCount > 1) {
        tr.delete(cellPos, cellPos + hit.cell.nodeSize)
        changed = true
      }
    }
    return changed
  }).run() || ((action === 'deleteTable' || action === 'deleteRow' || action === 'deleteColumn') && removeTable())
}
