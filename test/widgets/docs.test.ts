import { describe, it, expect } from 'vitest'
import {
  CREATE_DOCS_PROMPT,
  DOCS_DIR,
  MIN_README_CHARS,
  README_PATH,
  docFiles,
  docHomeFor,
  hasDocs,
  isDocPath,
  isStrayDocPath,
  lintWidgetDocs,
  strayDocFiles
} from '~/widgets/docs'
import { lintWidgetCode } from '~/codegen/widgetPrompt'
import type { WidgetFile } from '~/widgets/files'

const README = [
  '# Sun clock',
  '',
  'Sunrise, sunset and the length of the day for one place, refreshed every hour.',
  '',
  '## Data',
  '',
  '- open-meteo (keyless), live. Times are local to the place, not to the viewer.',
  '',
  '## Files',
  '',
  '- `index.js` — entry module; exports `render(ctx)`.',
  ''
].join('\n')
const f = (path: string, code = 'x'): WidgetFile => ({ path, code })

describe('doc paths', () => {
  it('recognises the two legal homes', () => {
    expect(isDocPath(README_PATH)).toBe(true)
    expect(isDocPath(`${DOCS_DIR}/api.md`)).toBe(true)
    expect(isDocPath(`${DOCS_DIR}/deep/notes.md`)).toBe(true)
  })

  it('treats markdown anywhere else as stray', () => {
    expect(isStrayDocPath('NOTES.md')).toBe(true)
    expect(isStrayDocPath('lib/api.md')).toBe(true)
    expect(isDocPath('NOTES.md')).toBe(false)
  })

  it('is not fooled by non-markdown', () => {
    expect(isDocPath('index.js')).toBe(false)
    expect(isStrayDocPath('lib/format.js')).toBe(false)
    // A path that merely CONTAINS 'docs' is not the docs directory.
    expect(isDocPath('mydocs/x.md')).toBe(false)
    expect(isStrayDocPath('mydocs/x.md')).toBe(true)
  })

  it('names where a stray belongs', () => {
    expect(docHomeFor('NOTES.md')).toBe(`${DOCS_DIR}/NOTES.md`)
    expect(docHomeFor('lib/api.md')).toBe(`${DOCS_DIR}/api.md`)
  })
})

describe('docFiles', () => {
  it('puts the README first and sorts the rest by path', () => {
    const tree = [
      f(`${DOCS_DIR}/zebra.md`),
      f('index.js'),
      f(`${DOCS_DIR}/api.md`),
      f(README_PATH, README)
    ]
    expect(docFiles(tree).map((d) => d.path)).toEqual([
      README_PATH,
      `${DOCS_DIR}/api.md`,
      `${DOCS_DIR}/zebra.md`
    ])
  })

  it('leaves strays out — they are listed separately so they can be flagged', () => {
    const tree = [f(README_PATH, README), f('NOTES.md'), f('index.js')]
    expect(docFiles(tree).map((d) => d.path)).toEqual([README_PATH])
    expect(strayDocFiles(tree).map((d) => d.path)).toEqual(['NOTES.md'])
  })

  it('hasDocs ignores an empty markdown file', () => {
    expect(hasDocs([f('index.js'), f(README_PATH, '   ')])).toBe(false)
    expect(hasDocs([f('index.js'), f(README_PATH, README)])).toBe(true)
  })
})

describe('lintWidgetDocs', () => {
  it('says nothing when there is no tree — a one-shot build has no file tools', () => {
    expect(lintWidgetDocs()).toEqual([])
    expect(lintWidgetDocs([])).toEqual([])
  })

  it('flags a missing README', () => {
    const issues = lintWidgetDocs([f('index.js', 'export async function render(){}')])
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain(README_PATH)
    expect(issues[0]).toContain('write_file')
  })

  it('flags a stub README, naming its size', () => {
    const issues = lintWidgetDocs([f('index.js'), f(README_PATH, '# Widget')])
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain('stub')
  })

  it('accepts a README that says something', () => {
    expect(README.trim().length).toBeGreaterThanOrEqual(MIN_README_CHARS)
    expect(lintWidgetDocs([f('index.js'), f(README_PATH, README)])).toEqual([])
  })

  it('flags markdown filed outside docs/ and names the destination', () => {
    const issues = lintWidgetDocs([f('index.js'), f(README_PATH, README), f('NOTES.md', 'hi')])
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain(`${DOCS_DIR}/NOTES.md`)
    expect(issues[0]).toContain('move_file')
  })

  it('is NOT part of lintWidgetCode — a doc gap is not a broken widget', () => {
    const code = 'export async function render(ctx) { ctx.mount.textContent = "hi" }'
    expect(lintWidgetCode(code, [], [{ path: 'index.js', code }])).toEqual([])
  })
})

describe('CREATE_DOCS_PROMPT', () => {
  it('asks for a README, optional docs/, and no code changes', () => {
    expect(CREATE_DOCS_PROMPT).toContain(README_PATH)
    expect(CREATE_DOCS_PROMPT).toContain(`${DOCS_DIR}/`)
    expect(CREATE_DOCS_PROMPT).toMatch(/Do not change any code files/)
    expect(CREATE_DOCS_PROMPT).toMatch(/Do not ask questions/)
  })
})

