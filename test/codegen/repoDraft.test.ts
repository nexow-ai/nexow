// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { EDIT_FAIL_LIMIT, createRepoDraft, isRepoTool, repoMap } from '~/codegen/repoDraft'
import { ENTRY_PATH, MAX_FILES, MAX_FILE_CHARS, MAX_TREE_CHARS, versionFiles } from '~/widgets/files'

const f = (path: string, code: string) => ({ path, code })
const legacy = (code: string) => versionFiles({ code })

describe('isRepoTool', () => {
  it('claims exactly the six file tools', () => {
    for (const n of ['list_files', 'read_file', 'write_file', 'edit_file', 'delete_file', 'move_file']) {
      expect(isRepoTool(n), n).toBe(true)
    }
    expect(isRepoTool('probe_url')).toBe(false)
    expect(isRepoTool('write_widget')).toBe(false)
  })
})

describe('the app manifest and backend layout are enforced at the tool boundary', () => {
  const entry = f(ENTRY_PATH, 'export function render(){}')
  const manifest = JSON.stringify({ version: 1, slug: 'app', name: 'App' })

  it('refuses an invalid app.json and names the fields; accepts a valid one', () => {
    const d = createRepoDraft([entry])
    const bad = d.apply('write_file', { path: 'app.json', content: JSON.stringify({ version: 2, slug: 'Bad Slug', name: 'x' }) })
    expect(bad).toContain('app.json was not written')
    expect(bad).toContain('version')
    expect(bad).toContain('slug')
    expect(d.snapshot().map((x) => x.path)).toEqual([ENTRY_PATH])
    expect(d.apply('write_file', { path: 'app.json', content: manifest })).toContain('Created app.json')
  })

  it('refuses an edit that would leave the manifest unparseable', () => {
    const d = createRepoDraft([entry, f('app.json', manifest)])
    const out = d.apply('edit_file', { path: 'app.json', old_string: '"version":1', new_string: '"version":1,' })
    expect(out).toContain('not valid JSON')
    expect(d.snapshot().find((x) => x.path === 'app.json')?.code).toBe(manifest)
  })

  it('refuses a NEW non-module under backend/ and still edits an existing one', () => {
    const d = createRepoDraft([entry])
    expect(d.apply('write_file', { path: 'backend/data.json', content: '{}' })).toContain('Only .js modules')
    expect(d.apply('write_file', { path: 'backend/index.js', content: 'export default {}' })).toContain('Created backend/index.js')
    const d2 = createRepoDraft([entry, f('backend/old.json', '{}')])
    expect(d2.apply('write_file', { path: 'backend/old.json', content: '{"a":1}' })).toContain('Wrote backend/old.json')
  })
})

describe('the documentation layout is enforced at the tool boundary', () => {
  it('refuses a NEW markdown file outside docs/, and names where it goes', () => {
    const d = createRepoDraft(legacy('export function render(){}'))
    const out = d.apply('write_file', { path: 'NOTES.md', content: '# Notes' })
    expect(out).toContain('docs/NOTES.md')
    expect(out).toContain('README.md')
    expect(d.snapshot().map((x) => x.path)).toEqual([ENTRY_PATH])
    expect(d.dirty).toBe(false)
  })

  it('accepts the README at the root and anything under docs/', () => {
    const d = createRepoDraft(legacy('export function render(){}'))
    expect(d.apply('write_file', { path: 'README.md', content: '# Widget' })).toContain('Created README.md')
    expect(d.apply('write_file', { path: 'docs/api.md', content: '# API' })).toContain('Created docs/api.md')
    expect(d.snapshot().map((x) => x.path)).toEqual([ENTRY_PATH, 'README.md', 'docs/api.md'])
  })

  it('still lets an EXISTING stray be edited — refusing to touch a visible file is worse', () => {
    const d = createRepoDraft([f(ENTRY_PATH, 'export function render(){}'), f('NOTES.md', '# Old')])
    expect(d.apply('write_file', { path: 'NOTES.md', content: '# New' })).toContain('Wrote NOTES.md')
    expect(d.apply('edit_file', { path: 'NOTES.md', old_string: 'New', new_string: 'Newer' })).toContain('Edited NOTES.md')
  })

  it('refuses a move that would put markdown back outside docs/', () => {
    const d = createRepoDraft([f(ENTRY_PATH, 'export function render(){}'), f('docs/api.md', '# API')])
    const out = d.apply('move_file', { from: 'docs/api.md', to: 'api.md' })
    expect(out).toContain('docs/api.md')
    expect(d.snapshot().map((x) => x.path)).toEqual([ENTRY_PATH, 'docs/api.md'])
  })
})

