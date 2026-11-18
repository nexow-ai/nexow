// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hashWidgetCode } from '~/widgets/db/codeHash'
import { WIDGET_PERSISTENCE_PROMPT } from '~/codegen/widgetPersistence'

const root = fileURLToPath(new URL('../../starter/', import.meta.url))
function active(folder: string, slug: string) {
  const template = JSON.parse(readFileSync(`${root}/${folder}/${slug}/template.json`, 'utf8')) as {
    activeVersionId: string, codeHash: string,
    versions: { id: string, file: string, provenance?: { codeHash?: string } }[]
  }
  const version = template.versions.find(v => v.id === template.activeVersionId)!
  return { template, version, code: readFileSync(`${root}/${folder}/${slug}/${version.file}`, 'utf8') }
}
function section(code: string, from: string, until: string) {
  const start = code.indexOf(from)
  const end = code.indexOf(until, start)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  return code.slice(start, end)
}
function stateContext(initial: Record<string, unknown>) {
  const state = structuredClone(initial)
  return { state, setState: vi.fn((patch: Record<string, unknown>) => { Object.assign(state, patch) }) }
}
afterEach(() => vi.restoreAllMocks())

const changed = [
  ['templates', 'sticky-notes'], ['templates', 'one-line'], ['templates', 'daily-prompt'],
  ['templates', 'dream-journal'], ['templates', 'hiit-timer'], ['templates', 'tally'],
  ['templates', 'compound'], ['templates', 'loan-calc'], ['templates', 'unit-converter'],
  ['templates', 'minesweeper'], ['templates', 'drum-pad'], ['templates', 'decision-wheel'],
  ['templates', 'todo'], ['templates', 'sketch-pad'], ['widgets', 'notes-board'],
  ['widgets', 'prediction-markets']
] as const

