// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  ENTRY_PATH,
  MAX_FILE_CHARS,
  MAX_FILES,
  MAX_TREE_CHARS,
  canonicalTree,
  commitFields,
  entryCode,
  isSingleFile,
  isValidPath,
  normalizeFiles,
  scannableCode,
  treeSize,
  validateFiles,
  versionFiles,
  type WidgetFile
} from '~/widgets/files'
import { hashWidgetCode, hashWidgetFiles, filesMatchHash } from '~/widgets/db/codeHash'

const f = (path: string, code = '') => ({ path, code })

describe('isValidPath', () => {
  it('accepts relative POSIX paths with a usable extension', () => {
    for (const p of ['index.js', 'chart.js', 'lib/format.js', 'ui/parts/row.js', 'data.json', 'theme.css', 'notes.md', 'my.file.js']) {
      expect(isValidPath(p), p).toBe(true)
    }
  })

  it('rejects traversal, absolutes and backslashes', () => {
    // Attacker-influenced input: these paths become import-map keys inside the sandbox.
    for (const p of ['../secret.js', 'a/../../b.js', '/etc/passwd.js', 'a//b.js', 'a/./b.js', 'lib\\win.js', './x.js']) {
      expect(isValidPath(p), p).toBe(false)
    }
  })

  it('rejects unusable extensions and unbounded shapes', () => {
    for (const p of ['', 'noext', 'run.sh', 'a.html', 'a/b/c/d/e/f.js', `${'x'.repeat(120)}.js`]) {
      expect(isValidPath(p), p).toBe(false)
    }
  })
})

describe('normalizeFiles', () => {
  it('puts the entry first and sorts the rest by path', () => {
    const out = normalizeFiles([f('lib/z.js'), f('a.js'), f(ENTRY_PATH), f('lib/a.js')])
    expect(out.map((x) => x.path)).toEqual([ENTRY_PATH, 'a.js', 'lib/a.js', 'lib/z.js'])
  })

  it('sorts by raw code units, not locale', () => {
    // localeCompare would order these differently under a Turkish or Swedish locale and
    // silently change the tree hash for identical code.
    const out = normalizeFiles([f('z.js'), f('a.js'), f('A.js'), f('_a.js')])
    expect(out.map((x) => x.path)).toEqual(['A.js', '_a.js', 'a.js', 'z.js'])
  })

  it('collapses duplicate paths last-wins and drops invalid ones', () => {
    const out = normalizeFiles([f('a.js', 'first'), f('../evil.js', 'x'), f('a.js', 'second')])
    expect(out).toEqual([{ path: 'a.js', code: 'second' }])
  })
})

describe('versionFiles — the legacy adapter', () => {
  it('reads a pre-repo version as exactly one entry file', () => {
    expect(versionFiles({ code: 'export function render(){}' })).toEqual([
      { path: ENTRY_PATH, code: 'export function render(){}' }
    ])
  })

  it('reads a blank version as one empty entry file, not an empty tree', () => {
    // Keeps the adapter total, and keeps a blank widget's hash equal to hashWidgetCode('').
    expect(versionFiles({ code: '' })).toEqual([{ path: ENTRY_PATH, code: '' }])
    expect(versionFiles(null)).toEqual([{ path: ENTRY_PATH, code: '' }])
  })

  it('prefers files over the legacy field and normalizes them', () => {
    const out = versionFiles({ code: 'stale', files: [f('b.js', 'B'), f(ENTRY_PATH, 'E')] })
    expect(out).toEqual([{ path: ENTRY_PATH, code: 'E' }, { path: 'b.js', code: 'B' }])
  })
})

describe('entryCode vs scannableCode', () => {
  const v = { files: [f(ENTRY_PATH, 'import "./lib/net.js"'), f('lib/net.js', 'fetch("https://x.test")'), f('data.json', '{"a":1}')] }

  it('entryCode returns the entry alone, byte-exact', () => {
    expect(entryCode(v)).toBe('import "./lib/net.js"')
  })

  it('scannableCode sees code hidden outside the entry — a privacy boundary', () => {
    // A raw fetch in a helper must trip the connection scanners exactly as one in index.js.
    expect(scannableCode(v)).toContain('fetch("https://x.test")')
    expect(scannableCode(v)).toContain('import "./lib/net.js"')
  })

  it('scannableCode excludes non-JS files, which would be false positives', () => {
    expect(scannableCode(v)).not.toContain('{"a":1}')
  })

  it('scannableCode joins on newlines so a trailing line comment cannot swallow the next file', () => {
    const joined = scannableCode({ files: [f(ENTRY_PATH, '// trailing comment'), f('a.js', 'fetch("https://y.test")')] })
    expect(joined.split('\n')).toContain('fetch("https://y.test")')
  })
})

