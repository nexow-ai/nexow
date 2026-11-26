// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { SANDBOX_SRCDOC } from '~/widgets/sandbox'
import { RENDER_SCENARIOS, renderIssues } from '~/widgets/renderValidation'

describe('render evidence', () => {
  it('ships syntactically valid sandbox scripts including the opt-in render audit', () => {
    const scripts = [...SANDBOX_SRCDOC.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
    expect(scripts.length).toBeGreaterThan(0)
    for (const script of scripts) expect(() => new Function(script[1]!)).not.toThrow()
  })
  it('includes narrow, dark enlarged and expanded checks with a finite budget', () => {
    expect(RENDER_SCENARIOS.length).toBe(3)
    expect(RENDER_SCENARIOS.some(s => s.width === 280)).toBe(true)
    expect(RENDER_SCENARIOS.some(s => s.dark && s.zoom === 2)).toBe(true)
    expect(RENDER_SCENARIOS.some(s => s.width >= 600)).toBe(true)
  })
  it('reports blank, overflow and small controls with scenario evidence', () => {
    const issues = renderIssues({ rendered: false, horizontalOverflow: true, smallTargets: 2 }, 'dark')
    expect(issues).toHaveLength(3)
    expect(issues.every(i => i.detail.startsWith('dark:'))).toBe(true)
    expect(renderIssues({ rendered: true, horizontalOverflow: false, smallTargets: 0 }, 'light')).toEqual([])
  })
  it('reports off-theme colours measured in the frame', () => {
    const issues = renderIssues({ rendered: true, lowContrast: 4, offThemeBg: true }, 'compact-dark')
    expect(issues.map(i => i.detail)).toEqual([
      expect.stringContaining('4 text elements below 3:1 contrast'),
      expect.stringContaining('full-bleed background')
    ])
    expect(SANDBOX_SRCDOC).toContain('s.lowContrast =')
    expect(SANDBOX_SRCDOC).toContain('s.offThemeBg =')
  })
})
