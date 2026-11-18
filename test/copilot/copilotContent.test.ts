// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { contentToolDef, makeContentExecutor, bytesToDataUri, type ContentDeps, type ContentHost, type DownloadedFile } from '~/copilot/copilotContent'
import { writeXlsx, buildBook } from '~/files/sheetBuild'
import { SheetBook } from '~/files/sheetModel'
import { APP_TOOL_PLACE, browserCallTimeoutMs, isNonIdempotent, needsConfirm } from '~/copilot/appActions'
import type { BoardElement } from '~/utils/dashboard/boardElement'

// 1×1 PNG header + padding: enough for the docx converter's image sniffing.
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0, 0, 0])
const file = (over: Partial<DownloadedFile> = {}): DownloadedFile => ({ blob: new Blob([PNG], { type: 'image/png' }), name: 'cat.png', ext: 'png', kind: 'image', ...over })

const note: BoardElement = { id: 'n1', kind: 'note', fx: 0.1, fy: 0.1, fw: 0.2, fh: 0.2 }

function host(over: Partial<ContentDeps> = {}, elements: BoardElement[] = [note]) {
  const content: ContentDeps = {
    addFile: vi.fn(async (_b: Blob, name: string) => ({ widgetId: 'w9', title: name.replace(/\.\w+$/, '') })),
    download: vi.fn(async () => file()),
    publish: vi.fn(async () => 'https://cdn.example/pub/cat.png'),
    addSite: vi.fn(async () => 'site1'),
    readSheet: vi.fn(async () => null),
    replaceFile: vi.fn(async () => null),
    ...over
  }
  const apply = vi.fn((plan: { adds: unknown[], updates: unknown[], removes: unknown[] }) => ({ ids: plan.adds.map((_, i) => `el${i}`), updated: plan.updates.length, removed: plan.removes.length }))
  const h = {
    content,
    tree: () => ({ activeWorkspaceId: 'ws', activeScreenId: 's', workspaces: [{ id: 'ws', name: 'W', screens: [{ id: 's', name: 'S', widgets: [{ id: 'sheet1', title: 'Budget' }] }] }] }),
    elements: { list: () => elements, canvas: () => ({ w: 1000, h: 500 }), apply }
  } as unknown as ContentHost
  return { h, content, apply, run: makeContentExecutor(h) }
}

describe('add_content wiring', () => {
  it('is a static browser tool; every op is non-idempotent and slow-timeout', () => {
    const def = contentToolDef()
    expect(def.name).toBe('add_content')
    expect(JSON.stringify(def)).not.toContain('Budget')
    expect(APP_TOOL_PLACE.add_content).toBe('browser')
    expect(isNonIdempotent('add_content', { op: 'site' })).toBe(true)
    expect(needsConfirm('add_content', { op: 'doc' })).toBe(false)
    expect(browserCallTimeoutMs('add_content', {})).toBe(90_000)
  })
})

describe('add_content sheet', () => {
  it('stores a real xlsx named after the title and reports counts and warnings', async () => {
    const { run, content } = host()
    const res = await run({ op: 'sheet', title: 'Q1 / Budget', sheets: [{ name: 'Costs', rows: [['Item', 'Cost'], ['Rent', 1200], ['Tax', '=SUM(B2:B2)'], ['bad', '=SUM(((']] }] })
    const [blob, name] = vi.mocked(content.addFile).mock.calls[0]!
    expect(name).toBe('Q1 Budget.xlsx')
    expect(new Uint8Array(await blob.arrayBuffer())[0]).toBe(0x50)
    expect(res.content).toMatch(/spreadsheet "Q1 Budget"/)
    expect(res.content).toMatch(/widget w9/)
    expect(res.content).toMatch(/Warning: Formula did not parse/)
  })

  it('errors on empty input and on a locked screen', async () => {
    await expect(host().run({ op: 'sheet', sheets: [] })).rejects.toThrow(/non-empty/)
    await expect(host({ addFile: vi.fn(async () => null) }).run({ op: 'sheet', sheets: [{ name: 'A', rows: [['x']] }] })).rejects.toThrow(/locked/)
  })
})

