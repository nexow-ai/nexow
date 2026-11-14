import { describe, it, expect } from 'vitest'
import { docPagePath, docsCommitLabel, planDocsSave } from '~/widgets/docsEdit'
import { assetPathFor, makeAssetPointer, serializePointer } from '~/widgets/assets'
import type { WidgetFile } from '~/widgets/files'

const SHA = 'a'.repeat(64)
const tree: WidgetFile[] = [
  { path: 'index.js', code: 'export default (ctx) => { ctx.root.textContent = "hi" }' },
  { path: 'README.md', code: '# Hi\n\nOld words.' },
  { path: 'docs/api.md', code: '# API' },
  { path: 'NOTES.md', code: 'stray' }
]
const pointer = makeAssetPointer({ name: 'board.png', ext: 'png', size: 10, sha256: SHA, owner: '' })

describe('docPagePath — a page title to a docs path', () => {
  it('files it under docs/ as a slug', () => {
    expect(docPagePath('Getting started')).toBe('docs/getting-started.md')
    expect(docPagePath('  Data Model.md ')).toBe('docs/data-model.md')
  })
  it('refuses a title with nothing usable in it', () => {
    expect(docPagePath('   ')).toBeNull()
    expect(docPagePath('---')).toBeNull()
  })
})

describe('planDocsSave — one save, one tree', () => {
  it('writes a page and keeps everything else as it was', () => {
    const plan = planDocsSave(tree, { pages: [{ path: 'README.md', text: '# Hi\n\nNew words.' }] })
    expect(plan.error).toBeNull()
    expect(plan.changed).toEqual(['README.md'])
    expect(plan.files!.find((f) => f.path === 'README.md')!.code).toBe('# Hi\n\nNew words.')
    expect(plan.files!.find((f) => f.path === 'index.js')!.code).toBe(tree[0]!.code)
    expect(plan.files!.some((f) => f.path === 'NOTES.md')).toBe(true)
  })

  it('commits the pictures an edit adds IN THE SAME tree as the page that shows them', () => {
    const path = assetPathFor(pointer.name, pointer.ext, pointer.sha256)
    const plan = planDocsSave(tree, {
      pages: [{ path: 'README.md', text: `# Hi\n\n![Board](${path.replace(/\.json$/, '')})` }],
      put: [{ path, pointer }]
    })
    expect(plan.error).toBeNull()
    expect(plan.files!.find((f) => f.path === path)!.code).toBe(serializePointer(pointer))
    expect(plan.changed).toContain(path)
    expect(plan.changed).toContain('README.md')
  })

  it('adds, renames and deletes pages', () => {
    const plan = planDocsSave(tree, {
      rename: [{ from: 'docs/api.md', to: 'docs/reference.md' }],
      remove: ['NOTES.md'],
      pages: [{ path: 'docs/faq.md', text: '# FAQ' }]
    })
    expect(plan.error).toBeNull()
    const paths = plan.files!.map((f) => f.path)
    expect(paths).toContain('docs/reference.md')
    expect(paths).toContain('docs/faq.md')
    expect(paths).not.toContain('docs/api.md')
    expect(paths).not.toContain('NOTES.md')
    expect(plan.files!.find((f) => f.path === 'docs/reference.md')!.code).toBe('# API')
  })

  it('keeps an existing stray page editable where it is', () => {
    const plan = planDocsSave(tree, { pages: [{ path: 'NOTES.md', text: 'still here' }] })
    expect(plan.error).toBeNull()
    expect(plan.files!.find((f) => f.path === 'NOTES.md')!.code).toBe('still here')
  })

  it('refuses what would break the layout or the README', () => {
    expect(planDocsSave(tree, { pages: [{ path: 'lib/new.md', text: 'x' }] }).error).toMatch(/not a docs page/)
    expect(planDocsSave(tree, { remove: ['README.md'] }).error).toMatch(/cannot be deleted/)
    expect(planDocsSave(tree, { rename: [{ from: 'README.md', to: 'docs/readme.md' }] }).error).toMatch(/stays where it is/)
    expect(planDocsSave(tree, { rename: [{ from: 'docs/api.md', to: 'lib/api.md' }] }).error).toMatch(/not a docs page/)
    expect(planDocsSave(tree, { rename: [{ from: 'docs/api.md', to: 'README.md' }] }).error).toMatch(/already exists/)
    expect(planDocsSave(tree, { remove: ['index.js'] }).error).toMatch(/not a docs page/)
  })

  it('says so when nothing changed, rather than committing a duplicate version', () => {
    expect(planDocsSave(tree, { pages: [{ path: 'README.md', text: tree[1]!.code }] }).error).toMatch(/Nothing changed/)
  })

  it('refuses docs for a widget with no build yet', () => {
    const plan = planDocsSave([{ path: 'index.js', code: '' }], { pages: [{ path: 'README.md', text: '# x' }] })
    expect(plan.error).toMatch(/no build yet/)
  })

  it('names the commit for what it edited', () => {
    expect(docsCommitLabel(['README.md'])).toBe('(edited README.md)')
    expect(docsCommitLabel(['README.md', 'docs/a.md'])).toBe('(edited docs)')
    expect(docsCommitLabel(['assets/a.png.json'])).toBe('(edited docs)')
  })
})
