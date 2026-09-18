// Files staged on the widget composer: what gets accepted, what gets refused, and
// the Anthropic content blocks they become. Image downscaling is a no-op here —
// happy-dom has no canvas — so a staged image keeps its original data URL.

import { describe, it, expect, beforeEach } from 'vitest'
import * as XLSX from 'xlsx'
import {
  attachmentBlocks,
  toChatAttachment,
  useWidgetChatAttachments,
  MAX_ATTACHMENTS,
  MAX_TEXT_CHARS,
  type StagedAttachment
} from '~/composables/widgets/useWidgetChatAttachments'

/** A File the happy-dom FileReader can actually read. */
function file(name: string, type: string, body = 'hello'): File {
  return new File([body], name, { type })
}

/** A real workbook, written by the same library the composable parses with. */
function xlsxFile(sheets: Record<string, (string | number)[][]>, name = 'data.xlsx', type = ''): File {
  const wb = XLSX.utils.book_new()
  for (const [sheetName, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), sheetName)
  }
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
  return new File([buf], name, { type })
}

function fresh(widgetId = 'w1') {
  return useWidgetChatAttachments(widgetId)
}

beforeEach(() => {
  // Each test starts from an empty staging area for both widgets it may touch.
  fresh('w1').clear()
  fresh('w2').clear()
})

describe('useWidgetChatAttachments', () => {
  it('stages an image, a PDF and a markdown note', async () => {
    const a = fresh()
    const { accepted, rejected } = await a.addFiles([
      file('mock.png', 'image/png'),
      file('spec.pdf', 'application/pdf'),
      file('brief.md', 'text/markdown', '# Brief')
    ])

    expect(rejected).toEqual([])
    expect(accepted.map((x) => x.kind)).toEqual(['image', 'pdf', 'text'])
    expect(a.staged.value).toHaveLength(3)
    // Text is inlined as decoded text; binaries carry base64 (no data: prefix).
    expect(a.staged.value[2]!.text).toBe('# Brief')
    expect(a.staged.value[0]!.data).not.toContain('data:')
  })

  it('shares one inlined-text budget across the turn, not one cap per file', async () => {
    const a = fresh()
    const half = Math.floor(MAX_TEXT_CHARS * 0.6)
    await a.addFiles([file('a.csv', 'text/csv', 'x'.repeat(half))])
    // The second file only gets what the first left — four files each under a
    // per-file cap is the same prompt to the model as one file over it.
    await a.addFiles([file('b.csv', 'text/csv', 'x'.repeat(half))])
    const total = a.staged.value.reduce((n, x) => n + (x.text?.length ?? 0), 0)
    expect(a.staged.value).toHaveLength(2)
    expect(total).toBe(MAX_TEXT_CHARS)
    // With the budget spent, a third text file is refused rather than silently empty.
    const { rejected } = await a.addFiles([file('c.csv', 'text/csv', 'more')])
    expect(rejected).toEqual([{ name: 'c.csv', reason: 'tooLarge' }])
  })

  it('classifies by extension when the browser reports no MIME type', async () => {
    const a = fresh()
    await a.addFiles([file('notes.md', ''), file('report.pdf', '')])
    expect(a.staged.value.map((x) => x.kind)).toEqual(['text', 'pdf'])
  })

  it('refuses a file the model cannot read, and keeps the rest', async () => {
    const a = fresh()
    const { accepted, rejected } = await a.addFiles([file('archive.zip', 'application/zip'), file('ok.png', 'image/png')])
    expect(rejected).toEqual([{ name: 'archive.zip', reason: 'unsupported' }])
    expect(accepted).toHaveLength(1)
    expect(a.staged.value).toHaveLength(1)
  })

  it('caps how many files ride one turn', async () => {
    const a = fresh()
    const many = Array.from({ length: MAX_ATTACHMENTS + 2 }, (_, i) => file(`shot-${i}.png`, 'image/png'))
    const { rejected } = await a.addFiles(many)
    expect(a.staged.value).toHaveLength(MAX_ATTACHMENTS)
    expect(rejected).toHaveLength(2)
    expect(rejected.every((r) => r.reason === 'tooMany')).toBe(true)
  })

  it('removes one file and clears the rest', async () => {
    const a = fresh()
    await a.addFiles([file('one.png', 'image/png'), file('two.png', 'image/png')])
    a.remove(a.staged.value[0]!.id)
    expect(a.staged.value.map((x) => x.name)).toEqual(['two.png'])
    a.clear()
    expect(a.staged.value).toEqual([])
  })

  it('flattens an Excel workbook to CSV text, staged like a picked .csv', async () => {
    const a = fresh()
    const { accepted, rejected } = await a.addFiles([
      xlsxFile({ Ventes: [['mois', 'total'], ['jan', 120], ['fev', 90]] })
    ])
    expect(rejected).toEqual([])
    expect(accepted).toHaveLength(1)
    const att = a.staged.value[0]!
    expect(att.kind).toBe('text')
    expect(att.mediaType).toBe('text/csv')
    expect(att.name).toBe('data.xlsx')
    expect(att.text).toContain('mois,total')
    expect(att.text).toContain('jan,120')
    // Single sheet: no header noise for the model to trip on.
    expect(att.text).not.toContain('# Sheet:')
  })

  it('labels each sheet of a multi-sheet workbook so the model can cite them', async () => {
    const a = fresh()
    await a.addFiles([xlsxFile({ Q1: [['a', 1]], Q2: [['b', 2]] })])
    const text = a.staged.value[0]!.text!
    expect(text).toContain('# Sheet: Q1')
    expect(text).toContain('# Sheet: Q2')
  })

  it('refuses a corrupt workbook as unreadable, not as unsupported', async () => {
    const a = fresh()
    // Zip magic bytes followed by garbage — SheetJS throws on this, while a plain
    // text body named .xlsx would be leniently parsed as CSV.
    const corrupt = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8])
    const { rejected } = await a.addFiles([new File([corrupt], 'bad.xlsx', { type: '' })])
    expect(rejected).toEqual([{ name: 'bad.xlsx', reason: 'readFailed' }])
    expect(a.staged.value).toEqual([])
  })

  it('keeps staging per widget — a build in one box cannot borrow the other’s files', async () => {
    await fresh('w1').addFiles([file('w1.png', 'image/png')])
    expect(fresh('w2').staged.value).toEqual([])
    expect(fresh('w1').staged.value).toHaveLength(1)
  })
})

