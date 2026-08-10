// The REPL runtime is a source STRING that runs inside the sandbox iframe, so it
// can't be imported — it's compiled here with `new Function` and driven directly.
// `parent` is injected as a parameter so postMessage lands in a spy instead of a
// real frame. Runs in the default (DOM) environment because the inspector has to
// recognise real Element/Node values.
import { describe, it, expect, vi } from 'vitest'
import { REPL_RUNTIME_SRC } from '~/widgets/replRuntime'

interface ReplApi {
  inspect: (v: unknown) => string
  nxKind: (v: unknown) => string
  runEval: (reqId: number, source: string) => Promise<void>
  armRepl: (ctx: unknown) => void
}

function makeRepl(): { api: ReplApi; posted: Array<Record<string, unknown>> } {
  const posted: Array<Record<string, unknown>> = []
  const parent = { postMessage: (m: Record<string, unknown>) => { posted.push(m) } }
  const factory = new Function(
    'parent',
    `${REPL_RUNTIME_SRC}\n; return { inspect: inspect, nxKind: nxKind, runEval: runEval, armRepl: armRepl }`
  ) as (p: unknown) => ReplApi
  return { api: factory(parent), posted }
}

/** Run one line against an armed REPL and return the reply message. */
async function evalOnce(source: string, ctx: unknown = {}) {
  const { api, posted } = makeRepl()
  api.armRepl(ctx)
  await api.runEval(1, source)
  return posted[0] as { ok: boolean; kind: string; value: string }
}

describe('replRuntime — source constraints', () => {
  it('carries no backtick and no template interpolation', () => {
    // It is interpolated into SANDBOX_SRCDOC, itself a template literal.
    expect(REPL_RUNTIME_SRC).not.toContain('`')
    expect(REPL_RUNTIME_SRC).not.toContain('${')
  })

  it('carries no literal closing script tag', () => {
    expect(REPL_RUNTIME_SRC.toLowerCase()).not.toContain('</script')
  })

  it('compiles', () => {
    expect(() => makeRepl()).not.toThrow()
  })
})

describe('nxKind', () => {
  it('names the primitive kinds', () => {
    const { api } = makeRepl()
    expect(api.nxKind(undefined)).toBe('undefined')
    expect(api.nxKind(null)).toBe('null')
    expect(api.nxKind(true)).toBe('boolean')
    expect(api.nxKind(1)).toBe('number')
    expect(api.nxKind(1n)).toBe('bigint')
    expect(api.nxKind('a')).toBe('string')
    expect(api.nxKind(Symbol('s'))).toBe('symbol')
    expect(api.nxKind(() => {})).toBe('function')
    expect(api.nxKind(new Error('x'))).toBe('error')
    expect(api.nxKind({})).toBe('object')
  })
})

describe('inspect — primitives', () => {
  const { api } = makeRepl()

  it('renders undefined and null', () => {
    expect(api.inspect(undefined)).toBe('undefined')
    expect(api.inspect(null)).toBe('null')
  })

  it('distinguishes -0 from 0', () => {
    expect(api.inspect(-0)).toBe('-0')
    expect(api.inspect(0)).toBe('0')
  })

  it('suffixes bigint and renders symbols', () => {
    expect(api.inspect(10n)).toBe('10n')
    expect(api.inspect(Symbol('x'))).toBe('Symbol(x)')
  })

  it('quotes strings and truncates long ones inside the quotes', () => {
    expect(api.inspect('hi')).toBe('"hi"')
    const out = api.inspect('x'.repeat(1000))
    expect(out.startsWith('"xxx')).toBe(true)
    expect(out.endsWith('…"')).toBe(true)
    expect(out.length).toBeLessThan(500)
  })

  it('renders functions and classes distinctly', () => {
    function named() {}
    class Foo {}
    expect(api.inspect(named)).toBe('ƒ named()')
    expect(api.inspect(Foo)).toBe('class Foo')
    expect(api.inspect(() => {})).toContain('ƒ')
  })
})

describe('inspect — errors', () => {
  it('renders the stack', () => {
    const { api } = makeRepl()
    const out = api.inspect(new Error('boom'))
    expect(out).toContain('boom')
  })

  it('trims a long stack to 12 lines plus an ellipsis', () => {
    const { api } = makeRepl()
    const err = new Error('deep')
    err.stack = ['Error: deep', ...Array.from({ length: 40 }, (_, i) => `    at f${i}`)].join('\n')
    const lines = api.inspect(err).split('\n')
    expect(lines).toHaveLength(13)
    expect(lines.at(-1)).toBe('    …')
  })

  it('falls back to name and message when there is no stack', () => {
    const { api } = makeRepl()
    const err = new Error('nope')
    err.stack = ''
    expect(api.inspect(err)).toBe('Error: nope')
  })
})

