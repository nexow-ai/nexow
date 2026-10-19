// @vitest-environment node
//
// server/widgetApps/prelude/processors.mjs is GENERATED from app/widgets/apps/processors.ts
// and checked in (the prelude is uploaded as source text). This fails when the two drift
// — fix with `bun run gen:processors` — and proves the shipped JavaScript behaves like
// the TypeScript every unit test exercises.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { buildProcessorsModule, PROCESSORS_MODULE_PATH } from '~~/scripts/gen-widget-processors.mjs'
import * as ts from '~/widgets/apps/processors'

describe('processors.mjs (the @nexow/processors module)', () => {
  it('is up to date with app/widgets/apps/processors.ts — run `bun run gen:processors`', async () => {
    expect(readFileSync(PROCESSORS_MODULE_PATH, 'utf8')).toBe(await buildProcessorsModule())
  })

  it('has no runtime import and exports what the TypeScript exports at runtime', async () => {
    const source = readFileSync(PROCESSORS_MODULE_PATH, 'utf8')
    expect(source).not.toMatch(/^\s*import\s/m)
    const js = await import(/* @vite-ignore */ pathToFileURL(PROCESSORS_MODULE_PATH).href)
    const runtimeKeys = Object.keys(ts).filter((k) => typeof (ts as Record<string, unknown>)[k] !== 'undefined').sort()
    expect(Object.keys(js).sort()).toEqual(runtimeKeys)
    expect(Object.keys(js.PROCESSORS).sort()).toEqual(Object.keys(ts.PROCESSORS).sort())
  })

  it('runs a processor exactly like the TypeScript', async () => {
    const js = await import(/* @vite-ignore */ pathToFileURL(PROCESSORS_MODULE_PATH).href)
    const spec = { processor: 'threshold', source: { provider: 'binance', symbol: 'ETHUSDT', interval: '15m' }, params: { field: 'close', op: 'gt', value: 100 }, signal: { topic: 'eth-level' } }
    const checked = ts.validateSpec(spec)
    expect(checked.ok).toBe(true)
    expect(js.validateSpec(spec)).toEqual(checked)
    const candle = (close: number, i: number) => ({ time: 1_700_000_000_000 + i * 900_000, open: close, high: close, low: close, close, volume: 1 })
    const below = [90, 95].map(candle)
    const crossed = [90, 95, 120].map(candle)
    // Edge-triggered: the first run seeds state, the crossing run fires.
    const seededJs = js.runProcessor(spec, below, {}, 1_700_000_001_000)
    const seededTs = ts.runProcessor(spec as ts.BotSpec, below, {}, 1_700_000_001_000)
    expect(seededJs).toEqual(seededTs)
    const firedJs = js.runProcessor(spec, crossed, seededJs.state, 1_700_000_003_000)
    const firedTs = ts.runProcessor(spec as ts.BotSpec, crossed, seededTs.state, 1_700_000_003_000)
    expect(firedTs.signals).toHaveLength(1)
    expect(firedJs).toEqual(firedTs)
    expect(js.rsiValue(crossed, 2)).toEqual(ts.rsiValue(crossed, 2))
  })
})