describe('add_content sheet_edit', () => {
  async function sheetFile(ext = 'xlsx') {
    const blob = writeXlsx(XLSX, buildBook([{ name: 'Costs', rows: [['Item', 'Cost'], ['Rent', 1200]] }]))
    return { bytes: await blob.arrayBuffer(), name: `budget.${ext}`, path: `assets/budget.${ext}.json`, ext }
  }

  it('sets cells and appends rows, then replaces the file as a new version', async () => {
    const { run, content } = host({ readSheet: vi.fn(async () => sheetFile()) })
    const res = await run({ op: 'sheet_edit', widget: 'sheet1', cells: [{ at: 'b2', value: 1500 }, { at: 'nonsense', value: 1 }], append_rows: [['Food', '300'], ['Total', '=SUM(B2:B3)']] })
    expect(res.content).toMatch(/5 cells written/)
    expect(res.content).toMatch(/Skipped "nonsense"/)
    const [id, path, blob, name] = vi.mocked(content.replaceFile).mock.calls[0]!
    expect([id, path, name]).toEqual(['sheet1', 'assets/budget.xlsx.json', 'budget.xlsx'])
    const book = SheetBook.fromWorkbook(XLSX.read(await blob.arrayBuffer(), { type: 'array' }))
    expect(book.text(0, 1, 1)).toBe('1500')
    expect(book.text(0, 2, 0)).toBe('Food')
    expect(Number(book.cell(0, 3, 1)?.v)).toBeCloseTo(1800)
  })

  it('refuses a missing widget, a non-sheet widget, an unknown tab, old .xls and empty edits', async () => {
    await expect(host().run({ op: 'sheet_edit', cells: [] })).rejects.toThrow(/needs widget/)
    await expect(host().run({ op: 'sheet_edit', widget: 'sheet1', cells: [{ at: 'A1', value: 1 }] })).rejects.toThrow(/does not hold a spreadsheet/)
    await expect(host({ readSheet: vi.fn(async () => sheetFile()) }).run({ op: 'sheet_edit', widget: 'sheet1', sheet: 'Nope', cells: [{ at: 'A1', value: 1 }] })).rejects.toThrow(/No sheet named/)
    await expect(host({ readSheet: vi.fn(async () => sheetFile('xls')) }).run({ op: 'sheet_edit', widget: 'sheet1', cells: [{ at: 'A1', value: 1 }] })).rejects.toThrow(/\.xlsx and \.csv/)
    await expect(host({ readSheet: vi.fn(async () => sheetFile()) }).run({ op: 'sheet_edit', widget: 'sheet1' })).rejects.toThrow(/needs cells/)
  })

  it('surfaces a storage error from the replace', async () => {
    const { run } = host({ readSheet: vi.fn(async () => sheetFile()), replaceFile: vi.fn(async () => 'This widget was published compiled.') })
    await expect(run({ op: 'sheet_edit', widget: 'sheet1', cells: [{ at: 'A1', value: 1 }] })).rejects.toThrow(/compiled/)
  })
})

describe('add_content doc', () => {
  it('writes a .docx, embedding downloaded PNG/JPEG images and dropping the rest', async () => {
    const download = vi.fn(async (url: string) => (url.includes('logo') ? file() : file({ ext: 'webp', name: 'x.webp' })))
    const { run, content } = host({ download })
    const res = await run({ op: 'doc', title: 'Report', markdown: '# Hi\n\n![logo](https://a.dev/logo.png)\n\n![wp](https://a.dev/pic.webp)\n\n![http](http://a.dev/x.png)\n\nBody **bold**.' })
    const [blob, name] = vi.mocked(content.addFile).mock.calls[0]!
    expect(name).toBe('Report.docx')
    expect(blob.size).toBeGreaterThan(2000)
    expect(download).toHaveBeenCalledTimes(2) // the http:// one is never requested
    expect(res.content).toMatch(/with 1 image/)
    expect(res.content).toMatch(/\.webp/)
    expect(res.content).toMatch(/only https image URLs|left out/)
  })

  it('needs text, and survives a failed image download', async () => {
    await expect(host().run({ op: 'doc', markdown: '   ' })).rejects.toThrow(/needs markdown/)
    const { run } = host({ download: vi.fn(async () => { throw new Error('boom') }) })
    const res = await run({ op: 'doc', markdown: '![a](https://a.dev/a.png)\n\ntext' })
    expect(res.content).toMatch(/could not be downloaded \(boom\)/)
  })
})

