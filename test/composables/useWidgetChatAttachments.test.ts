// Files staged on the widget composer: what gets accepted, what gets refused, and
// the Anthropic content blocks they become. Image downscaling is a no-op here —
// happy-dom has no canvas — so a staged image keeps its original data URL.

import { describe, it, expect, beforeEach } from 'vitest'
import {
  attachmentBlocks,
  toChatAttachment,
  useWidgetChatAttachments,
  MAX_ATTACHMENTS,
  type StagedAttachment
} from '~/composables/widgets/useWidgetChatAttachments'

/** A File the happy-dom FileReader can actually read. */
function file(name: string, type: string, body = 'hello'): File {
  return new File([body], name, { type })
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
