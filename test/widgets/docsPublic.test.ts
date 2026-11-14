import { describe, it, expect } from 'vitest'
import { docsOnlyTree, publishedDocsTree, readmeExcerpt } from '~/widgets/docsPublic'

const files = [
  { path: 'index.js', code: 'export default () => {}' },
  { path: 'lib/api.js', code: 'export const x = 1' },
  { path: 'README.md', code: '# Tides\n\nShows **tides** for a [port](https://x.io).\n\n![Chart](assets/chart.png)\n\n```js\nconst noise = 1\n```' },
  { path: 'docs/data.md', code: '# Data' },
  { path: 'assets/chart.png.json', code: '{"$asset":1}' },
  { path: 'assets/unused.png.json', code: '{"$asset":1}' }
]
const artifact = { kind: 'widget', activeVersionId: 'v2', versions: [{ id: 'v1', code: 'old' }, { id: 'v2', code: 'export default () => {}', files }] }

describe('publishedDocsTree — what a published widget shows under Docs', () => {
  it('reads the running version of a full artifact', () => {
    const tree = publishedDocsTree(artifact)!
    expect(tree.map((f) => f.path)).toContain('README.md')
  })

  it('reads the docs a paid listing carries without its code', () => {
    const locked = { kind: 'widget', locked: true, versions: [], docs: { files: [files[2], files[3], files[4]] } }
    const tree = publishedDocsTree(locked)!
    expect(tree.map((f) => f.path).sort()).toEqual(['README.md', 'assets/chart.png.json', 'docs/data.md'])
  })

  it('is null when there are no docs, or nothing to read', () => {
    expect(publishedDocsTree({ versions: [{ id: 'v', code: 'x' }] })).toBeNull()
    expect(publishedDocsTree({ locked: true, versions: [] })).toBeNull()
    expect(publishedDocsTree(null)).toBeNull()
    expect(publishedDocsTree('nope')).toBeNull()
  })
})

describe('docsOnlyTree — the docs without the code', () => {
  it('keeps the pages and only the pictures they embed', () => {
    const tree = docsOnlyTree(files)!
    expect(tree.map((f) => f.path).sort()).toEqual(['README.md', 'assets/chart.png.json', 'docs/data.md'])
  })
})

describe('readmeExcerpt — the README as one line of prose', () => {
  it('drops headings, markup, pictures and code', () => {
    expect(readmeExcerpt(files)).toBe('Shows tides for a port.')
  })
  it('cuts long prose with an ellipsis', () => {
    const long = [{ path: 'README.md', code: 'word '.repeat(200) }]
    const out = readmeExcerpt(long, 50)
    expect(out.length).toBeLessThanOrEqual(50)
    expect(out.endsWith('…')).toBe(true)
  })
  it('is empty without a README', () => {
    expect(readmeExcerpt(null)).toBe('')
  })
})
