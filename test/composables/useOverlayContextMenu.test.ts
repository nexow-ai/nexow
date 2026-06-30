import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { useOverlayContextMenu, useScopedOverlayContextMenu } from '~/composables/ui-chrome/useOverlayContextMenu'

describe('useOverlayContextMenu', () => {
  beforeEach(async () => {
    await mountSuspended({ template: '<div />' })
    useOverlayContextMenu().close()
  })

  it('opens only one scoped menu at a time', () => {
    const a = useScopedOverlayContextMenu('widget:a')
    const b = useScopedOverlayContextMenu('widget:b')

    a.show(1, 2)
    expect(a.open.value).toBe(true)
    expect(b.open.value).toBe(false)

    b.show(3, 4)
    expect(a.open.value).toBe(false)
    expect(b.open.value).toBe(true)
  })

  it('close clears any open menu', () => {
    const canvas = useScopedOverlayContextMenu('canvas:1')
    const tab = useScopedOverlayContextMenu('tab:1')

    canvas.show(0, 0)
    useOverlayContextMenu().close()

    expect(canvas.open.value).toBe(false)
    expect(tab.open.value).toBe(false)
  })
})
