// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  parseAssistantOptions,
  connectedSummary,
  buildChatTurn,
  buildChatTurnParts,
  buildVerifierLint,
  lintWidgetCode,
  hasNamedExport,
  WIDGET_CHAT_DIRECTIVE,
  WIDGET_CHAT_SYSTEM,
  WIDGET_CONTRACT_PROMPT,
  WIDGET_STARTER_TEMPLATE,
  type GenProvider
} from '~/codegen/widgetPrompt'

const provider = (p: Partial<GenProvider> & { id: string; connected: boolean }): GenProvider => ({
  name: p.id,
  ...p
})

describe('parseAssistantOptions', () => {
  it('splits a trailing Options line into buttons and strips it from the message', () => {
    const { content, options } = parseAssistantOptions('Which source should I use?\nOptions: OANDA · Binance · Both')
    expect(content).toBe('Which source should I use?')
    expect(options).toEqual(['OANDA', 'Binance', 'Both'])
  })

  it('accepts comma, pipe and slash separators', () => {
    expect(parseAssistantOptions('x\nOptions: A, B').options).toEqual(['A', 'B'])
    expect(parseAssistantOptions('x\nOptions: A | B | C').options).toEqual(['A', 'B', 'C'])
    expect(parseAssistantOptions('x\nOptions: A / B').options).toEqual(['A', 'B'])
  })

  it('ignores a single option or an Options mention that is not the final line', () => {
    expect(parseAssistantOptions('Options: only').options).toEqual([])
    expect(parseAssistantOptions('Options: A · B\nthen more prose').options).toEqual([])
  })

  it('caps at four options', () => {
    expect(parseAssistantOptions('x\nOptions: a · b · c · d · e').options).toHaveLength(4)
  })

  it('leaves a plain reply untouched', () => {
    const r = parseAssistantOptions('Built a candlestick chart for you.')
    expect(r.content).toBe('Built a candlestick chart for you.')
    expect(r.options).toEqual([])
  })

  it('tolerates trailing whitespace/blank lines after the Options line', () => {
    const r = parseAssistantOptions('Pick one\nOptions: A · B\n\n')
    expect(r.content).toBe('Pick one')
    expect(r.options).toEqual(['A', 'B'])
  })
})

describe('connectedSummary', () => {
  it('lists only the connected venues, id (Name) form', () => {
    const s = connectedSummary([
      provider({ id: 'oanda', name: 'OANDA', connected: true }),
      provider({ id: 'binance', name: 'Binance', connected: false })
    ])
    expect(s).toContain('oanda (OANDA)')
    expect(s).not.toContain('binance')
  })

  it('nudges to connect when nothing is connected', () => {
    expect(connectedSummary([])).toMatch(/no data connections/i)
    expect(connectedSummary([provider({ id: 'x', connected: false })])).toMatch(/no data connections/i)
  })

  // A keyless venue reads as connected because its PUBLIC half needs no key. Saying
  // only that promised trading on a venue the user holds no credential for.
  it('separates venues with a stored key from keyless ones the user has no key for', () => {
    const s = connectedSummary([
      provider({ id: 'oanda', name: 'OANDA', connected: true, credentialed: true }),
      provider({ id: 'binance', name: 'Binance', connected: true, credentialed: false, requiresKey: false })
    ])
    const keyed = s.indexOf('oanda (OANDA)')
    const keyless = s.indexOf('binance (Binance)')
    expect(keyed).toBeGreaterThanOrEqual(0)
    expect(keyless).toBeGreaterThanOrEqual(0)
    expect(keyed, 'the two venues must not land in the same bucket').not.toBe(keyless)
    expect(s).toMatch(/key stored/i)
    expect(s).toMatch(/account and order calls WILL fail/i)
  })

  it('falls back to one undifferentiated list when no card carries key info', () => {
    const s = connectedSummary([
      provider({ id: 'oanda', name: 'OANDA', connected: true }),
      provider({ id: 'binance', name: 'Binance', connected: true })
    ])
    expect(s).toContain('Connected data connections')
    expect(s).toContain('oanda (OANDA)')
    expect(s).toContain('binance (Binance)')
    expect(s, 'nothing is known about keys, so claim nothing').not.toMatch(/WILL fail/i)
  })
})

