// @vitest-environment node
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import * as compatibility from '~/widgets/starterRuntimeCompatibility'
import { STARTER_PERSISTENCE_PATCHES } from '~/widgets/starterPersistencePatches'
import { importsOf, linkWidgetFiles } from '~/widgets/moduleGraph'
import { dataSourceOf, validateDataSource } from '~/widgets/dataCollab/source'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')
const sourceOf = (patch: typeof STARTER_PERSISTENCE_PATCHES[number], target = false) => {
  const text = read(target ? patch.target : patch.source)
  return patch.form === 'trimmed' ? text.trim() : text
}
const digest = (text: string) => createHash('sha512').update(text).digest('hex')
function compiled(code: string, mode: 'widget' | 'link' = 'widget', extra: { path: string, code: string }[] = []) {
  const files = [{ path: 'index.js', code }, ...extra]
  const before = structuredClone(files)
  const linked = linkWidgetFiles(files, mode)
  expect(files).toEqual(before)
  if (!linked.ok) throw new Error(linked.error)
  return Buffer.from(linked.linked.entryUrl.split(',')[1]!, 'base64').toString('utf8')
}
const legacy = (slug: string) => read(`starter/templates/${slug}/${slug === 'todo' ? 'v2.js' : 'v1.js'}`).trim()
function section(code: string, start: string, end: string) {
  const from = code.indexOf(start), to = code.indexOf(end, from)
  expect(from).toBeGreaterThanOrEqual(0)
  expect(to).toBeGreaterThan(from)
  return code.slice(from, to)
}

