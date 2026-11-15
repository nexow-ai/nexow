import { describe, it, expect } from 'vitest'
import { planFileOps, normalizeNewPath, fileOpsLabel } from '~/widgets/fileOps'

const tree = [
  { path: 'index.js', code: "import { fmt } from './lib/format.js'\nexport async function render() {}" },
  { path: 'README.md', code: '# Hi' },
  { path: 'lib/format.js', code: 'export const fmt = 1' },
  { path: 'lib/free.js', code: 'export const x = 1' },
  { path: 'docs/a.md', code: 'a' }
]

describe('planFileOps', () => {
  it('creates an empty file, seeds json, and files stray markdown under docs/', () => {
    const plan = planFileOps(tree, { create: ['data.json', 'NOTES.md', 'styles.css'] })
    expect(plan.error).toBeNull()
    const by = new Map(plan.files!.map((f) => [f.path, f.code]))
    expect(by.get('data.json')).toBe('{}\n')
    expect(by.get('docs/NOTES.md')).toBe('')
    expect(by.get('styles.css')).toBe('')
    expect(plan.landed['NOTES.md']).toBe('docs/NOTES.md')
  })

  it('refuses a duplicate, an invalid path and an unsupported extension', () => {
    expect(planFileOps(tree, { create: ['lib/free.js'] }).error).toMatch(/already exists/)
    expect(planFileOps(tree, { create: ['../x.js'] }).error).toMatch(/usable path/)
    expect(planFileOps(tree, { create: ['a.txt'] }).error).toMatch(/usable path/)
  })

  it('renames a file nothing imports, and refuses one that is imported', () => {
    const ok = planFileOps(tree, { rename: [{ from: 'lib/free.js', to: 'lib/other.js' }] })
    expect(ok.error).toBeNull()
    expect(ok.files!.some((f) => f.path === 'lib/other.js')).toBe(true)
    expect(ok.files!.some((f) => f.path === 'lib/free.js')).toBe(false)
    expect(planFileOps(tree, { rename: [{ from: 'lib/format.js', to: 'lib/f.js' }] }).error).toMatch(/imports/)
  })

  it('never renames or deletes the entry or the README', () => {
    expect(planFileOps(tree, { remove: ['index.js'] }).error).toMatch(/cannot be deleted/)
    expect(planFileOps(tree, { remove: ['README.md'] }).error).toMatch(/empty it/)
    expect(planFileOps(tree, { rename: [{ from: 'index.js', to: 'main.js' }] }).error).toMatch(/cannot be renamed/)
    expect(planFileOps(tree, { rename: [{ from: 'README.md', to: 'docs/r.md' }] }).error).toMatch(/stays where it is/)
  })

  it('deletes an unreferenced file and refuses an imported one', () => {
    expect(planFileOps(tree, { remove: ['docs/a.md'] }).files!.some((f) => f.path === 'docs/a.md')).toBe(false)
    expect(planFileOps(tree, { remove: ['lib/format.js'] }).error).toMatch(/imports/)
  })

  it('carries pending edits in the same commit', () => {
    const plan = planFileOps(tree, { edits: { 'README.md': '# New' }, create: ['b.json'] })
    expect(plan.files!.find((f) => f.path === 'README.md')!.code).toBe('# New')
  })

  it('refuses uploaded-file pointers', () => {
    const withAsset = [...tree, { path: 'assets/a.png.json', code: '{}' }]
    expect(planFileOps(withAsset, { remove: ['assets/a.png.json'] }).error).toMatch(/uploaded file/)
  })

  it('normalizes typed paths and labels the commit', () => {
    expect(normalizeNewPath('  ./lib\\x.js ')).toBe('lib/x.js')
    expect(fileOpsLabel({ remove: ['docs/a.md'] }, {})).toBe('(deleted docs/a.md)')
  })
})
