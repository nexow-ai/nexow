// When a paste is a picture: only when it carries no text. A copied spreadsheet range
// puts a rendered PNG next to its text, and the text is what the user meant to paste.
import { describe, it, expect } from 'vitest'
import { pastedImages } from '~/utils/community/pasteImages'

function paste(opts: { text?: string, files?: File[] }): ClipboardEvent {
  const files = opts.files ?? []
  return {
    clipboardData: {
      getData: (type: string) => (type === 'text/plain' ? (opts.text ?? '') : ''),
      files,
      items: files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f }))
    }
  } as unknown as ClipboardEvent
}

const png = () => new File([new Uint8Array([1])], 'image.png', { type: 'image/png' })

describe('pastedImages', () => {
  it('returns the image of a screenshot paste', () => {
    expect(pastedImages(paste({ files: [png()] }))).toHaveLength(1)
  })

  it('leaves a paste that also carries text to the field', () => {
    expect(pastedImages(paste({ text: 'A1\tB1', files: [png()] }))).toEqual([])
  })

  it('ignores a plain text paste and non-image files', () => {
    expect(pastedImages(paste({ text: 'hello' }))).toEqual([])
    expect(pastedImages(paste({ files: [new File(['x'], 'a.zip', { type: 'application/zip' })] }))).toEqual([])
  })

  it('treats a missing clipboard as nothing', () => {
    expect(pastedImages({ clipboardData: null } as unknown as ClipboardEvent)).toEqual([])
  })
})