describe('attachmentBlocks', () => {
  const image: StagedAttachment = { id: '1', kind: 'image', name: 'a.png', mediaType: 'image/png', data: 'AAAA' }
  const pdf: StagedAttachment = { id: '2', kind: 'pdf', name: 'b.pdf', mediaType: 'application/pdf', data: 'BBBB' }
  const note: StagedAttachment = { id: '3', kind: 'text', name: 'c.md', mediaType: 'text/markdown', data: '', text: '# hi' }

  it('maps each kind to the block the API expects', () => {
    const blocks = attachmentBlocks([image, pdf, note]) as Record<string, any>[]
    expect(blocks[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } })
    expect(blocks[1]).toEqual({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'BBBB' } })
    // A text file is inlined with its filename so the model can cite it.
    expect(blocks[2]!.type).toBe('text')
    expect(blocks[2]!.text).toContain('c.md')
    expect(blocks[2]!.text).toContain('# hi')
  })

  it('skips an entry with nothing to send', () => {
    expect(attachmentBlocks([{ ...image, data: '' }])).toEqual([])
  })
})

describe('toChatAttachment', () => {
  it('drops the bytes — the widget record only ever stores metadata', () => {
    const stored = toChatAttachment({
      id: '1',
      kind: 'image',
      name: 'a.png',
      mediaType: 'image/png',
      size: 120,
      data: 'AAAA',
      url: 'data:image/png;base64,AAAA'
    })
    expect(stored).toEqual({ id: '1', kind: 'image', name: 'a.png', mediaType: 'image/png', size: 120 })
  })
})