describe('exact older starter execution compatibility', () => {
  it('covers only the audited legacy programs and both real source representations', () => {
    expect(new Set(STARTER_PERSISTENCE_PATCHES.map(patch => patch.source)).size).toBe(21)
    expect(STARTER_PERSISTENCE_PATCHES).toHaveLength(42)
  })

  it.each(STARTER_PERSISTENCE_PATCHES)('compiles $source ($form) to the exact fixed program without changing stored input', patch => {
    const source = sourceOf(patch), target = sourceOf(patch, true)
    expect([source.length, digest(source)]).toEqual([patch.inputLength, patch.inputHash])
    expect([target.length, digest(target)]).toEqual([patch.outputLength, patch.outputHash])
    expect(compatibility.applyStarterPersistenceCompatibility(source)).toBe(target)
    expect(compiled(source)).toBe(target)
    expect(importsOf(target).map(ref => ref.specifier)).toEqual(importsOf(source).map(ref => ref.specifier))
    expect(compatibility.applyStarterPersistenceCompatibility(target)).toBe(target)
  })

  it('skips same-length edits, extra whitespace, added files and Link programs', () => {
    const original = legacy('one-line')
    const edited = original.slice(0, 3) + (original[3] === 'X' ? 'Y' : 'X') + original.slice(4)
    expect(edited.length).toBe(original.length)
    for (const source of [edited, '\n' + original, original.replace(/\n/g, '\r\n')]) {
      expect(compatibility.applyStarterPersistenceCompatibility(source)).toBe(source)
    }
    expect(compiled(original, 'link')).toBe(original)
    expect(compiled(original, 'widget', [{ path: 'helper.js', code: 'export const custom=true;' }])).toBe(original)
    expect(compiled(original, 'widget', [{ path: 'README.md', code: 'My customization' }])).toBe(original)
  })

  it('refuses corrupt known-source hunks or final fingerprints without executing a partial or legacy fallback', () => {
    const patch = STARTER_PERSISTENCE_PATCHES[0]!, source = sourceOf(patch)
    for (const broken of [
      { ...patch, hunks: [[0, 1, ['corrupt']]] as const },
      { ...patch, outputHash: '0'.repeat(128) },
      { ...patch, outputLength: patch.outputLength + 1 }
    ]) expect(() => compatibility.applyStarterPersistenceCompatibility(source, [broken])).toThrow('could not be verified')
    const failure = vi.spyOn(compatibility, 'applyStarterPersistenceCompatibility').mockImplementationOnce(() => { throw new Error('Known starter persistence fix could not be verified') })
    try {
      expect(linkWidgetFiles([{ path: 'index.js', code: source }])).toEqual({ ok: false, error: 'Known starter persistence fix could not be verified' })
    } finally { failure.mockRestore() }
  })

  it('keeps original shared source and record fingerprints instead of publishing transformed source', () => {
    const code = legacy('todo'), source = { code, files: [{ path: 'index.js', code }] }
    const before = structuredClone(source)
    expect(dataSourceOf(source)).toEqual(source)
    expect(validateDataSource(source)).toEqual(source)
    expect(source).toEqual(before)
    expect(compiled(code)).not.toBe(code)
  })

  it('journals the last input immediately for an already installed old One Line program', () => {
    const state = { draft: { d: '2026-11-16', t: 'Before', custom: false }, setting: 0 }
    const ctx = { state, setState: vi.fn((patch: object) => Object.assign(state, patch)) }
    const body = section(compiled(legacy('one-line')), '  let draftT = 0', '  cleanups.push(() => clearTimeout(draftT))')
    const save = new Function('ctx', body + '; return saveDraftState;')(ctx) as (day: string, text: string) => void
    save('2026-11-16', 'Final typed input')
    expect(ctx.setState).toHaveBeenCalledOnce()
    expect(state).toMatchObject({ draft: { t: 'Final typed input', custom: false, schemaVersion: 1 }, setting: 0 })
  })

  it.each(['v1.js', 'v2.js'])('keeps completed task history after absence for the already installed Todo %s program', version => {
    const task = { id: 'old', day: '2026-01-01', done: true, doneDay: '2026-01-01', text: 'Keep my completed task' }
    const tasks = new Map([['old', task]])
    const ctx = { store: { put: vi.fn(), delete: vi.fn() } }
    const body = section(compiled(read(`starter/templates/todo/${version}`).trim()), '  function rollover(initial)', '  let midT = 0')
    const rollover = new Function('tasks', 'ctx', 'renderAll', 'scheduleMidnight', 'keyOf', 'todayD', 'dayDiff', 'let today;' + body + '; return rollover;')(
      tasks, ctx, vi.fn(), vi.fn(), () => '2026-11-16', () => new Date('2026-11-16'), () => 300
    ) as (initial: boolean) => void
    rollover(true)
    expect(tasks.get('old')).toBe(task)
    expect(ctx.store.delete).not.toHaveBeenCalled()
  })

  it.each(['v1.js', 'v2.js', 'v3.js'])('journals Notes Board %s edits immediately while retaining legacy fields', version => {
    const note = { key: 'note:one', id: 'one', text: 'Final edit', done: false, custom: 0 }
    const put = vi.fn(async () => true)
    const body = section(compiled(read(`starter/widgets/notes-board/${version}`).trim()), '  function flushSave(key)', '  function updateBadge()')
    const schedule = new Function('notes', 'pendingSaves', 'ctx', body + '; return scheduleSave;')([note], {}, { store: { put } }) as (key: string) => void
    schedule(note.key)
    expect(put).toHaveBeenCalledWith('note:one', { id: 'one', text: 'Final edit', done: false, custom: 0, schemaVersion: 1 })
  })

  it.each(['v1.js', 'v2.js', 'v3.js'])('restores the legacy Prediction Markets %s preference without rewriting saved state', version => {
    const state = { volField: 'liquidity', searchQuery: 'Saved filter', custom: false }
    const setState = vi.fn(), search = { value: '' }
    const body = section(compiled(read(`starter/widgets/prediction-markets/${version}`).trim()), '  let allMarkets = []', '  let loading = false')
    const restored = new Function('ctx', 'searchEl', 'sortBtns', body + '; return {sortKey, searchQuery};')({ state, setState }, search, [])
    expect(restored).toEqual({ sortKey: 'liquidity', searchQuery: 'Saved filter' })
    expect(search.value).toBe('Saved filter')
    expect(state).toEqual({ volField: 'liquidity', searchQuery: 'Saved filter', custom: false })
    expect(setState).not.toHaveBeenCalled()
  })
})