describe('add_content media', () => {
  it('rejects non-https URLs before downloading', async () => {
    const { run, content } = host()
    await expect(run({ op: 'media', url: 'http://a.dev/x.png' })).rejects.toThrow(/https/)
    await expect(run({ op: 'media' })).rejects.toThrow(/needs a url/)
    expect(content.download).not.toHaveBeenCalled()
  })

  it('adds an image as a board element with its public URL by default', async () => {
    const { run, apply, content } = host()
    const res = await run({ op: 'media', url: 'https://a.dev/cat.png' })
    expect(content.publish).toHaveBeenCalledTimes(1)
    const plan = apply.mock.calls[0]![0] as { adds: Array<{ element: BoardElement }> }
    expect(plan.adds[0]!.element).toMatchObject({ kind: 'image', src: 'https://cdn.example/pub/cat.png' })
    expect(res.content).toMatch(/to the board as element el0/)
    expect(content.addFile).not.toHaveBeenCalled()
  })

  it('adds a video element, or a File widget when asked', async () => {
    const vid = file({ kind: 'video', ext: 'mp4', name: 'clip.mp4', blob: new Blob([PNG], { type: 'video/mp4' }) })
    const a = host({ download: vi.fn(async () => vid) })
    await a.run({ op: 'media', url: 'https://a.dev/clip.mp4' })
    expect((a.apply.mock.calls[0]![0] as { adds: Array<{ element: BoardElement }> }).adds[0]!.element.kind).toBe('video')
    const b = host({ download: vi.fn(async () => vid) })
    await b.run({ op: 'media', url: 'https://a.dev/clip.mp4', as: 'widget' })
    expect(b.content.addFile).toHaveBeenCalledWith(vid.blob, 'clip.mp4')
    expect(b.apply).not.toHaveBeenCalled()
  })

  it('sends a PDF to a File widget, titled when asked', async () => {
    const { run, content } = host({ download: vi.fn(async () => file({ kind: 'pdf', ext: 'pdf', name: 'paper.pdf' })) })
    const res = await run({ op: 'media', url: 'https://a.dev/paper.pdf', title: 'The paper' })
    expect(content.addFile).toHaveBeenCalledWith(expect.any(Blob), 'The paper.pdf')
    expect(res.content).toMatch(/\(pdf\)/)
  })

  it('puts a picture INTO a sticky note, and refuses non-notes and non-visual files', async () => {
    const { run, apply } = host()
    const res = await run({ op: 'media', url: 'https://a.dev/cat.png', note: 'n1' })
    const plan = apply.mock.calls[0]![0] as { updates: Array<{ id: string, patch: { media?: unknown } }> }
    expect(plan.updates[0]).toMatchObject({ id: 'n1', patch: { media: { kind: 'image', src: 'https://cdn.example/pub/cat.png' } } })
    expect(res.content).toMatch(/into the sticky note n1/)
    await expect(run({ op: 'media', url: 'https://a.dev/cat.png', note: 'ghost' })).rejects.toThrow(/No sticky note/)
    const rect = host({}, [{ ...note, kind: 'rect' }])
    await expect(rect.run({ op: 'media', url: 'https://a.dev/cat.png', note: 'n1' })).rejects.toThrow(/No sticky note/)
    const pdf = host({ download: vi.fn(async () => file({ kind: 'pdf', ext: 'pdf', name: 'p.pdf' })) })
    await expect(pdf.run({ op: 'media', url: 'https://a.dev/p.pdf', note: 'n1' })).rejects.toThrow(/picture or a clip/)
  })

  it('reports a refused download and a locked screen', async () => {
    await expect(host({ download: vi.fn(async () => { throw new Error('That URL is not an image, video or PDF a widget can hold') }) }).run({ op: 'media', url: 'https://a.dev/page' })).rejects.toThrow(/not an image/)
    const h = host()
    ;(h.h.elements.apply as ReturnType<typeof vi.fn>).mockReturnValueOnce(null)
    await expect(h.run({ op: 'media', url: 'https://a.dev/cat.png' })).rejects.toThrow(/locked/)
  })
})

describe('add_content site', () => {
  it('opens an https site and refuses others', async () => {
    const { run, content } = host()
    const res = await run({ op: 'site', url: 'https://example.com/docs', title: 'Docs' })
    expect(content.addSite).toHaveBeenCalledWith('https://example.com/docs', 'Docs')
    expect(res.content).toMatch(/example\.com/)
    await expect(run({ op: 'site', url: 'javascript:alert(1)' })).rejects.toThrow()
    await expect(run({ op: 'site', url: 'http://example.com' })).rejects.toThrow(/https/)
    await expect(host({ addSite: vi.fn(async () => null) }).run({ op: 'site', url: 'https://example.com' })).rejects.toThrow(/locked/)
  })

  it('warns when the account cannot show web pages', async () => {
    const res = await host({ webEmbedAllowed: () => false }).run({ op: 'site', url: 'https://example.com' })
    expect(res.content).toMatch(/Lite plan/)
    expect((await host({ webEmbedAllowed: () => true }).run({ op: 'site', url: 'https://example.com' })).content).not.toMatch(/Lite/)
  })

  it('rejects an unknown op', async () => {
    await expect(host().run({ op: 'wobble' })).rejects.toThrow(/needs op/)
  })
})

describe('bytesToDataUri', () => {
  it('encodes large buffers without blowing the argument limit', () => {
    const uri = bytesToDataUri(new Uint8Array(300_000).fill(65), 'image/png')
    expect(uri.startsWith('data:image/png;base64,QUFB')).toBe(true)
    expect(uri.length).toBe('data:image/png;base64,'.length + 400_000)
  })
})