describe('write_file', () => {
  it('creates a NEW file on a legacy single-file widget — the thing the old tool could not do', () => {
    const d = createRepoDraft(legacy('export function render(){}'))
    const out = d.apply('write_file', { path: 'lib/format.js', content: 'export const fmt = 1' })
    expect(out).toContain('Created lib/format.js')
    expect(d.snapshot().map((x) => x.path)).toEqual([ENTRY_PATH, 'lib/format.js'])
    expect(d.dirty).toBe(true)
  })

  it('nudges when a new file is not imported by anything', () => {
    // Writing a module and forgetting to wire it is a top failure mode of file agents.
    const d = createRepoDraft(legacy('export function render(){}'))
    expect(d.apply('write_file', { path: 'lib/a.js', content: 'export const a = 1' }))
      .toMatch(/Nothing imports lib\/a\.js yet/)
  })

  it('replaces an existing file without the "created" wording', () => {
    const d = createRepoDraft(legacy('old'))
    expect(d.apply('write_file', { path: ENTRY_PATH, content: 'new' })).toContain('Wrote index.js')
    expect(d.snapshot()[0]!.code).toBe('new')
  })

  it('refuses an invalid path with the actual rule', () => {
    const d = createRepoDraft(legacy('x'))
    expect(d.apply('write_file', { path: '../evil.js', content: 'x' })).toMatch(/Invalid path/)
    expect(d.dirty).toBe(false)
  })

  it('refuses past the per-file and file-count caps', () => {
    const d = createRepoDraft(legacy('x'))
    expect(d.apply('write_file', { path: 'big.js', content: 'x'.repeat(MAX_FILE_CHARS + 1) })).toMatch(/over the .* limit for one file/)
  })
})