describe('validateFiles', () => {
  it('accepts an ordinary tree', () => {
    expect(validateFiles([f(ENTRY_PATH, 'a'), f('lib/x.js', 'b')])).toBeNull()
  })

  it('requires an entry file', () => {
    expect(validateFiles([f('chart.js', 'x')])).toMatch(/index\.js/)
  })

  it('rejects an empty tree, a bad path, and each cap', () => {
    expect(validateFiles([])).toMatch(/at least one file/)
    expect(validateFiles([f(ENTRY_PATH, 'a'), f('../x.js', 'b')])).toMatch(/not a usable path/)
    expect(validateFiles([f(ENTRY_PATH, 'x'.repeat(MAX_FILE_CHARS + 1))])).toMatch(/too large/)
    const many = [f(ENTRY_PATH, '')].concat(
      Array.from({ length: MAX_FILES }, (_, i) => f(`m${i}.js`, ''))
    )
    expect(validateFiles(many)).toMatch(/Too many files/)
    const big = [f(ENTRY_PATH, 'x'.repeat(MAX_FILE_CHARS))].concat(
      Array.from({ length: 3 }, (_, i) => f(`m${i}.js`, 'x'.repeat(MAX_FILE_CHARS)))
    )
    expect(treeSize(big)).toBeGreaterThan(MAX_TREE_CHARS)
    expect(validateFiles(big)).toMatch(/too large to save/)
  })
})

describe('canonicalTree + hashWidgetFiles', () => {
  it('a one-file repo serialises to its bare source', () => {
    const code = 'export async function render(ctx){}'
    expect(isSingleFile([f(ENTRY_PATH, code)])).toBe(true)
    expect(canonicalTree([f(ENTRY_PATH, code)])).toBe(code)
  })

  it('THE IDENTITY RULE: a one-file repo hashes exactly as the bare string did', () => {
    // Published marketplace_assets rows, starter templates and widget_templates.code_hash
    // all carry hashes produced by hashWidgetCode. Breaking this doubles installed version
    // rails and marks every pre-repo version tampered.
    const code = 'export async function render(ctx){ ctx.mount.textContent = "hi" }'
    expect(hashWidgetFiles([f(ENTRY_PATH, code)])).toBe(hashWidgetCode(code))
    expect(hashWidgetFiles(versionFiles({ code }))).toBe(hashWidgetCode(code))
  })

  it('reproduces every published starter version hash through the tree path', () => {
    // The real artifacts, not a fixture — this is the assertion that would actually catch
    // an identity regression before it reached the marketplace.
    const root = join(process.cwd(), 'starter', 'widgets')
    const slugs = readdirSync(root)
    expect(slugs.length).toBeGreaterThan(0)
    let checked = 0
    for (const slug of slugs) {
      const tpl = JSON.parse(readFileSync(join(root, slug, 'template.json'), 'utf8')) as {
        versions?: { file?: string; provenance?: { codeHash?: string } }[]
      }
      for (const v of tpl.versions ?? []) {
        const stamped = v.provenance?.codeHash
        if (!stamped || !v.file) continue
        const code = readFileSync(join(root, slug, v.file), 'utf8')
        expect(hashWidgetFiles(versionFiles({ code })), `${slug}/${v.file}`).toBe(stamped)
        expect(filesMatchHash(versionFiles({ code }), stamped)).toBe(true)
        checked++
      }
    }
    expect(checked).toBeGreaterThanOrEqual(10)
  })

  it('distinguishes trees that differ only in how content is split across files', () => {
    // The NUL separator is what makes this injective: without it, moving a newline between
    // path and code could collide two different trees.
    const a: WidgetFile[] = [f(ENTRY_PATH, 'A'), f('b.js', 'B')]
    const b: WidgetFile[] = [f(ENTRY_PATH, 'A'), f('b.js', 'C')]
    const c: WidgetFile[] = [f(ENTRY_PATH, 'A'), f('bb.js', 'B')]
    const hashes = new Set([hashWidgetFiles(a), hashWidgetFiles(b), hashWidgetFiles(c)])
    expect(hashes.size).toBe(3)
  })

  it('is order-independent for the same tree — jsonb may reorder on the way back', () => {
    const one = hashWidgetFiles(normalizeFiles([f(ENTRY_PATH, 'E'), f('a.js', 'A'), f('lib/b.js', 'B')]))
    const two = hashWidgetFiles(normalizeFiles([f('lib/b.js', 'B'), f('a.js', 'A'), f(ENTRY_PATH, 'E')]))
    expect(one).toBe(two)
  })

  it('contains no literal NUL byte in the module source itself', () => {
    // The separator must be written as an escape; a raw NUL in a .ts file survives poorly
    // through editors, diffs and patch tooling.
    const src = readFileSync(join(process.cwd(), 'app', 'widgets', 'files.ts'), 'utf8')
    expect(src.includes(String.fromCharCode(0))).toBe(false)
  })
})

