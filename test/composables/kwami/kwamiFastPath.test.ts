// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { runFastPath, type FastPathEnv } from '~/composables/kwami/kwamiFastPath'
import type { CopilotAppDeps } from '~/copilot/copilotAppTools'

function env(over: Partial<FastPathEnv> = {}) {
  const app = {
    tree: () => ({
      activeWorkspaceId: 'w1',
      activeScreenId: 's1',
      workspaces: [
        { id: 'w1', name: 'Trading', screens: [{ id: 's1', name: 'Overview' }, { id: 's2', name: 'Forex' }] },
        { id: 'w2', name: 'Crypto', screens: [{ id: 's3', name: 'Desk' }, { id: 's4', name: 'Overview' }] }
      ]
    }),
    goToScreen: vi.fn(),
    openSurface: vi.fn(),
    closeSurface: vi.fn(),
    applySettings: vi.fn(async () => 'ok')
  } as unknown as CopilotAppDeps
  const e: FastPathEnv = {
    app: () => app,
    t: (k, n) => (n ? `${k}:${JSON.stringify(n)}` : k),
    stop: vi.fn(),
    setMuted: vi.fn(),
    undo: vi.fn(() => true),
    ...over
  }
  return { e, app }
}

describe('runFastPath', () => {
  it('moves to a uniquely named screen and records it for the Copilot', async () => {
    const { e, app } = env()
    const out = await runFastPath({ kind: 'screen', ref: 'forex' }, e)
    expect(app.goToScreen).toHaveBeenCalledWith('w1', 's2')
    expect(out).toEqual({ say: 'Forex', record: 'went to the screen Trading › Forex' })
  })

  it('steps to the next screen', async () => {
    const { e, app } = env()
    await runFastPath({ kind: 'screen', ref: 'next' }, e)
    expect(app.goToScreen).toHaveBeenCalledWith('w1', 's2')
  })

  it('hands an unknown screen to the Copilot instead of guessing', async () => {
    const { e, app } = env()
    expect(await runFastPath({ kind: 'screen', ref: 'zebra' }, e)).toBeNull()
    expect(app.goToScreen).not.toHaveBeenCalled()
  })

  it('goes to a workspace on its first screen', async () => {
    const { e, app } = env()
    await runFastPath({ kind: 'workspace', ref: 'crypto' }, e)
    expect(app.goToScreen).toHaveBeenCalledWith('w2', 's3')
  })

  it('opens and closes panels; kwami is the Copilot tab', async () => {
    const { e, app } = env()
    await runFastPath({ kind: 'open', surface: 'settings' }, e)
    expect(app.openSurface).toHaveBeenCalledWith('settings', {})
    await runFastPath({ kind: 'open', surface: 'kwami' }, e)
    expect(app.openSurface).toHaveBeenCalledWith('copilot', { tab: 'kwami' })
    await runFastPath({ kind: 'close', surface: 'all' }, e)
    expect(app.closeSurface).toHaveBeenCalledWith('all')
  })

  it('stop, mute, goodbye and dark mode', async () => {
    const { e, app } = env()
    await runFastPath({ kind: 'stop' }, e)
    expect(e.stop).toHaveBeenCalled()
    await runFastPath({ kind: 'mute' }, e)
    expect(e.setMuted).toHaveBeenCalledWith(true)
    expect(await runFastPath({ kind: 'goodbye' }, e)).toMatchObject({ hangUp: true })
    await runFastPath({ kind: 'mode', mode: 'dark' }, e)
    expect(app.applySettings).toHaveBeenCalledWith({ mode: 'dark' })
  })

  it('undo falls through to the Copilot when there is nothing local to undo', async () => {
    const { e } = env({ undo: () => false })
    expect(await runFastPath({ kind: 'undo' }, e)).toBeNull()
  })
})

describe('runFastPath — board zoom', () => {
  it('zooms to fit through the board focus, and hands over when it cannot', async () => {
    const focus = vi.fn(() => true)
    const { e, app } = env()
    Object.assign(app, { elements: { focus } })
    expect(await runFastPath({ kind: 'zoom', to: 'fit' }, e)).toEqual({ say: 'kwami.voice.fast.zoomFit', record: 'zoomed the board to fit' })
    expect(focus).toHaveBeenCalledWith()
    focus.mockReturnValue(false)
    expect(await runFastPath({ kind: 'zoom', to: 'fit' }, e)).toBeNull()
  })

  it('steps the zoom in and out from the screen\'s current zoom', async () => {
    const setZoom = vi.fn((_id: string, z: number) => z)
    const { e, app } = env()
    Object.assign(app, { screen: { setZoom } })
    await runFastPath({ kind: 'zoom', to: 'in' }, e)
    expect(setZoom).toHaveBeenCalledWith('s1', 1.25)
    await runFastPath({ kind: 'zoom', to: 'out' }, e)
    expect(setZoom).toHaveBeenLastCalledWith('s1', 0.8)
  })
})
