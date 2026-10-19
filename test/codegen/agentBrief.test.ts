// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { SUBAGENT_TASK_MAX_CHARS, SUBAGENT_TOOLS, buildAgentBrief, stripFencedCode } from '~/codegen/agentBrief'

describe('buildAgentBrief', () => {
  it('research: interpolates the task, rounds, report cap and the web_search tool only when carried', () => {
    const b = buildAgentBrief({ role: 'research', task: '  find a keyless tides API  ', webSearch: true })
    expect(b).toContain('TASK: find a keyless tides API')
    expect(b).toContain('at most 4 tool rounds')
    expect(b).toContain('under 3000 characters')
    expect(b).toContain('list_files, web_search')
    for (const h of ['ENDPOINT:', 'VERIFIED SHAPE:', 'GOTCHAS:', 'UNRESOLVED:']) expect(b).toContain(h)
    for (const t of SUBAGENT_TOOLS.research) expect(b).toContain(t)
    expect(buildAgentBrief({ role: 'research', task: 'x' })).not.toContain('web_search')
  })
  it('review: forbids code and the web, lists its tools, names the format', () => {
    const b = buildAgentBrief({ role: 'review', task: 'check lib/api.js', maxRounds: 2, reportMax: 500 })
    expect(b).toContain('Do not search the web')
    expect(b).toContain('Never paste rewritten code')
    expect(b).toContain('NO ISSUES')
    expect(b).toContain('at most 2 tool rounds')
    expect(b).toContain('under 500 characters')
    for (const t of SUBAGENT_TOOLS.review) expect(b).toContain(t)
  })
  it('trims an oversized task', () => {
    const b = buildAgentBrief({ role: 'research', task: 'x'.repeat(5000) })
    expect(b).toContain(`TASK: ${'x'.repeat(SUBAGENT_TASK_MAX_CHARS)}\n`)
    expect(b).not.toContain('x'.repeat(SUBAGENT_TASK_MAX_CHARS + 1))
  })
  it('stripFencedCode replaces fences and keeps the findings', () => {
    const out = stripFencedCode('1. [high] a.js:3 — bug — fix\n```js\nconst x = 1\n```\n2. [low] b.js:9 — nit — fix')
    expect(out).not.toContain('const x')
    expect(out).toContain('[code omitted — describe the fix]')
    expect(out).toContain('2. [low] b.js:9')
  })
})
