// @vitest-environment happy-dom
// The Word editor's whole round trip with a real Tiptap editor: .docx → mammoth HTML → the
// editor (StarterKit + inline base64 images + ~/files/wordTable) → JSON → .docx again.
import { describe, it, expect, afterEach } from 'vitest'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import Image from '@tiptap/extension-image'
import mammoth from 'mammoth'
import { canRunTableAction, runTableAction, wordTableExtensions } from '~/files/wordTable'
import { tiptapToDocx, type TiptapNode } from '~/files/docxConvert'
import { MAMMOTH_STYLE_MAP } from '~/files/docxInspect'

const PNG_2x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAEklEQVR4nGP4z8DwHwyBNMN/AE5ZBfu7sAEJAAAAAElFTkSuQmCC'

let editors: Editor[] = []
afterEach(() => {
  editors.forEach((e) => e.destroy())
  editors = []
})

function editorWith(html: string): Editor {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: [
      StarterKit.configure({ trailingNode: false }),
      Image.configure({ inline: true, allowBase64: true }),
      ...wordTableExtensions
    ],
    content: html
  })
  editors.push(editor)
  return editor
}

async function docxToHtml(blob: Blob): Promise<string> {
  const result = await mammoth.convertToHtml({ buffer: Buffer.from(await blob.arrayBuffer()) }, { styleMap: MAMMOTH_STYLE_MAP })
  return result.value
}

const t = (text: string, ...marks: string[]): TiptapNode => ({ type: 'text', text, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) })
const p = (...content: TiptapNode[]): TiptapNode => ({ type: 'paragraph', content })
const cell = (type: string, text: string): TiptapNode => ({ type, content: [p(t(text))] })

describe('Word editor round trip', () => {
  it('is stable: docx → editor → docx reads back the same', async () => {
    const source: TiptapNode = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [t('Plan')] },
        p(t('Some '), t('bold', 'bold'), t(' and '), t('underlined', 'underline'), t(' words.')),
        { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('one'))] }, { type: 'listItem', content: [p(t('two'))] }] },
        {
          type: 'table',
          content: [
            { type: 'tableRow', content: [cell('tableHeader', 'Name'), cell('tableHeader', 'Qty')] },
            { type: 'tableRow', content: [cell('tableCell', 'Apples'), cell('tableCell', '3')] }
          ]
        },
        { type: 'blockquote', content: [p(t('Quoted'))] },
        p(t('Picture: '), { type: 'image', attrs: { src: PNG_2x1, alt: 'dot' } })
      ]
    }
    const firstHtml = await docxToHtml(await tiptapToDocx(source))
    const editor = editorWith(firstHtml)
    const json = editor.getJSON() as TiptapNode
    // The editor kept the table and the inline picture.
    expect(json.content?.some((n) => n.type === 'table')).toBe(true)
    expect(JSON.stringify(json)).toContain('"type":"image"')
    expect(JSON.stringify(json)).toContain('"type":"tableHeader"')
    const secondHtml = await docxToHtml(await tiptapToDocx(json))
    expect(secondHtml).toBe(firstHtml)
  })
})

describe('table commands', () => {
  const html = '<table><tr><th><p>A</p></th><th><p>B</p></th></tr><tr><td><p>1</p></td><td><p>2</p></td></tr></table><p>after</p>'

  function cellTexts(editor: Editor): string[][] {
    const table = ((editor.getJSON() as TiptapNode).content ?? []).find((n) => n.type === 'table')
    return (table?.content ?? []).map((row) => (row.content ?? []).map((c) => c.content?.[0]?.content?.[0]?.text ?? ''))
  }

  function caretIn(editor: Editor, text: string) {
    let at = -1
    editor.state.doc.descendants((node, pos) => {
      if (at < 0 && node.isText && node.text === text) at = pos
    })
    editor.commands.setTextSelection(at)
  }

  it('parses a table and only offers row/column actions inside one', () => {
    const editor = editorWith(html)
    expect(cellTexts(editor)).toEqual([['A', 'B'], ['1', '2']])
    caretIn(editor, 'after')
    expect(canRunTableAction(editor, 'insert')).toBe(true)
    expect(canRunTableAction(editor, 'addRow')).toBe(false)
    caretIn(editor, '1')
    expect(canRunTableAction(editor, 'insert')).toBe(false)
    expect(canRunTableAction(editor, 'addRow')).toBe(true)
  })

  it('adds and deletes rows and columns', () => {
    const editor = editorWith(html)
    caretIn(editor, '1')
    runTableAction(editor, 'addRow')
    expect(cellTexts(editor)).toEqual([['A', 'B'], ['1', '2'], ['', '']])
    caretIn(editor, 'A')
    runTableAction(editor, 'addColumn')
    expect(cellTexts(editor)).toEqual([['A', '', 'B'], ['1', '', '2'], ['', '', '']])
    caretIn(editor, 'B')
    runTableAction(editor, 'deleteColumn')
    expect(cellTexts(editor)).toEqual([['A', ''], ['1', ''], ['', '']])
    caretIn(editor, '1')
    runTableAction(editor, 'deleteRow')
    expect(cellTexts(editor)).toEqual([['A', ''], ['', '']])
  })

  it('removes the table with its last row, and inserts a new one', () => {
    const editor = editorWith('<table><tr><td><p>only</p></td></tr></table><p>after</p>')
    caretIn(editor, 'only')
    runTableAction(editor, 'deleteRow')
    expect(editor.getJSON().content?.some((n) => n.type === 'table')).toBe(false)
    caretIn(editor, 'after')
    runTableAction(editor, 'insert')
    expect(cellTexts(editor)).toEqual([['', '', ''], ['', '', ''], ['', '', '']])
  })
})
