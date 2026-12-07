// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { MODULE_MAX_LINES, isSizedModule, moduleSummary, oversizedModules, oversizedWriteNote, splitModulesPrompt } from '~/codegen/granularity'

const lines = (n: number) => Array.from({ length: n }, (_, i) => `const x${i} = ${i}`).join('\n')

describe('granularity — small files, always', () => {
  it('sizes code modules only', () => {
    expect(isSizedModule('lib/world.js')).toBe(true)
    expect(isSizedModule('backend/index.js')).toBe(true)
    for (const p of ['data/cities.json', 'ui/theme.css', 'README.md', 'docs/api.md']) expect(isSizedModule(p), p).toBe(false)
  })

  it('finds the modules past the limit — of the given paths only, when given', () => {
    const files = [
      { path: 'index.js', code: lines(40) },
      { path: 'lib/world.js', code: lines(MODULE_MAX_LINES + 1) },
      { path: 'lib/legacy.js', code: lines(900) },
      { path: 'data/big.json', code: lines(900) },
      { path: 'lib/edge.js', code: lines(MODULE_MAX_LINES) }
    ]
    expect(oversizedModules(files).map((m) => m.path)).toEqual(['lib/world.js', 'lib/legacy.js'])
    expect(oversizedModules(files, new Set(['lib/world.js', 'index.js']))).toEqual([{ path: 'lib/world.js', lines: MODULE_MAX_LINES + 1 }])
  })

  it('tells the model what to do, in the write result and in the split pass', () => {
    // Against the tree the turn started from: a fix in a large old module is not a refactor.
    const old = [{ path: 'a.js', code: 'x\n'.repeat(600) }]
    expect(oversizedModules([{ path: 'a.js', code: 'x\n'.repeat(603) }], new Set(['a.js']), old)).toEqual([])
    expect(oversizedModules([{ path: 'a.js', code: 'x\n'.repeat(700) }], new Set(['a.js']), old)).toHaveLength(1)
    expect(oversizedModules([{ path: 'a.js', code: 'x\n'.repeat(300) }], new Set(['a.js']), [])).toHaveLength(1)
    expect(oversizedWriteNote('lib/world.js', 412)).toContain('lib/world.js is now 412 lines')
    const prompt = splitModulesPrompt([{ path: 'lib/world.js', lines: 412 }])
    expect(prompt).toContain('- lib/world.js (412 lines)')
    expect(prompt).toContain('MOVE the code as-is')
    expect(prompt).toContain('README')
  })

  it('reads a module’s one-line description from its leading comment', () => {
    expect(moduleSummary('// Neon street chunks: road, towers, signs.\nexport const a = 1')).toBe('Neon street chunks: road, towers, signs.')
    expect(moduleSummary('/** The HUD: prices and score. */\nexport const a = 1')).toBe('The HUD: prices and score.')
    expect(moduleSummary('/**\n * Pedestrian NPCs.\n */\nexport const a = 1')).toBe('Pedestrian NPCs.')
    expect(moduleSummary('export const a = 1')).toBe('')
    expect(moduleSummary(`// ${'x'.repeat(300)}`).length).toBe(100)
  })
})
