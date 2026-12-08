// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  ASSET_TYPES,
  MAX_ASSETS,
  assetDisplayPath,
  assetFiles,
  assetKindOf,
  assetPathFor,
  assetPointerPath,
  assetSlug,
  codeTree,
  demoTreeKey,
  findAsset,
  isAssetPointerPath,
  makeAssetPointer,
  parseAssetPointer,
  planAssetChange,
  serializePointer,
  withHeadAssets,
  type AssetPointer
} from '~/widgets/assets'
import { ENTRY_PATH, canonicalTree, isValidPath, validateFiles, type WidgetFile } from '~/widgets/files'
import { linkWidgetFiles, linkableFiles } from '~/widgets/moduleGraph'
import { frameKey } from '~/widgets/sandbox'
import { createRepoDraft } from '~/codegen/repoDraft'
import { fileWidgetCode, readFileWidget } from '~/utils/dashboard/fileWidget'
import { scanBusTopics } from '~/widgets/busTopics'

const SHA = 'a'.repeat(64)
const SHA2 = 'b'.repeat(64)
const OWNER = '11111111-2222-3333-4444-555555555555'
const f = (path: string, code: string): WidgetFile => ({ path, code })
const entry = f(ENTRY_PATH, 'export async function render(ctx){ ctx.mount.textContent = "hi" }')

function pdf(sha = SHA, name = 'Q3 report.pdf'): AssetPointer {
  return makeAssetPointer({ name, ext: 'pdf', size: 1234, sha256: sha, owner: OWNER })
}
const pointerFile = (path: string, p: AssetPointer) => f(path, serializePointer(p))

describe('pointer paths', () => {
  it('recognises assets/<name>.<known ext>.json and nothing else', () => {
    expect(isAssetPointerPath('assets/report.pdf.json')).toBe(true)
    expect(isAssetPointerPath('assets/photos/cat.jpeg.json')).toBe(true)
    expect(isAssetPointerPath('assets/data.csv.json')).toBe(true)
    // A data file of the widget's own, not a pointer.
    expect(isAssetPointerPath('assets/config.json')).toBe(false)
    expect(isAssetPointerPath('data/report.pdf.json')).toBe(false)
    expect(isAssetPointerPath('assets/thing.exe.json')).toBe(false)
    expect(isAssetPointerPath('assets/report.pdf')).toBe(false)
  })

  it('maps display paths and pointer paths both ways', () => {
    expect(assetDisplayPath('assets/report.pdf.json')).toBe('assets/report.pdf')
    expect(assetDisplayPath('lib/x.js')).toBe('lib/x.js')
    expect(assetPointerPath('assets/report.pdf')).toBe('assets/report.pdf.json')
    expect(assetPointerPath('assets/report.pdf.json')).toBe('assets/report.pdf.json')
  })

  it('every pointer path the slugger produces is a valid widget path', () => {
    for (const name of ['Q3 Report (final).pdf', '報告.pdf', `${'x'.repeat(300)}.xlsx`, '...docx', 'a.b.c.png']) {
      const ext = name.split('.').pop()!.toLowerCase()
      const path = assetPathFor(name, ext, SHA)
      expect(isValidPath(path), path).toBe(true)
      expect(isAssetPointerPath(path), path).toBe(true)
    }
  })

  it('slugs names legibly, and falls back to the hash for names with no usable letters', () => {
    expect(assetSlug('Q3 Report (final).pdf', 'pdf', SHA)).toBe('Q3-Report-final.pdf')
    expect(assetSlug('報告.pdf', 'pdf', SHA)).toBe(`file-${SHA.slice(0, 8)}.pdf`)
    expect(assetSlug(`${'x'.repeat(300)}.xlsx`, 'xlsx', SHA).length).toBeLessThanOrEqual(65)
  })
})

describe('kinds', () => {
  it('reads the kind from the extension first, the MIME type second', () => {
    expect(assetKindOf({ name: 'a.docx' })).toBe('word')
    expect(assetKindOf({ name: 'a.XLSX' })).toBe('excel')
    expect(assetKindOf({ name: 'a.csv', type: 'application/vnd.ms-excel' })).toBe('excel')
    expect(assetKindOf({ name: 'clip', type: 'video/mp4' })).toBe('video')
    expect(assetKindOf({ name: 'notes.txt', type: 'text/plain' })).toBe('text')
    expect(assetKindOf({ name: 'deck.pptx' })).toBe('slides')
    expect(assetKindOf({ name: 'archive.zip', type: 'application/zip' })).toBeNull()
  })

  it('stores a canonical MIME type per extension', () => {
    expect(ASSET_TYPES.mov!.mime).toBe('video/quicktime')
    expect(ASSET_TYPES.csv!.mime).toBe('text/csv')
  })
})