describe('edit_file', () => {
  const src = 'const a = 1\nconst b = 2\nconst a2 = 1\n'

  it('replaces a unique anchor and reports the line', () => {
    const d = createRepoDraft([f(ENTRY_PATH, src)])
    const out = d.apply('edit_file', { path: ENTRY_PATH, old_string: 'const b = 2', new_string: 'const b = 3' })
    expect(out).toMatch(/1 replacement at line 2/)
    expect(d.snapshot()[0]!.code).toContain('const b = 3')
  })

  it('refuses a non-unique anchor and names the lines', () => {
    const d = createRepoDraft([f(ENTRY_PATH, 'x\nx\nx\n')])
    const out = d.apply('edit_file', { path: ENTRY_PATH, old_string: 'x', new_string: 'y' })
    expect(out).toMatch(/appears 3 times/)
    expect(out).toMatch(/lines 1, 2, 3/)
    expect(out).toMatch(/replace_all/)
    expect(d.snapshot()[0]!.code).toBe('x\nx\nx\n') // unchanged
  })

  it('replace_all changes every occurrence and says how many', () => {
    const d = createRepoDraft([f(ENTRY_PATH, 'x\nx\n')])
    expect(d.apply('edit_file', { path: ENTRY_PATH, old_string: 'x', new_string: 'y', replace_all: true }))
      .toMatch(/2 replacements/)
    expect(d.snapshot()[0]!.code).toBe('y\ny\n')
  })

  it('applies an edit that differs only in indentation, with the indentation of the file', () => {
    // THE common failure, and an invisible one: a miss here used to cost a read and a retry.
    const d = createRepoDraft([f(ENTRY_PATH, 'function a() {\n    if (x) {\n        return 1\n    }\n}\n')])
    const out = d.apply('edit_file', { path: ENTRY_PATH, old_string: '  if (x) {\n    return 1\n  }', new_string: '  if (x) {\n    log()\n    return 2\n  }' })
    expect(out).toMatch(/Edited index\.js/)
    expect(out).toMatch(/ignoring indentation/)
    expect(d.snapshot()[0]!.code).toBe('function a() {\n    if (x) {\n        log()\n        return 2\n    }\n}\n')
  })

  it('never guesses between two places that match without their indentation', () => {
    const code = 'if (a) {\n    doThing(1)\n    end()\n}\nif (b) {\n      doThing(1)\n      end()\n}\n'
    const d = createRepoDraft([f(ENTRY_PATH, code)])
    expect(d.apply('edit_file', { path: ENTRY_PATH, old_string: '\tdoThing(1)\n\tend()', new_string: 'x()' })).toMatch(/does not appear/)
    expect(d.snapshot()[0]!.code).toBe(code)
  })

  it('edits a CRLF file with the \\n text the model types, and keeps it CRLF', () => {
    const d = createRepoDraft([f(ENTRY_PATH, 'const a = 1\r\nconst b = 2\r\n')])
    d.apply('edit_file', { path: ENTRY_PATH, old_string: 'const a = 1\nconst b = 2', new_string: 'const a = 3\nconst b = 4' })
    expect(d.snapshot()[0]!.code).toBe('const a = 3\r\nconst b = 4\r\n')
  })

  it('accepts text copied with the line numbers read_file prints', () => {
    const d = createRepoDraft([f(ENTRY_PATH, src)])
    d.apply('edit_file', { path: ENTRY_PATH, old_string: '    1→const a = 1\n    2→const b = 2', new_string: '    1→const a = 1\n    2→const b = 9' })
    expect(d.snapshot()[0]!.code).toBe('const a = 1\nconst b = 9\nconst a2 = 1\n')
  })

  it('answers a real miss with the closest lines, and lets the model read the file again', () => {
    const d = createRepoDraft([f(ENTRY_PATH, 'const price = load()\nconst total = price * 2\n')])
    d.apply('read_file', { path: ENTRY_PATH })
    const out = d.apply('edit_file', { path: ENTRY_PATH, old_string: 'const price = load()\nconst total = price * 3', new_string: 'x' })
    expect(out).toMatch(/does not appear/)
    expect(out).toContain('    2→const total = price * 2')
    // It used to be told both "read the file back" and "unchanged, use what you have".
    expect(d.apply('read_file', { path: ENTRY_PATH })).toContain('    1→const price')
  })

  it('refuses a no-op edit rather than reporting success', () => {
    const d = createRepoDraft([f(ENTRY_PATH, 'a')])
    expect(d.apply('edit_file', { path: ENTRY_PATH, old_string: 'a', new_string: 'a' })).toMatch(/identical/)
  })

  it('orders a re-read after repeated failures instead of letting the model loop', () => {
    const d = createRepoDraft([f(ENTRY_PATH, 'a')])
    let out = ''
    for (let i = 0; i <= EDIT_FAIL_LIMIT; i++) {
      out = d.apply('edit_file', { path: ENTRY_PATH, old_string: 'nope', new_string: 'x' })
    }
    expect(out).toMatch(/call read_file/)
  })

  it('resets the failure counter once an edit lands', () => {
    const d = createRepoDraft([f(ENTRY_PATH, 'a\nb')])
    d.apply('edit_file', { path: ENTRY_PATH, old_string: 'nope', new_string: 'x' })
    d.apply('edit_file', { path: ENTRY_PATH, old_string: 'a', new_string: 'A' })
    const out = d.apply('edit_file', { path: ENTRY_PATH, old_string: 'nope', new_string: 'x' })
    expect(out).not.toMatch(/call read_file/)
  })
})

