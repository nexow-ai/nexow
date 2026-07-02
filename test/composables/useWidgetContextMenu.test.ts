import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { useWidgetContextMenu } from '~/composables/widgets/useWidgetContextMenu'

describe('useWidgetContextMenu', () => {
  beforeEach(async () => {
    await mountSuspended({ template: '<div />' })
    useWidgetContextMenu('a').close()
  })

  it('opens only one widget menu at a time', () => {
    const a = useWidgetContextMenu('a')
    const b = useWidgetContextMenu('b')

    a.show(1, 2)
    expect(a.open.value).toBe(true)
    expect(b.open.value).toBe(false)

    b.show(3, 4)
    expect(a.open.value).toBe(false)
    expect(b.open.value).toBe(true)
  })

  it('close clears the active widget id', () => {
    const a = useWidgetContextMenu('a')
    a.show(0, 0)
    a.close()
    expect(a.open.value).toBe(false)
  })
})
