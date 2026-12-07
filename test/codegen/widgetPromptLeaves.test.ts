// @vitest-environment node
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { WIDGET_SUMMARY_MAX_TOKENS, WIDGET_SUMMARY_REQUEST, WIDGET_SUMMARY_SYSTEM } from '~/codegen/widgetSummary'
import { attachmentSummary, parseAssistantOptions, replyWithOptions } from '~/codegen/widgetChatHelpers'

// These helpers are used before a generation is requested. Pulling the full
// builder contract back through either leaf must fail this dependency check.
vi.mock('~/codegen/widgetPrompt', () => { throw new Error('Lightweight chat helpers must not load generation prompts') })
vi.mock('~/composables/codegen/useWidgetAI', () => { throw new Error('Lightweight chat helpers must not load the widget AI runtime') })

describe('lightweight widget prompt helpers', () => {
  it('preserves the original compaction contract bytes without loading the builder', () => {
    expect(WIDGET_SUMMARY_MAX_TOKENS).toBe(1500)
    expect(createHash('sha256').update(WIDGET_SUMMARY_SYSTEM).digest('hex')).toBe('9855a6ca4e4be4214cabe842b410de92f727770d7bcaf3bf03a93a081f25d0d3')
    expect(WIDGET_SUMMARY_REQUEST).toBe('Summarize the conversation above, following your instructions. This summary replaces those turns.')
  })

  it('exposes transcript and attachment helpers without a generation dependency', () => {
    expect(parseAssistantOptions('Ready\nOptions: Keep · Change')).toEqual({ content: 'Ready', options: ['Keep', 'Change'] })
    // A comma or slash inside an option is part of it, and other languages' label works too.
    expect(parseAssistantOptions('Listo\nOpciones: Sí, hazlo todo · Solo compra/venta')).toEqual({ content: 'Listo', options: ['Sí, hazlo todo', 'Solo compra/venta'] })
    expect(parseAssistantOptions('Ok\nOptions: A, B').options).toEqual(['A', 'B'])
    // The next turn has to know what "all of them" refers to.
    expect(replyWithOptions({ content: 'Which?', options: ['A', 'B'] })).toBe('Which?\n\nOptions: A · B')
    expect(replyWithOptions({ content: 'Done' })).toBe('Done')
    expect(attachmentSummary([{ kind: 'backend', targetId: 'alerts', label: 'Alerts' }])).toContain("ctx.on('backend:alerts', handler)")
  })
})