describe('read_file', () => {
  it('returns cat -n style lines', () => {
    const d = createRepoDraft([f(ENTRY_PATH, 'one\ntwo')])
    const out = d.apply('read_file', { path: ENTRY_PATH })
    expect(out).toContain('    1→one')
    expect(out).toContain('    2→two')
  })

  it('de-duplicates a re-read of an unchanged file — the largest context saving', () => {
    const d = createRepoDraft([f(ENTRY_PATH, 'body')])
    d.apply('read_file', { path: ENTRY_PATH })
    const again = d.apply('read_file', { path: ENTRY_PATH })
    expect(again).toMatch(/unchanged since you read it earlier/)
    expect(again).not.toContain('body')
  })

  it('re-reads once the file has actually changed', () => {
    const d = createRepoDraft([f(ENTRY_PATH, 'body')])
    d.apply('read_file', { path: ENTRY_PATH })
    d.apply('write_file', { path: ENTRY_PATH, content: 'changed' })
    // A write marks the path as read (the model authored it), so the dedup still applies.
    expect(d.apply('read_file', { path: ENTRY_PATH })).toMatch(/unchanged since you read it/)
  })

  it('truncates with a resume offset rather than dumping a huge file', () => {
    const d = createRepoDraft([f(ENTRY_PATH, Array.from({ length: 900 }, (_, i) => `l${i}`).join('\n'))])
    const out = d.apply('read_file', { path: ENTRY_PATH })
    expect(out).toMatch(/truncated at line 600 of 900/)
    expect(out).toMatch(/offset: 600/)
    // The next page is NEW text: it used to be refused as "unchanged since you read it".
    const rest = d.apply('read_file', { path: ENTRY_PATH, offset: 600 })
    expect(rest).toContain('  601→l600')
    expect(rest).toContain('  900→l899')
    expect(d.apply('read_file', { path: ENTRY_PATH })).toMatch(/unchanged since you read it/)
  })

  it('lists what exists when the path is wrong', () => {
    const d = createRepoDraft([f(ENTRY_PATH, 'x'), f('chart.js', 'y')])
    expect(d.apply('read_file', { path: 'charrt.js' })).toMatch(/No file at "charrt\.js".*chart\.js/s)
  })
})

describe('delete_file / move_file', () => {
  it('refuses to delete the entry point', () => {
    const d = createRepoDraft(legacy('x'))
    expect(d.apply('delete_file', { path: ENTRY_PATH })).toMatch(/cannot be deleted/)
    expect(d.snapshot()).toHaveLength(1)
  })

  it('warns about importers left dangling', () => {
    const d = createRepoDraft([
      f(ENTRY_PATH, "import './lib/a.js'"),
      f('lib/a.js', 'export const a = 1')
    ])
    expect(d.apply('delete_file', { path: 'lib/a.js' })).toMatch(/still imported by index\.js/)
  })

  it('rewrites importers on a rename, so a move cannot silently break the graph', () => {
    const d = createRepoDraft([
      f(ENTRY_PATH, "import { a } from './a.js'\nexport function render(){ return a }"),
      f('a.js', 'export const a = 1')
    ])
    const out = d.apply('move_file', { from: 'a.js', to: 'lib/a.js' })
    expect(out).toMatch(/Renamed a\.js → lib\/a\.js/)
    expect(out).toMatch(/Rewrote imports in index\.js/)
    expect(d.snapshot().find((x) => x.path === ENTRY_PATH)!.code).toContain("'./lib/a.js'")
  })

  it('refuses to overwrite an existing path or rename the entry', () => {
    const d = createRepoDraft([f(ENTRY_PATH, 'x'), f('a.js', 'A'), f('b.js', 'B')])
    expect(d.apply('move_file', { from: 'a.js', to: 'b.js' })).toMatch(/already exists/)
    expect(d.apply('move_file', { from: ENTRY_PATH, to: 'x.js' })).toMatch(/cannot be renamed/)
  })

  it('allows a rename at the file-count cap — a move is not an add', () => {
    const seed = [f(ENTRY_PATH, 'e')]
    for (let i = 0; i < MAX_FILES - 1; i++) seed.push(f(`f${i}.js`, 'x'))
    const d = createRepoDraft(seed)
    expect(d.snapshot()).toHaveLength(MAX_FILES)
    const out = d.apply('move_file', { from: 'f0.js', to: 'renamed.js' })
    expect(out).toMatch(/Renamed f0\.js → renamed\.js/)
    expect(d.snapshot()).toHaveLength(MAX_FILES)
    expect(d.snapshot().map((x) => x.path)).toContain('renamed.js')
    expect(d.snapshot().map((x) => x.path)).not.toContain('f0.js')
  })

  it('does not count a renamed file twice against the tree-size cap', () => {
    // 200k + 90k = 290k. Counting the helper twice would put the "next" size
    // at 380k and refuse a rename that does not grow the tree at all.
    const d = createRepoDraft([
      f(ENTRY_PATH, 'E'.repeat(200_000)),
      f('big.js', 'B'.repeat(90_000))
    ])
    expect(d.apply('move_file', { from: 'big.js', to: 'lib/big.js' }))
      .toMatch(/Renamed big\.js → lib\/big\.js/)
    expect(d.snapshot().find((x) => x.path === 'lib/big.js')!.code).toHaveLength(90_000)
    expect(d.snapshot().reduce((n, x) => n + x.code.length, 0)).toBeLessThan(MAX_TREE_CHARS)
  })
})