describe('provider capability cards', () => {
  const card = (p: Partial<GenProvider> & { id: string; connected: boolean }) =>
    buildChatTurn({ text: 'x', providers: [provider(p)] })

  it('marks a keyless venue with no stored key, and tags its private capabilities', () => {
    const turn = card({
      id: 'binance',
      name: 'Binance',
      connected: true,
      credentialed: false,
      requiresKey: false,
      capabilities: { data: true, account: true, trading: true }
    })
    expect(turn).toContain('KEYLESS (public data works — no key stored)')
    expect(turn).toContain('can: data, account (needs key), trading (needs key)')
  })

  it('leaves the same venue fully CONNECTED once a key is stored', () => {
    const turn = card({
      id: 'binance',
      name: 'Binance',
      connected: true,
      credentialed: true,
      requiresKey: false,
      capabilities: { data: true, account: true, trading: true }
    })
    expect(turn).toContain('### binance (Binance) — CONNECTED')
    expect(turn).toContain('can: data, account, trading')
    expect(turn).not.toContain('needs key')
  })

  it('never tags a disconnected venue — "not connected" already says it', () => {
    const turn = card({
      id: 'oanda',
      name: 'OANDA',
      connected: false,
      credentialed: false,
      capabilities: { data: true, trading: true }
    })
    expect(turn).toContain('### oanda (OANDA) — not connected')
    expect(turn).not.toContain('needs key')
  })
})

describe('buildChatTurn', () => {
  it('prepends the connected summary and carries the user message', () => {
    const turn = buildChatTurn({
      text: 'a BTC candlestick chart',
      providers: [provider({ id: 'binance', name: 'Binance', connected: true })]
    })
    expect(turn).toContain('Connected data connections')
    expect(turn).toContain('New request:\na BTC candlestick chart')
  })
})

