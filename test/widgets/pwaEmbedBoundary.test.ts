// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { isEmbeddedWidgetPath, retireNativeWorkspaceWorker } from '~/widgets/pwa/embedBoundary'

describe('embedded widget service worker isolation', () => {
  it('separates all embed routes from the workspace PWA', () => {
    for (const path of ['/embed/mobile/widget', '/embed/w/widget', '/embed/p/post']) expect(isEmbeddedWidgetPath(path)).toBe(true)
    for (const path of ['/', '/community', '/widget-app/widget', '/embedded']) expect(isEmbeddedWidgetPath(path)).toBe(false)
  })

  it('retires only an old native root registration, preserving widget workers and browser PWAs', async () => {
    const root = { scope: 'https://x.nexow.ai/', unregister: vi.fn(async () => true) }
    const widget = { scope: 'https://x.nexow.ai/embed/mobile/', unregister: vi.fn(async () => true) }
    const installed = { scope: 'https://x.nexow.ai/widget-app/one/', unregister: vi.fn(async () => true) }
    const foreign = { scope: 'https://other.test/', unregister: vi.fn(async () => true) }
    const workers = { getRegistrations: vi.fn(async () => [root, widget, installed, foreign]) }
    await retireNativeWorkspaceWorker('https://x.nexow.ai', false, workers)
    expect(workers.getRegistrations).not.toHaveBeenCalled()
    await retireNativeWorkspaceWorker('https://x.nexow.ai', true, workers)
    expect(root.unregister).toHaveBeenCalledOnce()
    expect(widget.unregister).not.toHaveBeenCalled()
    expect(installed.unregister).not.toHaveBeenCalled()
    expect(foreign.unregister).not.toHaveBeenCalled()
  })
})
