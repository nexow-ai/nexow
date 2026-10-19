// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { appManifestOf, backendFiles, frontendFiles, isAppVersion, isAppWidget, splitTree } from '~/widgets/apps/tree'
import { canonicalTree, isBackendPath, isFrontendPath, isManifestPath, scannableCode } from '~/widgets/files'
import { linkWidgetFiles, linkableFiles } from '~/widgets/moduleGraph'

const f = (path: string, code = '') => ({ path, code })
const manifest = JSON.stringify({ version: 1, slug: 'app', name: 'App' })
const tree = [
  f('index.js', 'export function render(ctx) {}'),
  f('lib/util.js', 'export const x = 1'),
  f('README.md', '# app'),
  f('app.json', manifest),
  f('backend/index.js', 'export default { api: {} }'),
  f('backend/lib/net.js', 'export async function get() { return fetch("https://x") }')
]

describe('path predicates', () => {
  it('split the tree three ways', () => {
    expect(isBackendPath('backend/index.js')).toBe(true)
    expect(isBackendPath('backend/lib/a.js')).toBe(true)
    expect(isBackendPath('backends/a.js')).toBe(false)
    expect(isBackendPath('lib/backend/a.js')).toBe(false)
    expect(isManifestPath('app.json')).toBe(true)
    expect(isManifestPath('lib/app.json')).toBe(false)
    expect(isFrontendPath('index.js')).toBe(true)
    expect(isFrontendPath('app.json')).toBe(false)
    expect(isFrontendPath('backend/index.js')).toBe(false)
  })
})

describe('splitTree / isAppWidget', () => {
  it('separates frontend, backend and manifest', () => {
    const s = splitTree(tree)
    expect(s.frontend.map((x) => x.path)).toEqual(['index.js', 'lib/util.js', 'README.md'])
    expect(s.backend.map((x) => x.path)).toEqual(['backend/index.js', 'backend/lib/net.js'])
    expect(s.manifest?.path).toBe('app.json')
    expect(frontendFiles(tree)).toEqual(s.frontend)
    expect(backendFiles(tree)).toEqual(s.backend)
  })

  it('is an app only with BOTH the manifest and the backend entry', () => {
    expect(isAppWidget(tree)).toBe(true)
    expect(isAppWidget(tree.filter((x) => x.path !== 'app.json'))).toBe(false)
    expect(isAppWidget(tree.filter((x) => x.path !== 'backend/index.js'))).toBe(false)
    expect(isAppWidget([f('index.js')])).toBe(false)
    expect(isAppVersion({ code: 'x' })).toBe(false)
    expect(isAppVersion({ files: tree })).toBe(true)
  })

  it('appManifestOf parses when present and is null otherwise', () => {
    expect(appManifestOf(tree)?.ok).toBe(true)
    expect(appManifestOf([f('index.js')])).toBeNull()
    expect(appManifestOf([f('index.js'), f('app.json', '{')])?.ok).toBe(false)
  })
})

describe('frontend-only chokepoints ignore the backend half', () => {
  it('linkableFiles never links backend modules or the manifest', () => {
    expect(linkableFiles(tree).map((x) => x.path)).toEqual(['index.js', 'lib/util.js'])
  })

  it('a backend-only edit leaves the frontend identity (frame key input) unchanged', () => {
    const before = canonicalTree(linkableFiles(tree))
    const edited = tree.map((x) => (x.path === 'backend/index.js' ? f(x.path, 'export default { api: { q() {} } }') : x))
    expect(canonicalTree(linkableFiles(edited))).toBe(before)
  })

  it('a frontend import of a backend module fails to link', () => {
    const bad = [f('index.js', "import { get } from './backend/lib/net.js'\nexport function render() {}"), ...tree.slice(1)]
    const r = linkWidgetFiles(bad)
    expect(r.ok).toBe(false)
  })

  it('scannableCode sees only frontend code', () => {
    const scanned = scannableCode({ files: tree })
    expect(scanned).toContain('export const x = 1')
    expect(scanned).not.toContain('fetch("https://x")')
  })
})
