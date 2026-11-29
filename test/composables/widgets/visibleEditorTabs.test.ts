import { describe, expect, it } from 'vitest'
import { visibleEditorTabs } from '~/composables/widgets/useWidgetEditorTab'

const base = { firstBuild: false, hasCode: false, isApp: false, storesRecords: false }

describe('visibleEditorTabs', () => {
  it('first build: only Chat', () => {
    expect(visibleEditorTabs({ ...base, firstBuild: true })).toEqual(['prompt'])
  })
  it('empty widget, not building: Chat, Docs, Code', () => {
    expect(visibleEditorTabs(base)).toEqual(['prompt', 'docs', 'code'])
  })
  // Agents joined the strip before Backend: every code widget can run agents (an empty
  // tab says how to add them), so it shows wherever Backend does.
  it('built widget: everything but Data, in strip order', () => {
    expect(visibleEditorTabs({ ...base, hasCode: true }))
      .toEqual(['prompt', 'docs', 'code', 'links', 'agents', 'backend', 'logs', 'stats'])
  })
  it('Data for apps and record-storing APIs', () => {
    expect(visibleEditorTabs({ ...base, hasCode: true, isApp: true })).toContain('data')
    expect(visibleEditorTabs({ ...base, hasCode: true, storesRecords: true })).toContain('data')
  })
  it('keeps the selected tab even when gated', () => {
    expect(visibleEditorTabs({ ...base, firstBuild: true, current: 'links' })).toEqual(['prompt', 'links'])
  })
})
