import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CodeEditor from '~/components/code/CodeEditor.vue'

describe('CodeEditor language modes', () => {
  it.each(['javascript', 'markdown', 'json', 'css', 'plain', undefined])('mounts with %s', async (language) => {
    const wrapper = await mountSuspended(CodeEditor, { props: { modelValue: '# hi', language } })
    expect(wrapper.find('.cm-editor').exists()).toBe(true)
    expect(wrapper.find('.cm-content').text()).toContain('# hi')
  })
})
