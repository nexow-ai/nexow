// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { allDirPaths, buildFileTree, findTreeItem, type FileTreeItem } from '~/widgets/fileTree'
import { ENTRY_PATH, versionFiles } from '~/widgets/files'

const f = (path: string, code = '') => ({ path, code })
const paths = (items: FileTreeItem[]) => items.map((i) => i.path)

describe('buildFileTree', () => {
  it('renders a legacy single-file widget as one entry row', () => {
    // The common case, and the one the explorer must not look broken for: a pre-repo
    // version read through versionFiles is exactly one index.js.
    const tree = buildFileTree(versionFiles({ code: 'export function render(){}' }))
    expect(tree).toHaveLength(1)
    expect(tree[0]).toMatchObject({ label: ENTRY_PATH, path: ENTRY_PATH, kind: 'file', isEntry: true })
    expect(tree[0]!.children).toBeUndefined()
  })

  it('nests directories and synthesises the folder rows', () => {
    const tree = buildFileTree([f(ENTRY_PATH), f('lib/format.js'), f('lib/net.js'), f('ui/row.js')])
    expect(paths(tree)).toEqual(['lib/', 'ui/', ENTRY_PATH])
    expect(paths(tree[0]!.children!)).toEqual(['lib/format.js', 'lib/net.js'])
    expect(paths(tree[1]!.children!)).toEqual(['ui/row.js'])
  })

  it('nests more than one level deep', () => {
    const tree = buildFileTree([f(ENTRY_PATH), f('ui/parts/row.js')])
    const ui = tree.find((i) => i.path === 'ui/')!
    expect(ui.kind).toBe('dir')
    const parts = ui.children!.find((i) => i.path === 'ui/parts/')!
    expect(paths(parts.children!)).toEqual(['ui/parts/row.js'])
  })

  it('omits `icon` on folders — that absence IS the folder affordance in UTree', () => {
    // UTree draws its folder glyph + chevron only when icon is absent and children exist.
    // Setting any icon here would silently remove the expand control.
    const tree = buildFileTree([f(ENTRY_PATH), f('lib/a.js')])
    const dir = tree.find((i) => i.kind === 'dir')!
    expect(dir.icon).toBeUndefined()
    expect(dir.children!.length).toBeGreaterThan(0)
    expect(tree.find((i) => i.kind === 'file')!.icon).toBeTruthy()
  })

  it('orders directories first, then the entry, then files by raw code units', () => {
    const tree = buildFileTree([f('z.js'), f('A.js'), f(ENTRY_PATH), f('lib/x.js')])
    expect(paths(tree)).toEqual(['lib/', ENTRY_PATH, 'A.js', 'z.js'])
  })

  it('does not depend on input order — jsonb may reorder the array', () => {
    const a = buildFileTree([f(ENTRY_PATH), f('lib/b.js'), f('a.js')])
    const b = buildFileTree([f('a.js'), f('lib/b.js'), f(ENTRY_PATH)])
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
  })

  it('gives every node a unique path key, including same-named files in folders', () => {
    // UTree keys by LABEL unless :get-key is passed. Both of these are labelled
    // "index.js", so the keys must differ or the two rows collapse into one.
    const tree = buildFileTree([f(ENTRY_PATH), f('lib/index.js')])
    const keys = [tree[0]!.path, tree[0]!.children?.[0]?.path ?? tree[1]!.path]
    expect(new Set(keys).size).toBe(2)
    expect(findTreeItem(tree, 'lib/index.js')!.label).toBe('index.js')
    expect(findTreeItem(tree, ENTRY_PATH)!.label).toBe('index.js')
  })

  it('marks dirty and streaming files, and only those', () => {
    const tree = buildFileTree([f(ENTRY_PATH), f('a.js')], { dirty: [ENTRY_PATH], streaming: 'a.js' })
    expect(findTreeItem(tree, ENTRY_PATH)).toMatchObject({ dirty: true })
    expect(findTreeItem(tree, ENTRY_PATH)!.streaming).toBeUndefined()
    expect(findTreeItem(tree, 'a.js')).toMatchObject({ streaming: true })
    expect(findTreeItem(tree, 'a.js')!.dirty).toBeUndefined()
  })

  it('picks an icon per extension', () => {
    const tree = buildFileTree([f(ENTRY_PATH), f('d.json'), f('t.css'), f('n.md')])
    expect(findTreeItem(tree, 'd.json')!.icon).toBe('i-lucide-braces')
    expect(findTreeItem(tree, 't.css')!.icon).toBe('i-lucide-paintbrush')
    expect(findTreeItem(tree, 'n.md')!.icon).toBe('i-lucide-file-text')
    expect(findTreeItem(tree, ENTRY_PATH)!.icon).toBe('i-lucide-file-code-2')
  })
})

describe('findTreeItem / allDirPaths', () => {
  const tree = buildFileTree([f(ENTRY_PATH), f('lib/a.js'), f('ui/parts/row.js')])

  it('finds nested nodes by path and returns the ITEM, which is what UTree v-models on', () => {
    expect(findTreeItem(tree, 'ui/parts/row.js')).toMatchObject({ label: 'row.js', kind: 'file' })
  })

  it('returns undefined for a missing path or a null selection', () => {
    expect(findTreeItem(tree, 'nope.js')).toBeUndefined()
    expect(findTreeItem(tree, null)).toBeUndefined()
  })

  it('lists every directory key for seeding expansion', () => {
    expect(allDirPaths(tree).sort()).toEqual(['lib/', 'ui/', 'ui/parts/'])
  })
})
