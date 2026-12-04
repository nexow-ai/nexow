// The avatar picker in the Kwami tab: Blob, Eleven, Jarvis, then Black hole (flagged experimental).
// Eye and Particle face are retired from the menu but stay valid ids, so a saved choice loads.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import RendererPicker from '~/components/kwami/RendererPicker.vue'
import { isKwamiRenderer } from '~/kwami/avatarConfig'

async function mountPicker(modelValue: 'blob-xyz' | 'jarvis' | 'black-hole' = 'blob-xyz') {
  return mountSuspended(RendererPicker, { props: { modelValue, supported: null } })
}

describe('RendererPicker', () => {
  it('offers Blob, Eleven, Jarvis and Black hole, in that order', async () => {
    const wrapper = await mountPicker()
    const labels = wrapper.findAll('[role="radio"]').map(b => b.text())
    expect(labels).toHaveLength(4)
    expect(labels[0]).toContain('Blob')
    expect(labels[1]).toContain('Eleven')
    expect(labels[2]).toContain('Jarvis')
    expect(labels[3]).toContain('Black hole')
  })

  it('no longer offers Eye or Particle face', async () => {
    const text = (await mountPicker()).text()
    expect(text).not.toContain('Eye')
    expect(text).not.toContain('Particle face')
  })

  it('flags only Black hole as experimental', async () => {
    const radios = (await mountPicker()).findAll('[role="radio"]')
    expect(radios.map(b => /experimental/i.test(b.text()))).toEqual([false, false, false, true])
  })

  it('keeps the retired renderers valid for saved settings', () => {
    expect(isKwamiRenderer('eye-iris')).toBe(true)
    expect(isKwamiRenderer('particles-face')).toBe(true)
  })

  it('emits the chosen renderer', async () => {
    const wrapper = await mountPicker()
    await wrapper.findAll('[role="radio"]')[1]!.trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['eleven'])
  })
})
