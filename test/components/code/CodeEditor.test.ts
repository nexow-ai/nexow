import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'

vi.mock('~/components/code/CodeBlock.vue', () => ({
  default: {
    props: ['code', 'language', 'bare'],
    template: '<div data-testid="code-block">{{ code }}</div>'
  }
}))

const { default: CodeEditor } = await import('~/components/code/CodeEditor.vue')

describe('CodeEditor', () => {
  it('mounts with Shiki backdrop and textarea', async () => {
    const wrapper = await mountSuspended(CodeEditor, {
      props: { modelValue: 'const a = 1' }
    })
    expect(wrapper.find('[data-testid="code-block"]').exists()).toBe(true)
    expect(wrapper.find('textarea').exists()).toBe(true)
  })

  it('emits updates from the textarea', async () => {
    const wrapper = await mountSuspended(CodeEditor, {
      props: { modelValue: 'const a = 1' }
    })
    const ta = wrapper.find('textarea')
    await ta.setValue('const a = 2')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['const a = 2'])
  })

  it('seeds initialDoc on focus when modelValue is empty', async () => {
    const wrapper = await mountSuspended(CodeEditor, {
      props: { modelValue: '', initialDoc: 'const seeded = 1' }
    })
    await wrapper.find('textarea').trigger('focus')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['const seeded = 1'])
  })
})