describe('pointer text', () => {
  it('round-trips and serialises deterministically', () => {
    const p = pdf()
    const text = serializePointer(p)
    expect(parseAssetPointer(text)).toEqual(p)
    // Same pointer built with fields in another order → same bytes (the tree hash depends on it).
    const reordered = { owner: p.owner, ext: p.ext, sha256: p.sha256, size: p.size, mime: p.mime, kind: p.kind, name: p.name, $asset: 1 as const }
    expect(serializePointer(reordered)).toBe(text)
  })

  it('refuses anything that is not a well-formed pointer, and re-derives kind/mime from ext', () => {
    expect(parseAssetPointer('not json')).toBeNull()
    expect(parseAssetPointer('{"$asset":2}')).toBeNull()
    expect(parseAssetPointer(JSON.stringify({ ...pdf(), sha256: 'nope' }))).toBeNull()
    expect(parseAssetPointer(JSON.stringify({ ...pdf(), ext: 'exe' }))).toBeNull()
    expect(parseAssetPointer(JSON.stringify({ ...pdf(), owner: '../../x' }))).toBeNull()
    expect(parseAssetPointer(JSON.stringify({ ...pdf(), size: 1e12 }))).toBeNull()
    const lying = parseAssetPointer(JSON.stringify({ ...pdf(), kind: 'image', mime: 'text/html' }))
    expect(lying?.kind).toBe('pdf')
    expect(lying?.mime).toBe('application/pdf')
  })

  it('passes the same gates a code file passes (no new key for any hop to drop)', () => {
    const tree = [entry, pointerFile('assets/report.pdf.json', pdf())]
    expect(validateFiles(tree)).toBeNull()
  })
})

describe('pointers stay out of the code paths', () => {
  const tree = [entry, pointerFile('assets/report.pdf.json', pdf())]

  it('is not linked into the running document', () => {
    expect(linkableFiles(tree).map((x) => x.path)).toEqual([ENTRY_PATH])
    expect(linkWidgetFiles(tree).ok).toBe(true)
  })

  it('does not change the frame key, so an edit swaps bytes without a remount', () => {
    const edited = [entry, pointerFile('assets/report.pdf.json', pdf(SHA2))]
    expect(frameKey(edited, false)).toBe(frameKey(tree, false))
    expect(frameKey([entry], false)).toBe(frameKey(tree, false))
  })

  it('does not change the demo-data key, and matches the old key for pointer-free trees', () => {
    expect(demoTreeKey(tree)).toBe(canonicalTree([entry]))
    const lib = [entry, f('lib/x.js', 'export const x = 1')]
    expect(demoTreeKey(lib)).toBe(canonicalTree(lib))
    expect(codeTree(tree)).toEqual([entry])
  })

  it('lists and finds assets by either path', () => {
    expect(assetFiles(tree).map((a) => a.displayPath)).toEqual(['assets/report.pdf'])
    expect(findAsset(tree, 'assets/report.pdf')?.pointer.sha256).toBe(SHA)
    expect(findAsset(tree, 'assets/report.pdf.json')?.pointer.sha256).toBe(SHA)
    expect(findAsset(tree, 'assets/other.pdf')).toBeNull()
  })
})

describe('withHeadAssets (a build commit keeps the head\'s files)', () => {
  it('returns a pointer-free result untouched', () => {
    const result = [entry, f('lib/x.js', 'x')]
    expect(withHeadAssets(result, [entry])).toEqual(result)
  })

  it('keeps a file uploaded while the build ran', () => {
    const head = [entry, pointerFile('assets/report.pdf.json', pdf())]
    const out = withHeadAssets([f(ENTRY_PATH, 'new code')], head)
    expect(out.map((x) => x.path)).toEqual([ENTRY_PATH, 'assets/report.pdf.json'])
    expect(out[0]!.code).toBe('new code')
  })

  it('drops a pointer the head no longer has, and replaces an edited one', () => {
    const stale = [entry, pointerFile('assets/old.pdf.json', pdf()), pointerFile('assets/report.pdf.json', pdf())]
    const head = [entry, pointerFile('assets/report.pdf.json', pdf(SHA2))]
    const out = withHeadAssets(stale, head)
    expect(out.map((x) => x.path)).toEqual([ENTRY_PATH, 'assets/report.pdf.json'])
    expect(parseAssetPointer(out[1]!.code)?.sha256).toBe(SHA2)
  })

  it('discards a pointer a build fabricated', () => {
    const out = withHeadAssets([entry, pointerFile('assets/forged.pdf.json', pdf())], [entry])
    expect(out.map((x) => x.path)).toEqual([ENTRY_PATH])
  })
})

