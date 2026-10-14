import { describe, expect, it } from 'vitest'
import { lintWidgetPerformance, PERFORMANCE_CONTRACT_PROMPT } from '~/codegen/widgetPerf'
import { WIDGET_CONTRACT_PROMPT, WIDGET_STARTER_TEMPLATE, buildVerifierLint } from '~/codegen/widgetPrompt'

const paintsFirst = `export async function render(ctx) {
  ctx.mount.innerHTML = '<div class="skeleton"></div>'
  const { createChart } = await import('https://esm.sh/lightweight-charts@4')
  const rows = await ctx.data.history({ symbol: 'BTC', interval: '1h', limit: 100 })
  ctx.mount.innerHTML = ''
}`

describe('the widget performance contract', () => {
  it('is part of the builder prompt', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain(PERFORMANCE_CONTRACT_PROMPT)
    expect(WIDGET_CONTRACT_PROMPT).toMatch(/PAINT FIRST, THEN LOAD/)
  })

  it('accepts a widget that paints before it awaits', () => {
    expect(lintWidgetPerformance(paintsFirst)).toEqual([])
  })

  it('flags a widget that awaits a library before painting anything', () => {
    const code = `export async function render(ctx) {
  const { createChart } = await import('https://esm.sh/lightweight-charts@4')
  ctx.mount.innerHTML = 'x'
}`
    expect(lintWidgetPerformance(code)[0]).toMatch(/BEFORE it touches ctx\.mount/)
  })

  it('flags a data await ahead of the first paint (arrow-function render too)', () => {
    const code = `export const render = async (ctx) => {
  const rows = await ctx.data.history({ symbol: 'BTC' })
  ctx.mount.textContent = String(rows.length)
}`
    expect(lintWidgetPerformance(code)).toHaveLength(1)
  })

  it('does not count an await that only appears in a comment', () => {
    const code = `export async function render(ctx) {
  // we await the data below
  ctx.mount.textContent = 'loading'
  await ctx.data.history({})
}`
    expect(lintWidgetPerformance(code)).toEqual([])
  })

  it('leaves a render that hands the mount to a helper alone', () => {
    const code = `export async function render(ctx) {
  paint(ctx)
  await load(ctx)
}`
    expect(lintWidgetPerformance(code)).toEqual([])
  })

  it('leaves `await helper(ctx)` alone — the awaited helper receives the mount and may paint first', () => {
    // The shape of a real shared Leaflet bootstrap: boot() styles ctx.mount and appends a
    // background BEFORE it awaits the library.
    const code = `async function boot(ctx) { ctx.mount.appendChild(document.createElement('div')); await import('https://esm.sh/leaflet@1.9.4') }
export async function render(ctx) {
  const b = await boot(ctx)
  const head = b.chip(ctx.mount)
}`
    expect(lintWidgetPerformance(code)).toEqual([])
  })

  it('still flags an await on a call that does not receive the mount, followed by the paint', () => {
    const code = `export async function render(ctx) {
  const rows = await ctx.data.history({ symbol: 'BTC' })
  ctx.mount.textContent = String(rows.length)
}`
    expect(lintWidgetPerformance(code)).toHaveLength(1)
  })

  it('flags a sub-250ms interval and not a sensible one', () => {
    const fast = `${paintsFirst}\nsetInterval(() => tick(), 16)`
    const ok = `${paintsFirst}\nsetInterval(() => tick(), 5000)`
    expect(lintWidgetPerformance(fast)[0]).toMatch(/16 ms/)
    expect(lintWidgetPerformance(ok)).toEqual([])
  })

  it('rides the verifier check without turning a clean widget red', () => {
    expect(buildVerifierLint()(WIDGET_STARTER_TEMPLATE).filter((i) => /PERFORMANCE|ctx\.mount/.test(i))).toEqual([])
  })
})

describe('ctx.store used as a time series', () => {
  const tracker = (loop: string) => `export async function render(ctx) {
  ctx.mount.textContent = 'loading'
  let n = 0
  ${loop}
}`

  it('flags a key per sample written from a timer', () => {
    const code = tracker("setInterval(() => { ctx.store.put('perf:' + n++, { t: Date.now() }) }, 5000)")
    expect(lintWidgetPerformance(code).join(' ')).toMatch(/key per sample/)
  })

  it('flags a template-literal key from a live subscription', () => {
    const code = tracker('ctx.data.subscribe({ symbol: "BTC" }, (c) => { ctx.store.put(`pnl:${Date.now()}`, c) })')
    expect(lintWidgetPerformance(code).join(' ')).toMatch(/tombstone/)
  })

  it('flags pruning old keys down to a size', () => {
    const code = tracker(`const MAX_SAMPLES = 2000
  async function prune(keys) { while (keys.length > MAX_SAMPLES) { await ctx.store.delete(keys.shift().key) } }`)
    expect(lintWidgetPerformance(code).join(' ')).toMatch(/pruning old samples/)
  })

  it('flags a trim-then-forEach prune', () => {
    const code = tracker('keys.slice(0, keys.length - 500).forEach((k) => ctx.store.delete(k))')
    expect(lintWidgetPerformance(code).join(' ')).toMatch(/pruning old samples/)
  })

  it('leaves a single constant key written on a timer alone', () => {
    const code = tracker("setInterval(() => ctx.store.put('last', { n: n++ }), 5000)")
    expect(lintWidgetPerformance(code)).toEqual([])
  })

  it('leaves an ordinary todo list alone, including "clear completed"', () => {
    const code = tracker(`const add = (text) => ctx.store.put('todo:' + crypto.randomUUID(), { text, done: false })
  const clearDone = (items) => items.filter((i) => i.done).forEach((i) => ctx.store.delete(i.key))
  for (const it of []) { if (it.done) ctx.store.delete(it.key) }`)
    expect(lintWidgetPerformance(code)).toEqual([])
  })

  it('does not trip over a store call that is only mentioned in a string or comment', () => {
    const code = tracker("// setInterval(() => ctx.store.put('perf:' + n, 1), 5)\n  const s = 'ctx.store.delete(x)'")
    expect(lintWidgetPerformance(code)).toEqual([])
  })

  it('the builder prompt carries the rule where the model reads about ctx.store', () => {
    expect(WIDGET_CONTRACT_PROMPT).toMatch(/NEVER use ctx\.store for a time series/)
    expect(WIDGET_CONTRACT_PROMPT).toMatch(/KEEP STORAGE WRITES COLD/)
  })
})