describe('authored starter persistence', () => {
  it.each(changed)('keeps historical source and a matching new active hash for %s/%s', (folder, slug) => {
    const { template, version, code } = active(folder, slug)
    expect(hashWidgetCode(code)).toBe(template.codeHash)
    expect(version.provenance?.codeHash).toBe(template.codeHash)
    expect(template.versions.length).toBeGreaterThan(1)
    const previous = template.versions.at(-2)!
    const previousCode = readFileSync(`${root}/${folder}/${slug}/${previous.file}`, 'utf8')
    expect(hashWidgetCode(previousCode)).toBe(previous.provenance!.codeHash)
  })

  it('journals the latest one-line draft synchronously and keeps unknown saved fields', () => {
    const { code } = active('templates', 'one-line')
    const ctx = stateContext({ draft: { d: '2026-11-16', t: 'Before', extra: false }, anotherSetting: 0 })
    const source = section(code, '  let draftT = 0', '  cleanups.push(() => clearTimeout(draftT))')
    const save = new Function('ctx', `${source}; return saveDraftState;`)(ctx) as (day: string, text: string) => void
    save('2026-11-16', 'Last typed input')
    expect(ctx.state).toMatchObject({ draft: { t: 'Last typed input', extra: false, schemaVersion: 1 }, anotherSetting: 0 })
    save('2026-11-16', '')
    expect(ctx.state.draft).toBeNull()
  })

  it('sends sticky-note edits immediately instead of waiting for a cleanup timer', () => {
    const { code } = active('templates', 'sticky-notes')
    const note = { id: 'n', text: 'Last edit', extra: { keep: true } }
    const put = vi.fn()
    const source = section(code, '  function putSoon(n)', '  function flush(id)')
    const save = new Function('pending', 'notes', 'put', `${source}; return putSoon;`)(new Map(), new Map([['n', note]]), put) as (value: object) => void
    save(note)
    expect(put).toHaveBeenCalledWith(note)
  })

  it('sends counter progress immediately with an independent snapshot', () => {
    const { code } = active('templates', 'tally')
    const source = section(code, '  const queue = (k, v)', '  cleanups.push(() => flush())')
    const pending = new Map()
    const flush = vi.fn()
    const queue = new Function('pending', 'flush', `${source}; return queue;`)(pending, flush) as (key: string, value: unknown) => void
    const value = { count: 0, enabled: false }
    queue('tc:one', value)
    value.count = 99
    expect(flush).toHaveBeenCalledOnce()
    expect(pending.get('tc:one')).toEqual({ count: 0, enabled: false })
  })

  it('retains old completed todo tasks on load and resumed day rollover while carrying unfinished tasks', async () => {
    const { code } = active('templates', 'todo')
    const completed = { id: 'finished', text: 'Keep my completed task', day: '2026-09-01', done: true,
      doneDay: '2026-09-01', doneAt: 1_788_220_800_000, created: 1_788_220_000_000, custom: { keep: false } }
    const unfinished = { id: 'unfinished', text: 'Carry this forward', day: '2026-11-01', done: false, created: 1 }
    const stored = new Map<string, unknown>([
      ['meta', { seeded: true }], ['task:finished', structuredClone(completed)], ['task:unfinished', unfinished]
    ])
    let day = new Date(2026, 10, 16)
    const keyOf = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    const todayD = () => new Date(day)
    const addDays = (date: Date, count: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + count)
    let resume!: () => void, pause!: () => void
    const ctx = {
      paused: false,
      store: {
        list: vi.fn(async () => [...stored].map(([key, value]) => ({ key, value }))),
        put: vi.fn(async (key: string, value: unknown) => { stored.set(key, structuredClone(value)) }),
        delete: vi.fn(async (key: string) => { stored.delete(key) })
      },
      onPause: (callback: () => void) => { pause = callback; return () => {} },
      onResume: (callback: () => void) => { resume = callback; return () => {} }
    }
    const tasks = new Map<string, Record<string, unknown>>(), cleanups: (() => void)[] = []
    const renderAll = vi.fn(), showError = vi.fn()
    const source = section(code, '  async function load()', '  function showError(e)')
    const load = new Function('ctx', 'tasks', 'scroller', 'cleanups', 'keyOf', 'todayD', 'addDays', 'renderAll', 'showError', 'SAMPLES', 'stopFx',
      `let today = keyOf(todayD()), loaded = false; ${source}; return load;`)(ctx, tasks, { querySelector: () => null }, cleanups,
      keyOf, todayD, addDays, renderAll, showError, vi.fn(() => []), vi.fn()) as () => Promise<void>
    try {
      await load()
      expect(showError).not.toHaveBeenCalled()
      expect(ctx.store.delete).not.toHaveBeenCalled()
      expect(tasks.get('finished')).toEqual(completed)
      expect(stored.get('task:finished')).toEqual(completed)
      expect(tasks.get('unfinished')).toMatchObject({ day: '2026-11-16', from: '2026-11-01', cd: '2026-11-16' })
      pause()
      day = new Date(2026, 11, 10)
      resume()
      expect(ctx.store.delete).not.toHaveBeenCalled()
      expect(tasks.get('finished')).toEqual(completed)
      expect(stored.get('task:finished')).toEqual(completed)
      expect(tasks.get('unfinished')).toMatchObject({ day: '2026-12-10', from: '2026-11-01', cd: '2026-12-10' })
      expect(ctx.store.put).toHaveBeenCalledTimes(2)
      expect(renderAll.mock.calls.map(([initial]) => initial)).toEqual([true, false])
    } finally {
      cleanups.forEach(cleanup => cleanup())
    }
  })

  it('restores todo composer drafts and clears them only after the task commit succeeds', async () => {
    const { code } = active('templates', 'todo')
    const ctx = stateContext({ composerDraft: { text: 'Unsubmitted task', custom: false }, themeChoice: 0 })
    const input = { value: '', addEventListener: vi.fn(), focus: vi.fn() }
    const addBtn = { disabled: true }
    const addTask = vi.fn(async () => false)
    const source = section(code, '  const savedComposer =', "  input.addEventListener('keydown'")
    const composer = new Function('ctx', 'input', 'addBtn', 'loaded', 'toast', 'addTask', 'composerP', `${source}; return { submit, saveComposer };`)(ctx, input, addBtn, true, vi.fn(), addTask, 0) as { submit: () => Promise<void>, saveComposer: () => void }
    expect(input.value).toBe('Unsubmitted task')
    input.value = 'Latest draft'; composer.saveComposer()
    expect(ctx.state).toMatchObject({ composerDraft: { text: 'Latest draft', custom: false }, themeChoice: 0 })
    await composer.submit()
    expect(input.value).toBe('Latest draft')
    expect(ctx.state.composerDraft).toMatchObject({ text: 'Latest draft' })
    let finish!: (saved: boolean) => void
    addTask.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const saving = composer.submit()
    expect(ctx.state.composerDraft).toMatchObject({ text: 'Latest draft' })
    finish(true)
    await saving
    expect(input.value).toBe('')
    expect(ctx.state.composerDraft).toBeNull()
  })

  it('keeps legacy HIIT session fields and derives elapsed time across reload, pause and backgrounding', () => {
    const { code } = active('templates', 'hiit-timer')
    const migrateSource = section(code, '  function cleanLive(v)', '  const wlist =')
    const migrate = new Function('cleanCfg', migrateSource + '; return cleanLive;')((cfg: object) => cfg) as (value: Record<string, unknown>) => Record<string, unknown>
    const saved = migrate({ id: 'run', at: 1000, pausedMs: 2000, pausedAt: null, name: 'Mine', cfg: { rest: 0, moves: [], extra: false }, futureSetting: 'keep' })
    expect(saved).toMatchObject({ schemaVersion: 1, pausedMs: 2000, cfg: { rest: 0, extra: false }, futureSetting: 'keep' })
    const formula = section(code, '  const elapsedS =', '  const posAt =')
    const restored = new Function('live', formula + '; return elapsedS;')(structuredClone(saved)) as (now: number) => number
    expect(restored(13_000)).toBe(10)
    expect(restored(3_613_000)).toBe(3610)
    const paused = new Function('live', formula + '; return elapsedS;')({ ...saved, pausedAt: 13_000 }) as (now: number) => number
    expect(paused(3_613_000)).toBe(10)
  })

  it.each([
    // v7 reads sort/sortKey only; the older volField is no longer restored.
    [{ volField: 'liquidity', custom: false }, 'volume24hr'],
    [{ sortKey: 'volume', volField: 'liquidity', custom: false }, 'volume'],
    [{ sort: 'move', sortKey: 'volume', custom: false }, 'move'],
    [{ sortKey: 'invalid', volField: 'liquidity', custom: false }, 'volume24hr'],
    [{ sortKey: 'invalid', volField: 'invalid', custom: false }, 'volume24hr']
  ] as const)('restores prediction-market sort preferences without writing or dropping legacy fields: %j', (saved, expected) => {
    const { code } = active('widgets', 'prediction-markets')
    const ctx = stateContext(saved), before = structuredClone(ctx.state)
    const source = section(code, '  const S = ctx.state || {};', '  const save = ')
    const restored = new Function('ctx', `${source}; return pref;`)(ctx) as { sort: string }
    expect(restored.sort).toBe(expected)
    expect(ctx.state).toEqual(before)
    expect(ctx.state.custom).toBe(false)
    expect(ctx.setState).not.toHaveBeenCalled()
  })

  it('the generation deadline example preserves endAt through a suspended/reloaded runtime', () => {
    const ctx = stateContext({})
    const date = vi.spyOn(Date, 'now').mockReturnValue(1000)
    const start = WIDGET_PERSISTENCE_PROMPT.match(/const endAt = Date\.now\(\) \+ durationMs; ctx\.setState\(\{timer:\{schemaVersion:1,endAt\}\}\)/)![0]
    new Function('ctx', 'durationMs', start)(ctx, 5000)
    const restored = stateContext(ctx.state)
    const remaining = new Function('ctx', 'return Math.max(0, (ctx.state.timer?.endAt ?? Date.now()) - Date.now())') as (ctx: unknown) => number
    date.mockReturnValue(4000)
    expect(remaining(restored)).toBe(2000)
    date.mockReturnValue(10_000)
    expect(remaining(restored)).toBe(0)
    expect(restored.state).toEqual({ timer: { schemaVersion: 1, endAt: 6000 } })
  })
})