describe('planAssetChange', () => {
  const seed = (first: string | null) => fileWidgetCode({ path: first ? assetDisplayPath(first) : '' })

  it('seeds a runnable entry on an empty widget', () => {
    const plan = planAssetChange([], { put: [{ path: 'assets/report.pdf.json', pointer: pdf() }] }, seed)
    expect(plan.error).toBeNull()
    expect(plan.added).toEqual(['assets/report.pdf.json'])
    const index = plan.files!.find((x) => x.path === ENTRY_PATH)!.code
    expect(readFileWidget(index)).toEqual({ path: 'assets/report.pdf' })
  })

  it('keeps an existing program and replaces a changed file', () => {
    const tree = [entry, pointerFile('assets/report.pdf.json', pdf())]
    const plan = planAssetChange(tree, { put: [{ path: 'assets/report.pdf', pointer: pdf(SHA2) }] }, seed)
    expect(plan.replaced).toEqual(['assets/report.pdf.json'])
    expect(plan.files!.find((x) => x.path === ENTRY_PATH)!.code).toBe(entry.code)
  })

  it('refuses a no-op (identical bytes) and removes by display path', () => {
    const tree = [entry, pointerFile('assets/report.pdf.json', pdf())]
    expect(planAssetChange(tree, { put: [{ path: 'assets/report.pdf.json', pointer: pdf() }] }, seed).error).toMatch(/nothing to save/)
    const removed = planAssetChange(tree, { remove: ['assets/report.pdf'] }, seed)
    expect(removed.removed).toEqual(['assets/report.pdf.json'])
    expect(removed.files!.map((x) => x.path)).toEqual([ENTRY_PATH])
  })

  it('caps the number of files a widget holds', () => {
    const many = Array.from({ length: MAX_ASSETS }, (_, i) => pointerFile(`assets/f${i}.pdf.json`, pdf()))
    const plan = planAssetChange([entry, ...many], { put: [{ path: 'assets/one-more.pdf.json', pointer: pdf(SHA2) }] }, seed)
    expect(plan.error).toMatch(String(MAX_ASSETS))
  })
})

describe('the builder cannot touch pointers', () => {
  const tree = [entry, pointerFile('assets/report.pdf.json', pdf())]

  it('refuses write, edit, delete and move-from', () => {
    const d = createRepoDraft(tree)
    expect(d.apply('write_file', { path: 'assets/report.pdf.json', content: '{}' })).toMatch(/pointer to the uploaded file/)
    expect(d.apply('write_file', { path: 'assets/new.png.json', content: '{}' })).toMatch(/pointer to the uploaded file/)
    expect(d.apply('edit_file', { path: 'assets/report.pdf.json', old_string: '"$asset"', new_string: '"x"' })).toMatch(/pointer to the uploaded file/)
    expect(d.apply('delete_file', { path: 'assets/report.pdf.json' })).toMatch(/pointer to the uploaded file/)
    expect(d.apply('move_file', { from: 'assets/report.pdf.json', to: 'assets/x.json' })).toMatch(/pointer to the uploaded file/)
    expect(d.snapshot()).toEqual(tree)
  })

  it('still lets it write ordinary data files under assets/', () => {
    const d = createRepoDraft(tree)
    expect(d.apply('write_file', { path: 'assets/config.json', content: '{"a":1}' })).toContain('Created assets/config.json')
  })
})

describe('the File widget starter', () => {
  it('round-trips, and anything else is not one', () => {
    const code = fileWidgetCode({ path: 'assets/report.pdf' })
    expect(readFileWidget(code)).toEqual({ path: 'assets/report.pdf' })
    expect(readFileWidget(`${code}\n// edited`)).toBeNull()
    expect(readFileWidget('export function render(ctx){ ctx.embed.file("assets/report.pdf") }')).toBeNull()
  })

  it('is wireable, and the pre-wiring one-liner still reads as a File widget', () => {
    const code = fileWidgetCode({ path: 'assets/report.pdf' })
    expect(scanBusTopics(code).emits).toEqual(['file'])
    const legacy = code.replace(/ {2}\/\/ Wires:[\s\S]*?ctx\.files\.onChange\(share\);\n/, '')
    expect(legacy).not.toContain('ctx.emit')
    expect(readFileWidget(legacy)).toEqual({ path: 'assets/report.pdf' })
  })
})

describe('the Code tab shows files as themselves', () => {
  it('labels a pointer with the file name and a kind icon', async () => {
    const { buildFileTree } = await import('~/widgets/fileTree')
    const tree = buildFileTree([entry, pointerFile('assets/report.pdf.json', pdf())])
    const dir = tree.find((n) => n.kind === 'dir')!
    expect(dir.label).toBe('assets')
    expect(dir.children![0]!.label).toBe('report.pdf')
    expect(dir.children![0]!.path).toBe('assets/report.pdf.json')
    expect(dir.children![0]!.icon).toBe('i-lucide-file-text')
  })

  it('zips an uploaded file as its own bytes', async () => {
    const { zipTextFiles } = await import('~/widgets/zip')
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff])
    const zip = zipTextFiles([{ path: 'index.js', text: 'x' }, { path: 'assets/report.pdf', text: '', data: bytes }])
    // The stored (method 0) body appears verbatim in the archive.
    const hay = Array.from(zip).join(',')
    expect(hay).toContain(Array.from(bytes).join(','))
  })
})