// The seam these parts describe is a CACHE boundary, not a formatting preference:
// `stable` carries the breakpoint, so anything that changes turn to turn must land in
// `volatile`. A volatile byte that drifts into `stable` silently re-bills ~112KB of
// context at full price on every turn (and at 1.25x, since it writes an entry nothing
// will ever read back).
describe('buildChatTurnParts', () => {
  const opts = {
    text: 'add a close button',
    previousCode: 'export async function render(ctx) {}',
    providers: [provider({ id: 'binance', name: 'Binance', connected: true, brief: 'BINANCE NOTES' })],
    docIndex: [{ id: 'binance', name: 'Binance', paths: ['binance/BINANCE.md'] }],
    knownIssues: ['render() threw: x is not defined']
  }

  it('puts the connection context in stable and everything per-turn in volatile', () => {
    const { stable, volatile } = buildChatTurnParts(opts)

    expect(stable).toContain('Connected data connections')
    expect(stable).toContain('BINANCE NOTES')
    expect(stable).toContain('binance/BINANCE.md')

    expect(volatile).toContain('New request:\nadd a close button')
    expect(volatile).toContain('export async function render(ctx) {}')
    expect(volatile).toContain('x is not defined')

    // …and nothing per-turn leaked across the seam.
    expect(stable).not.toContain('add a close button')
    expect(stable).not.toContain('export async function render')
    expect(stable).not.toContain('x is not defined')
  })

  it('keeps stable byte-identical when only the request and code change', () => {
    const first = buildChatTurnParts(opts)
    const second = buildChatTurnParts({
      ...opts,
      text: 'now make it blue',
      previousCode: 'export async function render(ctx) { /* v2 */ }',
      knownIssues: ['a different runtime error']
    })
    expect(second.stable).toBe(first.stable)
    expect(second.volatile).not.toBe(first.volatile)
  })

  it('still reads diagnosis-then-request, so the agent sees what is broken first', () => {
    const { volatile } = buildChatTurnParts(opts)
    expect(volatile.indexOf('x is not defined')).toBeLessThan(volatile.indexOf('New request:'))
  })

  it('joins to exactly what buildChatTurn returns', () => {
    const { stable, volatile } = buildChatTurnParts(opts)
    expect(buildChatTurn(opts)).toBe(`${stable}\n\n---\n\n${volatile}`)
  })

  // The caller does not hold `providers`/`docIndex` fixed — it derives them from a
  // relevance match. Holding them fixed in a test pins the one input that actually moves
  // in production, which is how a "stable" block could churn every turn with the guard
  // test still green. So: assert what a MOVING venue set does, and assert the ordering
  // contract the caller has to satisfy for the prefix to survive.
  it('changes stable when the venue set changes — the caller must not let it churn', () => {
    const wider = buildChatTurnParts({
      ...opts,
      providers: [
        provider({ id: 'binance', name: 'Binance', connected: true, brief: 'BINANCE NOTES' }),
        provider({ id: 'kraken', name: 'Kraken', connected: true, brief: 'KRAKEN NOTES' })
      ],
      docIndex: [
        { id: 'binance', name: 'Binance', paths: ['binance/BINANCE.md'] },
        { id: 'kraken', name: 'Kraken', paths: ['kraken/KRAKEN.md'] }
      ]
    })
    expect(wider.stable).not.toBe(buildChatTurnParts(opts).stable)
    expect(wider.stable).toContain('KRAKEN NOTES')
  })

  it('is byte-identical for the same venue set in the same order', () => {
    expect(buildChatTurnParts(opts).stable).toBe(buildChatTurnParts({ ...opts, text: 'different ask' }).stable)
  })

  it('is NOT byte-identical when the same venues arrive in a different order', () => {
    // Why widenContextVenues sorts: same set, different order, different bytes.
    const two = [
      provider({ id: 'binance', name: 'Binance', connected: true, brief: 'B' }),
      provider({ id: 'kraken', name: 'Kraken', connected: true, brief: 'K' })
    ]
    const a = buildChatTurnParts({ ...opts, providers: two, docIndex: [] })
    const b = buildChatTurnParts({ ...opts, providers: [two[1]!, two[0]!], docIndex: [] })
    expect(a.stable).not.toBe(b.stable)
  })
})

describe('WIDGET_STARTER_TEMPLATE', () => {
  it('is a valid, lint-clean render() module (renders as-is if saved)', () => {
    expect(hasNamedExport(WIDGET_STARTER_TEMPLATE, 'render')).toBe(true)
    // No render export gap, no syntax error, no unknown-provider reference.
    expect(lintWidgetCode(WIDGET_STARTER_TEMPLATE, [])).toEqual([])
  })
})

describe('WIDGET_CHAT_SYSTEM', () => {
  it('extends the widget contract with the conversation-mode override', () => {
    expect(WIDGET_CHAT_SYSTEM.startsWith(WIDGET_CONTRACT_PROMPT)).toBe(true)
    expect(WIDGET_CHAT_SYSTEM).toContain('CONVERSATION MODE')
    // The directive now names the FILE tools: the widget is a folder, and telling the
    // model to "call write_widget with the COMPLETE module" is what made every edit cost
    // the whole program.
    expect(WIDGET_CHAT_SYSTEM).toContain('edit_file')
    expect(WIDGET_CHAT_SYSTEM).toContain('write_file')
    expect(WIDGET_CHAT_SYSTEM).toContain('index.js')
  })

  it('makes documentation part of the build contract, not an optional extra', () => {
    // The README is written with the same file tools as the code, so the rule has to be
    // in the directive that describes those tools — not in a separate reminder that a
    // long conversation would push out of the window.
    expect(WIDGET_CHAT_SYSTEM).toContain('README.md')
    expect(WIDGET_CHAT_SYSTEM).toContain('docs/')
    expect(WIDGET_CHAT_SYSTEM).toContain('## Data')
    expect(WIDGET_CHAT_SYSTEM).toContain('## Files')
  })

  it('is byte-stable — the cached system prefix is reused across every chat turn', () => {
    // The documentation rules interpolate README_PATH/DOCS_DIR, which are module
    // constants; if one ever became dynamic the cache would miss on every turn.
    expect(WIDGET_CHAT_SYSTEM).toBe(WIDGET_CHAT_SYSTEM)
    expect(`${WIDGET_CONTRACT_PROMPT}\n\n${WIDGET_CHAT_DIRECTIVE}`).toBe(WIDGET_CHAT_SYSTEM)
  })
})