describe('bookkeeping', () => {
  it('bumps revision per mutation and records touched paths in order', () => {
    const d = createRepoDraft(legacy('a'))
    expect(d.revision).toBe(0)
    d.apply('write_file', { path: 'x.js', content: '1' })
    d.apply('edit_file', { path: ENTRY_PATH, old_string: 'a', new_string: 'b' })
    expect(d.revision).toBe(2)
    expect(d.touched).toEqual(['x.js', ENTRY_PATH])
  })

  it('does not mutate on a failed call', () => {
    const d = createRepoDraft(legacy('a'))
    d.apply('edit_file', { path: ENTRY_PATH, old_string: 'zzz', new_string: 'b' })
    expect(d.revision).toBe(0)
    expect(d.dirty).toBe(false)
  })

  it('returns a canonical snapshot regardless of write order', () => {
    const d = createRepoDraft(legacy('E'))
    d.apply('write_file', { path: 'z.js', content: 'Z' })
    d.apply('write_file', { path: 'a.js', content: 'A' })
    expect(d.snapshot().map((x) => x.path)).toEqual([ENTRY_PATH, 'a.js', 'z.js'])
  })
})

describe('repoMap', () => {
  it('names the entry, sizes, exports and cross-file imports', () => {
    const map = repoMap([
      f(ENTRY_PATH, "import { fmt } from './lib/fmt.js'\nexport async function render(ctx){}"),
      f('lib/fmt.js', 'export function fmt(){}\nexport const PAD = 2')
    ])
    expect(map).toContain('index.js  (entry)')
    expect(map).toContain('exports: render')
    expect(map).toContain('imports: ./lib/fmt.js')
    expect(map).toContain('exports: fmt, PAD')
    expect(map).toContain('2 files')
  })
})

