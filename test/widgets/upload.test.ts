import { describe, it, expect } from 'vitest'
import { describeUpload, planUpload, uploadPath } from '~/widgets/upload'
import { DOCS_DIR, README_PATH } from '~/widgets/docs'
import { MAX_FILE_CHARS, MAX_FILES, type WidgetFile } from '~/widgets/files'

const tree: WidgetFile[] = [
  { path: 'index.js', code: 'export async function render(){}' },
  { path: 'lib/format.js', code: 'export const fmt = 1' }
]

describe('uploadPath', () => {
  it('keeps an ordinary name', () => {
    expect(uploadPath('chart.js')).toBe('chart.js')
    expect(uploadPath('lib/format.js')).toBe('lib/format.js')
  })

  it('normalises separators, traversal and absolutes away', () => {
    expect(uploadPath('lib\\format.js')).toBe('lib/format.js')
    expect(uploadPath('/etc/passwd.js')).toBe('etc/passwd.js')
    expect(uploadPath('../../lib/x.js')).toBe('lib/x.js')
    expect(uploadPath('./data.json')).toBe('data.json')
  })

  it('makes an unusable name usable rather than dropping it', () => {
    expect(uploadPath('my chart.js')).toBe('my-chart.js')
    expect(uploadPath('Café Data.json')).toBe('Caf-Data.json')
  })

  it('keeps the deepest segments when a path is too long for isValidPath', () => {
    expect(uploadPath('a/b/c/d/e/f/g/lib/format.js')).toBe('d/e/f/g/lib/format.js'.split('/').slice(-5).join('/'))
    expect(uploadPath('a/b/c/d/e/f/g/lib/format.js')!.split('/')).toHaveLength(5)
  })

  it('files every markdown but the README under docs/', () => {
    expect(uploadPath('README.md')).toBe(README_PATH)
    expect(uploadPath('guide.md')).toBe(`${DOCS_DIR}/guide.md`)
    expect(uploadPath('notes/guide.md')).toBe(`${DOCS_DIR}/guide.md`)
    // Already in the right place: left alone.
    expect(uploadPath(`${DOCS_DIR}/api.md`)).toBe(`${DOCS_DIR}/api.md`)
  })

  it('rejects what a widget cannot hold', () => {
    expect(uploadPath('logo.png')).toBeNull()
    expect(uploadPath('script.ts')).toBeNull()
    expect(uploadPath('Makefile')).toBeNull()
    expect(uploadPath('...')).toBeNull()
  })
})

