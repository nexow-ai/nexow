import { describe, expect, it, vi } from 'vitest'
import {
  claimDashboardImagePasteEvent,
  clipboardImageFiles,
  dashboardImageFileExtension,
  dashboardMediaFileExtension,
  dashboardMediaKind,
  dashboardVideoFileExtension,
  isDashboardImageFile,
  isDashboardVideoFile,
  isEditablePasteTarget
} from '~/utils/dashboard/mediaInput'

describe('dashboard media input helpers', () => {
  it('accepts dashboard image files by mime type or known extension', () => {
    expect(isDashboardImageFile(new File(['x'], 'clip', { type: 'image/png' }))).toBe(true)
    expect(isDashboardImageFile(new File(['x'], 'photo.jpeg', { type: '' }))).toBe(true)
    expect(isDashboardImageFile(new File(['x'], 'notes.txt', { type: 'text/plain' }))).toBe(false)
  })

  it('accepts dashboard video files by mime type or known extension', () => {
    expect(isDashboardVideoFile(new File(['x'], 'clip', { type: 'video/mp4' }))).toBe(true)
    expect(isDashboardVideoFile(new File(['x'], 'take.mov', { type: '' }))).toBe(true)
    expect(isDashboardVideoFile(new File(['x'], 'notes.txt', { type: 'text/plain' }))).toBe(false)
  })

  it('uses the safest image extension for uploaded clipboard files', () => {
    expect(dashboardImageFileExtension(new File(['x'], 'clip', { type: 'image/webp' }))).toBe('webp')
    expect(dashboardImageFileExtension(new File(['x'], 'Screenshot 2026.07.14.png', { type: '' }))).toBe('png')
    expect(dashboardImageFileExtension(new File(['x'], 'clipboard', { type: '' }))).toBe('png')
  })

  it('uses the safest video / media extension for uploads', () => {
    expect(dashboardVideoFileExtension(new File(['x'], 'clip', { type: 'video/quicktime' }))).toBe('mov')
    expect(dashboardVideoFileExtension(new File(['x'], 'take.webm', { type: '' }))).toBe('webm')
    expect(dashboardMediaFileExtension(new File(['x'], 'pic.png', { type: 'image/png' }))).toBe('png')
    expect(dashboardMediaFileExtension(new File(['x'], 'clip.mp4', { type: 'video/mp4' }))).toBe('mp4')
    expect(dashboardMediaFileExtension(new File(['x'], 'notes.pdf', { type: 'application/pdf' }))).toBe('pdf')
    expect(dashboardMediaFileExtension(new File(['x'], 'song.mp3', { type: 'audio/mpeg' }))).toBe('mp3')
    expect(dashboardMediaFileExtension(new File(['x'], 'book.docx', { type: '' }))).toBe('docx')
  })

  it('classifies the empty-hero media tile’s file types and refuses the rest', () => {
    expect(dashboardMediaKind(new File(['x'], 'photo.png', { type: 'image/png' }))).toBe('image')
    expect(dashboardMediaKind(new File(['x'], 'clip.mp4', { type: 'video/mp4' }))).toBe('video')
    expect(dashboardMediaKind(new File(['x'], 'song.mp3', { type: '' }))).toBe('audio')
    expect(dashboardMediaKind(new File(['x'], 'take.wav', { type: 'audio/wav' }))).toBe('audio')
    expect(dashboardMediaFileExtension(new File(['x'], 'take.flac', { type: '' }))).toBe('flac')
    expect(dashboardMediaKind(new File(['x'], 'brief.pdf', { type: 'application/pdf' }))).toBe('pdf')
    expect(dashboardMediaKind(new File(['x'], 'memo.docx', { type: '' }))).toBe('word')
    expect(dashboardMediaKind(new File(['x'], 'sheet.xlsx', { type: '' }))).toBe('excel')
    expect(dashboardMediaKind(new File(['x'], 'notes.txt', { type: 'text/plain' }))).toBeNull()
  })

  it('reads copied images from clipboard file lists', () => {
    const png = new File(['x'], 'clip.png', { type: 'image/png' })
    const text = new File(['x'], 'notes.txt', { type: 'text/plain' })

    expect(clipboardImageFiles({ files: [png, text] })).toEqual([png])
  })

  it('falls back to clipboard items when the file list is empty', () => {
    const gif = new File(['x'], 'animation.gif', { type: 'image/gif' })
    const text = new File(['x'], 'notes.txt', { type: 'text/plain' })

    const files = clipboardImageFiles({
      files: [],
      items: [
        { kind: 'file', type: 'text/plain', getAsFile: () => text },
        { kind: 'file', type: 'image/gif', getAsFile: () => gif }
      ]
    })

    expect(files).toEqual([gif])
  })

  it('does not hijack paste while editing text or code', () => {
    document.body.innerHTML = `
      <input id="field" />
      <div id="editor" class="cm-editor"><span id="code">code</span></div>
      <div id="plain"><span id="target">plain</span></div>
    `

    expect(isEditablePasteTarget(document.getElementById('field'))).toBe(true)
    expect(isEditablePasteTarget(document.getElementById('code'))).toBe(true)
    expect(isEditablePasteTarget(document.getElementById('target'))).toBe(false)
  })

  it('claims each dashboard image paste event only once', () => {
    const event = new Event('paste', { cancelable: true }) as ClipboardEvent
    const stopImmediatePropagation = vi.fn()
    Object.defineProperty(event, 'stopImmediatePropagation', { value: stopImmediatePropagation })

    expect(claimDashboardImagePasteEvent(event)).toBe(true)
    expect(event.defaultPrevented).toBe(true)
    expect(stopImmediatePropagation).toHaveBeenCalledTimes(1)
    expect(claimDashboardImagePasteEvent(event)).toBe(false)
  })
})
