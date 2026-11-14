// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { DESIGN_FIELDS, parseWidgetDesign, designSummary, hasRecordedWidgetDesign } from '~/codegen/widgetDesign'

describe('widget design contract', () => {
  it('requires every product decision without accepting oversized reasoning', () => {
    const brief = Object.fromEntries(DESIGN_FIELDS.map(field => [field, ` ${field} `]))
    const design = parseWidgetDesign(brief)!
    expect(design.primary).toBe('primary')
    expect(designSummary(design)).toContain('Compact: compact')
    expect(parseWidgetDesign({ ...brief, units: '' })).toBeNull()
    expect(parseWidgetDesign({ ...brief, purpose: 'x'.repeat(401) })).toBeNull()
    delete brief.freshness
    expect(parseWidgetDesign(brief)).toBeNull()
  })
  it('only reuses a validated set_design from the current resumed turn', () => {
    const brief = Object.fromEntries(DESIGN_FIELDS.map(field => [field, field]))
    const call = { role: 'assistant', content: [{ type: 'tool_use', id: 'd', name: 'set_design', input: brief }] }
    const result = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'd', content: 'Design: test' }] }
    expect(hasRecordedWidgetDesign([call, result])).toBe(true)
    expect(hasRecordedWidgetDesign([result])).toBe(false)
    expect(hasRecordedWidgetDesign([{ ...call, content: [{ ...call.content[0], name: 'read_file' }] }, result])).toBe(false)
    expect(hasRecordedWidgetDesign([call, { ...result, content: [{ ...result.content[0], is_error: true }] }])).toBe(false)
  })

})