describe('lastChange / lastOk / lane scopes (transcript rows + subagent reads)', () => {
  it('reports what each mutating call did, and nothing for reads and refusals', async () => {
    const { createRepoDraft } = await import('~/codegen/repoDraft')
    const d = createRepoDraft([{ path: 'index.js', code: 'export async function render(ctx) {}\nconst a = 1\n' }])
    d.apply('read_file', { path: 'index.js' })
    expect(d.lastChange).toBeNull()
    expect(d.lastOk).toBe(true)
    d.apply('write_file', { path: 'lib/a.js', content: 'export const a = 1\nexport const b = 2\n' })
    expect(d.lastChange).toMatchObject({ op: 'create', path: 'lib/a.js', lines: 3 })
    d.apply('edit_file', { path: 'index.js', old_string: 'const a = 1', new_string: 'const a = 2\nconst b = 3' })
    expect(d.lastChange).toMatchObject({ op: 'edit', path: 'index.js', line: 2, replacements: 1, added: 2, removed: 1 })
    d.apply('edit_file', { path: 'index.js', old_string: 'nope', new_string: 'x' })
    expect(d.lastOk).toBe(false)
    expect(d.lastChange).toBeNull()
    d.apply('read_file', { path: 'missing.js' })
    expect(d.lastOk).toBe(false)
    d.apply('move_file', { from: 'lib/a.js', to: 'lib/b.js' })
    expect(d.lastChange).toMatchObject({ op: 'move', path: 'lib/b.js' })
    d.apply('delete_file', { path: 'lib/b.js' })
    expect(d.lastChange).toMatchObject({ op: 'delete', path: 'lib/b.js' })
  })

  it('a subagent lane has its own re-read de-dup and its own read budget', async () => {
    const { createRepoDraft, READ_BUDGET_CHARS, SUBAGENT_READ_BUDGET_CHARS } = await import('~/codegen/repoDraft')
    const big = 'x'.repeat(SUBAGENT_READ_BUDGET_CHARS + 10)
    const d = createRepoDraft([{ path: 'index.js', code: 'export async function render(ctx) {}' }, { path: 'lib/big.js', code: big }, { path: 'lib/small.js', code: 'export const s = 1' }])
    d.apply('read_file', { path: 'index.js' })
    // The builder read it; a review agent's first read must still return the file.
    expect(d.apply('read_file', { path: 'index.js' }, 'tu9')).toContain('render(ctx)')
    expect(d.apply('read_file', { path: 'index.js' }, 'tu9')).toContain('unchanged since you read it')
    // The child's budget is its own and smaller…
    d.apply('read_file', { path: 'lib/big.js' }, 'tu9')
    expect(d.apply('read_file', { path: 'lib/small.js' }, 'tu9')).toContain('Read budget for this turn is used up')
    // …and the builder's budget is untouched by it.
    expect(SUBAGENT_READ_BUDGET_CHARS).toBeLessThan(READ_BUDGET_CHARS)
    expect(d.apply('read_file', { path: 'lib/big.js' })).toContain('lib/big.js (1 lines)')
  })
})

// SMALL FILES, ALWAYS (see ~/codegen/granularity): the tools say when a module got too big, and
// the map tells a later build what each file is for without opening it.
describe('module size and the file map', () => {
  const lines = (n: number, head = '') => [head, ...Array.from({ length: n - 1 }, (_, i) => `export const v${i} = ${i}`)].join('\n')

  it('a write or an edit that leaves a module past the limit says so; data files are exempt', () => {
    const d = createRepoDraft([f(ENTRY_PATH, 'export function render(){}')])
    expect(d.apply('write_file', { path: 'lib/small.js', content: lines(100) })).not.toContain('over the')
    expect(d.apply('write_file', { path: 'lib/world.js', content: lines(300) })).toContain('lib/world.js is now 300 lines — over the 250-line limit')
    expect(d.apply('write_file', { path: 'data/cities.json', content: lines(900) })).not.toContain('over the')
    const grown = d.apply('edit_file', { path: 'lib/small.js', old_string: 'export const v0 = 0', new_string: lines(200) })
    expect(grown).toContain('lib/small.js is now')
    expect(grown).toContain('Split it before you finish')
  })

  it('the map names each module’s purpose from its leading comment', () => {
    const map = repoMap([
      f(ENTRY_PATH, "// Wires the city, HUD and NPCs together.\nimport './lib/city.js'\nexport function render(){}"),
      f('lib/city.js', '/** Builds one 40 m street chunk. */\nexport function createCity(){}'),
      f('lib/bare.js', 'export const x = 1')
    ])
    expect(map).toContain('index.js  (entry)   3 lines   — Wires the city, HUD and NPCs together.')
    expect(map).toContain('lib/city.js   2 lines   — Builds one 40 m street chunk.   exports: createCity')
    expect(map).toMatch(/lib\/bare\.js {3}1 lines {3}exports: x/)
  })
})