describe('inspect — built-in objects', () => {
  const { api } = makeRepl()

  it('renders dates as ISO and invalid dates by name', () => {
    expect(api.inspect(new Date('2026-08-08T00:00:00.000Z'))).toBe('2026-08-08T00:00:00.000Z')
    expect(api.inspect(new Date('nonsense'))).toBe('Invalid Date')
  })

  it('renders regexes and array buffers', () => {
    expect(api.inspect(/ab+c/gi)).toBe('/ab+c/gi')
    expect(api.inspect(new ArrayBuffer(8))).toBe('ArrayBuffer(8)')
  })

  it('renders maps and sets with their size', () => {
    expect(api.inspect(new Map([['a', 1], ['b', 2]]))).toBe("Map(2) { \"a\" => 1, \"b\" => 2 }")
    expect(api.inspect(new Set([1, 2]))).toBe('Set(2) { 1, 2 }')
  })

  it('caps a typed array and reports the remainder', () => {
    const out = api.inspect(new Float64Array(5000))
    expect(out.startsWith('Float64Array(5000) [')).toBe(true)
    expect(out).toContain('4900 more')
  })

  it('renders a nested promise without awaiting it', () => {
    expect(api.inspect({ p: Promise.resolve(1) })).toBe('{ p: Promise }')
  })

  it('renders elements as a tag with id and class', () => {
    const el = document.createElement('div')
    el.id = 'root'
    el.className = 'a b'
    expect(api.inspect(el)).toBe('<div id="root" class="a b">')
  })

  it('short-circuits window', () => {
    expect(api.inspect(window)).toBe('Window')
  })
})

describe('inspect — containers', () => {
  const { api } = makeRepl()

  it('renders plain objects and names class instances', () => {
    expect(api.inspect({ a: 1, b: 'x' })).toBe('{ a: 1, b: "x" }')
    class Point { constructor(public x = 1) {} }
    expect(api.inspect(new Point())).toBe('Point { x: 1 }')
  })

  it('caps a long array and reports the remainder', () => {
    const out = api.inspect(Array.from({ length: 5000 }, (_, i) => i))
    expect(out).toContain('(5000)')
    expect(out).toContain('4900 more')
  })

  it('caps a wide object at 50 keys', () => {
    const wide: Record<string, number> = {}
    for (let i = 0; i < 200; i++) wide[`k${i}`] = i
    const out = api.inspect(wide)
    expect(out).toContain('150 more')
  })

  it('collapses past the depth cap', () => {
    expect(api.inspect({ a: { b: { c: { d: 1 } } } })).toBe('{ a: { b: { c: {…} } } }')
  })

  it('reports a cycle once', () => {
    const a: Record<string, unknown> = { name: 'a' }
    a.self = a
    expect(api.inspect(a)).toBe('{ name: "a", self: [Circular] }')
  })

  it('prints a shared non-cyclic node twice rather than calling it circular', () => {
    // Path-based cycle tracking, not a global seen-set: the same object reached
    // by two different paths is not a cycle.
    const shared = { v: 1 }
    expect(api.inspect({ x: shared, y: shared })).toBe('{ x: { v: 1 }, y: { v: 1 } }')
  })

  it('wraps a long top-level object across lines', () => {
    const wide = { aaaaaaaaaa: 'x'.repeat(40), bbbbbbbbbb: 'y'.repeat(40), cccccccccc: 'z'.repeat(40) }
    expect(api.inspect(wide)).toContain('\n  ')
  })
})