describe('commitFields — what a version actually stores', () => {
  it('stores NO files key for a single-file widget', () => {
    // The whole point: an existing widget's record is byte-identical to what it was
    // before repos — nothing new in the doc, nothing new for the SQL sanitizers to
    // carry, and no change to its content hash.
    expect(commitFields({ code: 'export function render(){}' }))
      .toEqual({ code: 'export function render(){}' })
    expect(commitFields({ files: [f(ENTRY_PATH, 'X')] })).toEqual({ code: 'X' })
  })

  it('stores the tree AND the entry as `code` once there is more than one file', () => {
    const out = commitFields({ files: [f('lib/a.js', 'A'), f(ENTRY_PATH, 'E')] })
    // `code` stays the entry so every legacy reader keeps working, and a client on an
    // older deploy fails on an unresolved import rather than rendering a blank tile.
    expect(out.code).toBe('E')
    expect(out.files).toEqual([{ path: ENTRY_PATH, code: 'E' }, { path: 'lib/a.js', code: 'A' }])
  })

  it('keeps a single-file commit on its pre-repo hash', () => {
    const code = 'export async function render(ctx){ ctx.mount.textContent = "hi" }'
    const stored = commitFields({ code })
    expect(hashWidgetFiles(versionFiles(stored))).toBe(hashWidgetCode(code))
  })

  it('is canonical regardless of the order the caller supplied', () => {
    const a = commitFields({ files: [f(ENTRY_PATH, 'E'), f('b.js', 'B'), f('a.js', 'A')] })
    const b = commitFields({ files: [f('b.js', 'B'), f('a.js', 'A'), f(ENTRY_PATH, 'E')] })
    expect(a).toEqual(b)
    expect(hashWidgetFiles(versionFiles(a))).toBe(hashWidgetFiles(versionFiles(b)))
  })
})

// normalizeFiles DROPS invalid paths, so a version whose `files` are ALL unusable would
// otherwise read back as an empty tree: entryCode/scannableCode return '', the dedupe key
// collapses and the runtime is handed nothing to link. `code` is always the entry, so the
// legacy single-file shape is the honest answer there.
describe('versionFiles never returns an empty tree', () => {
  it('falls back to the legacy shape when every stored path is unusable', () => {
    const v = { code: 'export function render(){}', files: [{ path: '../../etc/passwd.js', code: 'x' }, { path: '/abs.js', code: 'y' }] }
    expect(versionFiles(v)).toEqual([{ path: 'index.js', code: 'export function render(){}' }])
    expect(entryCode(v)).toBe('export function render(){}')
    expect(scannableCode(v)).toBe('export function render(){}')
  })

  it('keeps the valid files when only SOME paths are unusable', () => {
    const v = { code: 'entry', files: [{ path: 'index.js', code: 'entry' }, { path: '../x.js', code: 'bad' }, { path: 'lib/ok.js', code: 'ok' }] }
    expect(versionFiles(v).map((f) => f.path)).toEqual(['index.js', 'lib/ok.js'])
  })
})
