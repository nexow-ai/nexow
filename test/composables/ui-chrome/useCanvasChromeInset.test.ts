import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { reportCanvasChromeBottom, useCanvasChromeInset } from '~/composables/ui-chrome/useCanvasChromeInset'

describe('useCanvasChromeInset', () => {
  it('publishes a non-negative rounded bottom band', async () => {
    let bottom!: ReturnType<typeof useCanvasChromeInset>['bottom']
    await mountSuspended(defineComponent({
      setup() {
        bottom = useCanvasChromeInset().bottom
        return () => h('div')
      }
    }))

    reportCanvasChromeBottom(74.4)
    expect(bottom.value).toBe(74)

    reportCanvasChromeBottom(-12)
    expect(bottom.value).toBe(0)
  })
})
