import { describe, it, expect } from 'vitest'
import { scanBusTopics, scanWireTopics, topicMismatches, wireSource, WIRE_SOURCE_BUDGET } from '~/widgets/busTopics'

describe('scanBusTopics', () => {
  it('reads literal emit and on topics in any quote style', () => {
    const t = scanBusTopics(`
      ctx.emit('symbol', s)
      ctx.emit("timeframe", tf)
      const off = ctx.on(\`selection\`, (v) => v)
      ctx?.on( 'symbol' , cb)
    `)
    expect(t.emits).toEqual(['symbol', 'timeframe'])
    expect(t.reacts).toEqual(['selection', 'symbol'])
    expect(t.emitsAny && t.reactsAny).toBe(true)
    expect(t.dynamicEmit || t.dynamicReact).toBe(false)
  })

  it('flags a computed topic instead of guessing it', () => {
    const t = scanBusTopics('ctx.emit(`click:${name}`, p); ctx.on(topicFor(x), cb)')
    expect(t.emits).toEqual([])
    expect(t.emitsAny).toBe(true)
    expect(t.dynamicEmit).toBe(true)
    expect(t.dynamicReact).toBe(true)
  })

  it('ignores calls that are only in comments', () => {
    const t = scanBusTopics(`// ctx.emit('symbol', s)\n/* ctx.on('tf', cb) */\nrender()`)
    expect(t.emitsAny || t.reactsAny).toBe(false)
  })
})

describe('scanWireTopics', () => {
  it('reads each side of a wire', () => {
    const w = scanWireTopics(`export function connect(ctx){
      ctx.fromA('symbol', s => ctx.toB('ticker', s));
      ctx.fromB('tf', t => ctx.toA('timeframe', t));
    }`)
    expect(w).toEqual({ fromA: ['symbol'], toB: ['ticker'], fromB: ['tf'], toA: ['timeframe'], dynamic: false })
  })
})

describe('topicMismatches', () => {
  const widget = scanBusTopics("ctx.emit('ticker', s); ctx.on('ticker', cb)")

  it('names a topic the wire waits for that the widget never emits', () => {
    expect(topicMismatches({ listens: ['symbol'], sends: [] }, widget)).toEqual({ notEmitted: ['symbol'], notHeard: [] })
  })

  it('names a topic the wire sends that the widget never listens for', () => {
    expect(topicMismatches({ listens: [], sends: ['symbol', 'ticker'] }, widget)).toEqual({ notEmitted: [], notHeard: ['symbol'] })
  })

  it('stays quiet when the widget computes a topic name — it could be anything', () => {
    const dynamic = scanBusTopics("ctx.emit('ticker', s); ctx.emit(name, v); ctx.on(name, cb)")
    expect(topicMismatches({ listens: ['symbol'], sends: ['symbol'] }, dynamic)).toEqual({ notEmitted: [], notHeard: [] })
  })

  it('leaves a widget that does not speak the bus at all to the coarser advisory', () => {
    const silent = scanBusTopics('render()')
    expect(topicMismatches({ listens: ['symbol'], sends: ['symbol'] }, silent)).toEqual({ notEmitted: [], notHeard: [] })
  })
})

describe('wireSource', () => {
  it('shows every frontend file, not just the entry', () => {
    const src = wireSource({
      code: 'import "./lib/ui.js"',
      files: [
        { path: 'index.js', code: "import { mount } from './lib/ui.js'\nexport function render(ctx){ mount(ctx) }" },
        { path: 'lib/ui.js', code: "export function mount(ctx){ ctx.on('symbol', cb); ctx.emit('symbol', s) }" },
        { path: 'backend/index.js', code: "export default { fetch(){ return 'secret-backend' } }" },
        { path: 'README.md', code: '# docs' }
      ]
    })
    expect(src).toContain('// file: lib/ui.js')
    expect(src).toContain("ctx.on('symbol'")
    expect(src).not.toContain('secret-backend')
    expect(src).not.toContain('# docs')
  })

  it('cuts a large widget down to the code around its bus calls', () => {
    const filler = Array.from({ length: 4000 }, (_, i) => `const pad${i} = ${i} // rendering detail`).join('\n')
    const src = wireSource({
      code: '',
      files: [
        { path: 'index.js', code: filler },
        { path: 'lib/chart.js', code: `${filler}\nctx.on('symbol', (s) => load(s))\n${filler}` }
      ]
    })
    expect(src.length).toBeLessThanOrEqual(WIRE_SOURCE_BUDGET)
    expect(src).toContain('listens for: symbol')
    expect(src).toContain("ctx.on('symbol', (s) => load(s))")
    // index.js has no bus call, so none of it is spent.
    expect(src).not.toContain('// file: index.js')
  })
})
