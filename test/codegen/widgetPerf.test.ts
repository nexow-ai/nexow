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