describe('buildVerifierLint', () => {
  const entry = 'export async function render(ctx) { ctx.mount.textContent = "hi" }'
  const readme = [
    '# Greeter',
    '',
    'Writes a fixed greeting into the widget body. No data source, nothing to configure.',
    '',
    '## Files',
    '',
    '- `index.js` — entry module; exports `render(ctx)`.'
  ].join('\n')

  it('is clean for a documented, working widget', () => {
    const files = [{ path: 'index.js', code: entry }, { path: 'README.md', code: readme }]
    expect(buildVerifierLint()(entry, files)).toEqual([])
  })

  it('reports the CODE problem and the DOC problem in one verdict', () => {
    // One verifier, one repair round: a build that is both broken and undocumented must
    // not need two turns to hear about it.
    const broken = 'const notRender = 1'
    const issues = buildVerifierLint()(broken, [{ path: 'index.js', code: broken }])
    expect(issues.some((i) => i.includes('`render` export'))).toBe(true)
    expect(issues.some((i) => i.includes('README.md'))).toBe(true)
  })

  it('asks for no docs when there is no tree — a one-shot build has no file tools', () => {
    expect(buildVerifierLint()(entry)).toEqual([])
  })

  it('stays provider-aware, so BYOK keeps its unknown-provider check', () => {
    const code = `export async function render(ctx) { await ctx.data.history({ provider: 'coinbase' }) }`
    const files = [{ path: 'index.js', code }, { path: 'README.md', code: readme }]
    const issues = buildVerifierLint([provider({ id: 'binance', connected: true })])(code, files)
    expect(issues.some((i) => i.includes('coinbase'))).toBe(true)
  })
})

// The CLI-transcript builder: a todo list, delegation to research/review agents, one
// line of narration before a tool round, plan mode as a per-turn addendum, and
// @-mentioned files inlined ahead of the repo map — all without touching the cached half.
describe('WIDGET_CHAT_DIRECTIVE — planning, delegation, narration', () => {
  it('names the planning and delegation tools and the report headings the parent parses', () => {
    expect(WIDGET_CHAT_DIRECTIVE).toContain('PLAN with set_todos')
    expect(WIDGET_CHAT_DIRECTIVE).toContain('DELEGATE with run_agent')
    for (const h of ['ENDPOINT', 'VERIFIED SHAPE', 'GOTCHAS', 'UNRESOLVED']) expect(WIDGET_CHAT_DIRECTIVE).toContain(h)
    expect(WIDGET_CHAT_DIRECTIVE).toContain('treat UNRESOLVED as unverified')
    // Large builds are ORCHESTRATED: parallel build agents that own disjoint files, wired
    // together by the builder — and a big request is STAGED over turns, never shrunk.
    expect(WIDGET_CHAT_DIRECTIVE).toContain('ORCHESTRATE A LARGE BUILD')
    expect(WIDGET_CHAT_DIRECTIVE).toContain('Never give two agents the same file')
    expect(WIDGET_CHAT_DIRECTIVE).toContain('BIG REQUESTS GO IN STAGES')
    expect(WIDGET_CHAT_DIRECTIVE).toContain('STAGING, NEVER SHRINKING')
    expect(WIDGET_CHAT_DIRECTIVE).toContain("IN THE USER'S LANGUAGE")
    expect(WIDGET_CHAT_DIRECTIVE).not.toContain('agents cannot write')
  })
  it('allows ONE short sentence before a tool round and overrides the contract\'s silence rule (which one-shot keeps)', () => {
    expect(WIDGET_CHAT_DIRECTIVE).toContain('ONE short sentence')
    expect(WIDGET_CHAT_DIRECTIVE).not.toContain('Do NOT narrate your plan')
    expect(WIDGET_CHAT_DIRECTIVE.startsWith('CONVERSATION MODE (overrides the OUTPUT FORMAT section and the tool-turn silence rule above)')).toBe(true)
    expect(WIDGET_CONTRACT_PROMPT).toContain('output NOTHING else')
    expect(WIDGET_CONTRACT_PROMPT).not.toContain('one module, no external state')
  })
})

