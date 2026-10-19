// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { LINE_DIFF_MAX_LINES, lineDiff } from '~/codegen/lineDiff'

describe('lineDiff', () => {
  it('identical text is all "same"', () => {
    const d = lineDiff('a\nb\n', 'a\nb')
    expect(d.lines.map((l) => l.kind)).toEqual(['same', 'same'])
    expect(d).toMatchObject({ added: 0, removed: 0 })
  })
  it('pure additions and pure deletions', () => {
    expect(lineDiff('', 'x\ny')).toMatchObject({ added: 2, removed: 0 })
    expect(lineDiff('x\ny', '')).toMatchObject({ added: 0, removed: 2 })
  })
  it('a changed middle line is one del + one add with context kept', () => {
    const d = lineDiff('import a\nconst x = 1\nexport x', 'import a\nconst x = 2\nexport x')
    expect(d.lines).toEqual([
      { kind: 'same', text: 'import a' },
      { kind: 'del', text: 'const x = 1' },
      { kind: 'add', text: 'const x = 2' },
      { kind: 'same', text: 'export x' }
    ])
    expect(d).toMatchObject({ added: 1, removed: 1 })
  })
  it('falls back to a whole replace past the line cap', () => {
    const big = Array.from({ length: LINE_DIFF_MAX_LINES + 1 }, (_, i) => `l${i}`).join('\n')
    const d = lineDiff(big, 'one')
    expect(d.truncated).toBe(true)
    expect(d.removed).toBe(LINE_DIFF_MAX_LINES + 1)
    expect(d.added).toBe(1)
  })
})
