// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { WIDGET_PERSISTENCE_PROMPT } from '~/codegen/widgetPersistence'
import { WIDGET_CONTRACT_PROMPT } from '~/codegen/widgetPrompt'
import { WIDGET_ACTION_INTERFACE_PROMPT } from '~/codegen/widgetActionPrompt'

describe('generated widget persistence contract', () => {
  it('uses one canonical contract for web/mobile and distinguishes local durability from synchronization', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain(WIDGET_PERSISTENCE_PROMPT)
    expect(WIDGET_PERSISTENCE_PROMPT).toContain('ctx.state/ctx.setState')
    expect(WIDGET_PERSISTENCE_PROMPT).toContain('ctx.store')
    expect(WIDGET_PERSISTENCE_PROMPT).toContain('ctx.persistence.flush()')
    expect(WIDGET_PERSISTENCE_PROMPT).toContain('durable LOCAL storage')
    expect(WIDGET_PERSISTENCE_PROMPT).toContain('not a server acknowledgment')
    // setState now journals every change; the old loss disclaimer must not teach unsafe workarounds.
    expect(WIDGET_CONTRACT_PROMPT).not.toContain('may drop the very last write')
    expect(WIDGET_ACTION_INTERFACE_PROMPT).toContain('await ctx.persistence.flush()')
  })

  it('requires successful hydration and version-aware migrations without resetting useful empty values', () => {
    for (const rule of ['hydrated before render', 'await get/list', 'rejected read', 'absent key after a successful read', 'schemaVersion', 'preserve unknown fields', 'false, 0, empty strings']) {
      expect(WIDGET_PERSISTENCE_PROMPT).toContain(rule)
    }
    expect(WIDGET_PERSISTENCE_PROMPT).toContain('Delete/reset data only after the user explicitly invokes')
    expect(WIDGET_PERSISTENCE_PROMPT).toContain('Closing archives')
  })

  it('derives timers from saved deadlines and keeps resume idempotent', () => {
    expect(WIDGET_PERSISTENCE_PROMPT).toContain('const endAt = Date.now() + durationMs')
    expect(WIDGET_PERSISTENCE_PROMPT).toContain('ctx.state.timer?.endAt')
    expect(WIDGET_PERSISTENCE_PROMPT).toContain('an interval only repaints')
    expect(WIDGET_PERSISTENCE_PROMPT).toContain('or restart the deadline on resume')
  })
})