describe('planUpload', () => {
  it('adds new files and reports them', () => {
    const plan = planUpload(tree, [{ name: 'lib/color.js', text: 'export const red = 1' }])
    expect(plan.error).toBeNull()
    expect(plan.added).toEqual(['lib/color.js'])
    expect(plan.replaced).toEqual([])
    expect(plan.files!.map((f) => f.path)).toEqual(['index.js', 'lib/color.js', 'lib/format.js'])
  })

  it('replaces a file of the same name — that is what picking it means', () => {
    const plan = planUpload(tree, [{ name: 'index.js', text: 'export async function render(ctx){ ctx.mount.textContent = "new" }' }])
    expect(plan.replaced).toEqual(['index.js'])
    expect(plan.added).toEqual([])
    expect(plan.files!.find((f) => f.path === 'index.js')!.code).toContain('new')
  })

  it('refuses an upload that changes nothing, rather than committing a duplicate version', () => {
    const plan = planUpload(tree, [{ name: 'index.js', text: tree[0]!.code }])
    expect(plan.files).toBeNull()
    expect(plan.error).toContain('byte for byte')
  })

  it('takes what it can and lists what it skipped', () => {
    const plan = planUpload(tree, [
      { name: 'chart.js', text: 'export const c = 1' },
      { name: 'logo.png', text: 'binary-ish' }
    ])
    expect(plan.added).toEqual(['chart.js'])
    expect(plan.rejected).toEqual(['logo.png'])
    expect(plan.error).toBeNull()
  })

  it('refuses outright when NOTHING could be a widget file, and says what can', () => {
    const plan = planUpload(tree, [{ name: 'logo.png', text: 'x' }])
    expect(plan.files).toBeNull()
    expect(plan.error).toContain('.js')
    expect(plan.error).toContain('logo.png')
  })

  it('refuses an empty pick', () => {
    expect(planUpload(tree, []).error).toBe('No files were selected.')
  })

  it('refuses a tree over the file-count cap, in the user\'s terms', () => {
    const uploads = Array.from({ length: MAX_FILES }, (_, i) => ({ name: `lib/m${i}.js`, text: 'export const x = 1' }))
    const plan = planUpload(tree, uploads)
    expect(plan.files).toBeNull()
    expect(plan.error).toContain(`limit ${MAX_FILES}`)
  })

  it('refuses a file over the per-file cap, and changes nothing', () => {
    const plan = planUpload(tree, [{ name: 'big.js', text: 'x'.repeat(MAX_FILE_CHARS + 1) }])
    expect(plan.files).toBeNull()
    expect(plan.error).toContain('too large')
  })

  it('refuses helper-only files on a widget that has no entry yet', () => {
    // A version-less widget reads as one EMPTY index.js, which validateFiles accepts —
    // so without this the gesture commits a version that cannot run.
    const blank: WidgetFile[] = [{ path: 'index.js', code: '' }]
    const plan = planUpload(blank, [{ name: 'lib/color.js', text: 'export const red = 1' }])
    expect(plan.files).toBeNull()
    expect(plan.error).toContain('index.js')
  })

  it('accepts the same upload once index.js comes with it', () => {
    const blank: WidgetFile[] = [{ path: 'index.js', code: '' }]
    const plan = planUpload(blank, [
      { name: 'lib/color.js', text: 'export const red = 1' },
      { name: 'index.js', text: 'export async function render(){}' }
    ])
    expect(plan.error).toBeNull()
    expect(plan.files!.map((f) => f.path)).toEqual(['index.js', 'lib/color.js'])
  })

  it('re-files a flattened subfolder file where the code says it belongs', () => {
    // The bug this exists for, seen in the real app: a browser hands JavaScript the file
    // NAME and never its folder, so selecting every file in a widget folder delivered
    // `format.js` for `lib/format.js` — and the widget committed with `index.js`
    // importing a module that was no longer there, behind a green success toast.
    const entry = 'import { fmt } from "./lib/format.js"\nexport async function render(){ fmt() }'
    const plan = planUpload([{ path: 'index.js', code: 'old' }], [
      { name: 'index.js', text: entry },
      { name: 'format.js', text: 'export const fmt = () => 1' }
    ])
    expect(plan.error).toBeNull()
    expect(plan.files!.map((f) => f.path)).toEqual(['index.js', 'lib/format.js'])
    // …and the summary names where it actually landed, not where it was picked from.
    expect(plan.added).toEqual(['lib/format.js'])
  })

  it('a name that DOES carry folders is respected as given', () => {
    // Nothing in the app produces one today (a browser multi-select hands over bare
    // names), which is exactly why the re-filing above exists. If a name ever does
    // arrive with its folder, that is ground truth and beats any inference.
    const entry = 'import { fmt } from "./lib/format.js"\nexport async function render(){ fmt() }'
    const plan = planUpload([{ path: 'index.js', code: 'old' }], [
      { name: 'index.js', text: entry },
      { name: 'lib/format.js', text: 'export const fmt = () => 1' }
    ])
    expect(plan.error).toBeNull()
    expect(plan.files!.map((f) => f.path)).toEqual(['index.js', 'lib/format.js'])
  })

  it('does not guess when the destination is ambiguous', () => {
    const entry = [
      'import { a } from "./lib/format.js"',
      'import { b } from "./ui/format.js"',
      'export async function render(){ a(); b() }'
    ].join('\n')
    const plan = planUpload([{ path: 'index.js', code: 'old' }], [
      { name: 'index.js', text: entry },
      { name: 'format.js', text: 'export const a = 1' }
    ])
    // Two candidates: it must not pick one, and the link backstop must then refuse.
    expect(plan.files).toBeNull()
    expect(plan.error).toContain('format.js')
  })

  it('never moves a file that has relative imports of its own', () => {
    // Moving it would silently re-point './helper.js' at another folder.
    const entry = 'import { a } from "./lib/a.js"\nexport async function render(){ a() }'
    const plan = planUpload([{ path: 'index.js', code: 'old' }], [
      { name: 'index.js', text: entry },
      { name: 'a.js', text: 'import { b } from "./b.js"\nexport const a = () => b' },
      { name: 'b.js', text: 'export const b = 1' }
    ])
    expect(plan.files).toBeNull()
    expect(plan.error).toContain('lib/a.js')
  })

  it('refuses an upload that would break a widget that currently links', () => {
    const base = [
      { path: 'index.js', code: 'export async function render(){}' },
      { path: 'lib/format.js', code: 'export const fmt = 1' }
    ]
    const plan = planUpload(base, [
      { name: 'index.js', text: 'import { gone } from "./lib/gone.js"\nexport async function render(){ gone() }' }
    ])
    expect(plan.files).toBeNull()
    expect(plan.error).toContain('lib/gone.js')
    expect(plan.error).toContain('folders')
  })

  it('still lets you upload the missing half of an ALREADY broken widget', () => {
    // Refusing here would block the one gesture that fixes it.
    const broken = [{ path: 'index.js', code: 'import { fmt } from "./lib/format.js"\nexport async function render(){ fmt() }' }]
    const plan = planUpload(broken, [{ name: 'format.js', text: 'export const fmt = () => 1' }])
    expect(plan.error).toBeNull()
    expect(plan.files!.map((f) => f.path)).toEqual(['index.js', 'lib/format.js'])
  })

  it('normalises the merged tree (entry first, rest sorted)', () => {
    const plan = planUpload(tree, [
      { name: 'README.md', text: '# Doc' },
      { name: 'a.js', text: 'export const a = 1' }
    ])
    expect(plan.files!.map((f) => f.path)).toEqual(['index.js', 'README.md', 'a.js', 'lib/format.js'])
  })
})

describe('describeUpload', () => {
  it('summarises in the terms the toast needs', () => {
    expect(describeUpload({ files: [], error: null, added: ['a.js'], replaced: ['b.js', 'c.js'], rejected: ['d.png'] }))
      .toBe('1 added, 2 replaced, 1 skipped')
    expect(describeUpload({ files: [], error: null, added: ['a.js'], replaced: [], rejected: [] })).toBe('1 added')
  })
})
