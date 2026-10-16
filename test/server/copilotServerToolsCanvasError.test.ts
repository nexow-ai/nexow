// @vitest-environment node
//
// A failed canvas read is not an empty account. When the run could not read
// workspace_layouts (a 42501, a timeout), the widget tools used to say "No active
// screen — this account has no workspace yet. Open the app once to create one." —
// and the model told a user with a full canvas to go and create one.

import { describe, it, expect, vi } from 'vitest'

vi.mock('#imports', () => ({ useRuntimeConfig: () => ({}) }))
// Only the canvas guard is under test; the executor's heavy collaborators (Anthropic
// SDK, pg, venue adapters, build jobs) are never reached on these paths.
vi.mock('~~/server/utils/copilotWidgetBuild', () => ({
  addWidgetToScreen: vi.fn(), adoptInFlightBuild: vi.fn(), generateServerTitle: vi.fn(),
  removeWidgetFromScreen: vi.fn(), renameWidgetOnScreen: vi.fn(), runServerWidgetTurn: vi.fn(), tidyScreen: vi.fn()
}))
vi.mock('~~/server/utils/agentData', () => ({ serverAccountSnapshot: vi.fn(), serverMarketHistory: vi.fn(), serverQueryDatabase: vi.fn() }))
vi.mock('~~/server/utils/venueAccount', () => ({ closeCloudPosition: vi.fn(), placeCloudOrder: vi.fn() }))
vi.mock('~~/server/utils/widgetBuildJobs', () => ({ readWidgetDoc: vi.fn() }))

const { makeCopilotServerExecutor } = await import('~~/server/utils/copilotServerTools')

function executor(screenError: string | null) {
  return makeCopilotServerExecutor({
    db: {} as never,
    userId: 'u1',
    payload: { scope: { connectors: false, widgets: true, trading: false }, reasoningLevel: 'balanced', webSearch: false } as never,
    screen: null,
    screenError,
    inFlight: [],
    onProgress: () => {},
    waitForConfirm: async () => false
  })
}

describe('copilot server tools — canvas read errors', () => {
  it('reports a failed read as a server error, never as a missing workspace', async () => {
    const run = executor('layout read failed: permission denied for table workspace_layouts')
    for (const [name, input] of [['list_widgets', {}], ['arrange_widgets', { layout: [{ widgetId: 'w', x: 0, y: 0, w: 1, h: 1 }] }], ['create_widget', { prompt: 'x' }]] as const) {
      const res = await run(name, input as Record<string, unknown>, `t-${name}`)
      expect(res.isError, name).toBe(true)
      expect(res.content, name).toContain('could not be read (layout read failed: permission denied')
      expect(res.content, name).not.toContain('has no workspace yet')
    }
  })

  it('still says "no workspace" when the account genuinely has none', async () => {
    const res = await executor(null)('list_widgets', {}, 't')
    expect(res.isError).toBe(true)
    expect(res.content).toContain('this account has no workspace yet')
  })
})