describe('buildChatTurnParts — plan mode and @-mentions', () => {
  const files = [
    { path: 'index.js', code: 'export async function render(ctx) {}\n' },
    { path: 'lib/data.js', code: 'export const d = 1\n' }
  ]
  const opts = { text: 'add tides', previousFiles: files, providers: [provider({ id: 'binance', connected: true })] }

  it('puts the PLAN MODE addendum after the request, in volatile only', () => {
    const plain = buildChatTurnParts(opts)
    const plan = buildChatTurnParts({ ...opts, plan: true })
    expect(plan.stable).toBe(plain.stable)
    expect(plain.volatile).not.toContain('PLAN MODE')
    expect(plan.volatile).toContain('PLAN MODE for this turn')
    expect(plan.volatile.indexOf('New request:')).toBeLessThan(plan.volatile.indexOf('PLAN MODE for this turn'))
    expect(plan.volatile.trimEnd().endsWith('Options: Build it · Adjust')).toBe(true)
    expect(parseAssistantOptions('Approach: …\nOptions: Build it · Adjust').options).toEqual(['Build it', 'Adjust'])
  })

  it('names mentioned files in one line when the tree is already inlined', () => {
    const { stable, volatile } = buildChatTurnParts({ ...opts, mentionedFiles: ['lib/data.js', 'nope.js'] })
    expect(volatile).toContain('Files the user pointed at: lib/data.js (inlined below).')
    expect(stable).toBe(buildChatTurnParts(opts).stable)
  })

  it('inlines mentioned files in full AHEAD of the repo map when the tree is large, capped', () => {
    const big = Array.from({ length: 2000 }, (_, i) => `export const v${i} = ${i}`).join('\n')
    const tree = [files[0]!, { path: 'lib/big.js', code: big }, { path: 'lib/small.js', code: 'export const s = 1' }]
    const { volatile } = buildChatTurnParts({ ...opts, previousFiles: tree, mentionedFiles: ['lib/small.js', 'lib/big.js'] })
    expect(volatile).toContain('Files the user pointed at (full contents')
    expect(volatile).toContain('── lib/small.js (1 lines) ──\nexport const s = 1')
    expect(volatile).toContain('── lib/big.js (2000 lines) ──')
    expect(volatile).toContain('read_file lib/big.js offset')
    expect(volatile.indexOf('Files the user pointed at')).toBeLessThan(volatile.indexOf('This widget is a repo of'))
  })
})

describe('WIDGET_SUMMARY_SYSTEM', () => {
  it('keeps what tools and agents established, not the activity itself', async () => {
    const { WIDGET_SUMMARY_SYSTEM } = await import('~/codegen/widgetPrompt')
    expect(WIDGET_SUMMARY_SYSTEM).toContain('What tools and agents established')
    expect(WIDGET_SUMMARY_SYSTEM).toContain('the tool and agent activity itself')
  })
})