describe('inspect — hostile values', () => {
  const { api } = makeRepl()

  it('never invokes a getter', () => {
    const spy = vi.fn(() => 'computed')
    const obj = {}
    Object.defineProperty(obj, 'danger', { get: spy, enumerable: true })
    expect(api.inspect(obj)).toBe('{ danger: (…) }')
    expect(spy).not.toHaveBeenCalled()
  })

  it('survives a proxy whose traps throw', () => {
    const hostile = new Proxy({}, {
      ownKeys() { throw new Error('nope') },
      get() { throw new Error('nope') },
      getOwnPropertyDescriptor() { throw new Error('nope') }
    })
    expect(() => api.inspect(hostile)).not.toThrow()
  })

  it('survives a throwing constructor lookup', () => {
    const hostile = { get constructor() { throw new Error('nope') }, a: 1 }
    expect(() => api.inspect(hostile)).not.toThrow()
  })

  it('truncates against the total character budget', () => {
    const huge = Array.from({ length: 90 }, () => 'q'.repeat(390))
    const out = api.inspect(huge)
    expect(out.endsWith('… (truncated)')).toBe(true)
  })
})

describe('runEval', () => {
  it('evaluates an expression and reports its kind', async () => {
    const reply = await evalOnce('1 + 1')
    expect(reply).toMatchObject({ ok: true, kind: 'number', value: '2' })
  })

  it('treats a bare brace form as an object literal, not a block', async () => {
    expect((await evalOnce('{a: 1}')).value).toBe('{ a: 1 }')
  })

  it('survives a trailing line comment', async () => {
    expect((await evalOnce('1 // a comment')).value).toBe('1')
  })

  it('supports top-level await', async () => {
    expect((await evalOnce('await Promise.resolve(3)')).value).toBe('3')
  })

  it('unwraps an expression that returns a promise', async () => {
    expect((await evalOnce('Promise.resolve(7)')).value).toBe('7')
  })

  it('exposes ctx', async () => {
    expect((await evalOnce('ctx.state', { state: { symbol: 'BTC' } })).value).toBe('{ symbol: "BTC" }')
  })

  it('falls back to the statement form for a declaration', async () => {
    const reply = await evalOnce('let q = 1')
    expect(reply).toMatchObject({ ok: true, value: 'undefined' })
  })

  it('persists a bare assignment across commands', async () => {
    // Indirect eval is sloppy mode, so `x = 5` creates a global — the devtools
    // behaviour people expect from a REPL.
    const { api, posted } = makeRepl()
    api.armRepl({})
    await api.runEval(1, 'globalThisTestVar = 41')
    await api.runEval(2, 'globalThisTestVar + 1')
    expect((posted[1] as { value: string }).value).toBe('42')
  })

  it('reports the statement-form parse error for genuinely broken input', async () => {
    const reply = await evalOnce('const = = =')
    expect(reply.ok).toBe(false)
    expect(reply.value).toContain('SyntaxError')
  })

  it('marks a thrown Error as not ok and keeps its stack', async () => {
    const reply = await evalOnce('throw new Error("boom")')
    expect(reply.ok).toBe(false)
    expect(reply.value).toContain('boom')
  })

  it('labels a thrown non-Error as uncaught', async () => {
    const reply = await evalOnce('throw "boom"')
    expect(reply).toMatchObject({ ok: false, value: 'Uncaught "boom"' })
  })

  it('waits for arming rather than failing', async () => {
    const { api, posted } = makeRepl()
    const pending = api.runEval(1, '1 + 1')
    expect(posted).toHaveLength(0)
    api.armRepl({})
    await pending
    expect((posted[0] as { value: string }).value).toBe('2')
  })

  it('refuses to run in a non-repl frame', async () => {
    const { api, posted } = makeRepl()
    api.armRepl(null)
    await api.runEval(1, '1 + 1')
    expect(posted[0]).toMatchObject({ ok: false, value: 'Terminal is not available in this frame' })
  })

  it('can be re-armed, because boot() runs again on every init', async () => {
    // A one-shot promise here would latch the first boot's answer forever, so a
    // document that came up as a widget could never become a terminal.
    const { api, posted } = makeRepl()
    api.armRepl(null)
    await api.runEval(1, '1 + 1')
    expect(posted[0]).toMatchObject({ ok: false })

    api.armRepl({ state: { a: 1 } })
    await api.runEval(2, 'ctx.state')
    expect(posted[1]).toMatchObject({ ok: true, value: '{ a: 1 }' })

    // ...and back again.
    api.armRepl(null)
    await api.runEval(3, '1 + 1')
    expect(posted[2]).toMatchObject({ ok: false })
  })

  it('echoes the request id so the host can correlate', async () => {
    const { api, posted } = makeRepl()
    api.armRepl({})
    await api.runEval(77, '1')
    expect(posted[0]).toMatchObject({ __nexow: true, type: 'eval:result', reqId: 77 })
  })
})
