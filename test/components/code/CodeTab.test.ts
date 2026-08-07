import { describe, it, expect, vi } from 'vitest'
import { mockComponent, mountSuspended } from '@nuxt/test-utils/runtime'
import CodeTab from '~/components/code/CodeTab.vue'
import type { WidgetVersion } from '~/widgets/db'
import { WIDGET_STARTER_TEMPLATE } from '~/codegen/widgetPrompt'

vi.mock('~/components/code/CodeEditor.vue', () => ({
  default: {
    name: 'CodeEditor',
    props: ['modelValue', 'initialDoc'],
    emits: ['update:modelValue'],
    template: '<div data-testid="code-editor" />'
  }
}))

vi.mock('~/components/code/CodeBlock.vue', () => ({
  default: {
    name: 'CodeBlock',
    props: ['code'],
    template: '<div data-testid="code-block">{{ code }}</div>'
  }
}))

mockComponent('CodeStreamWaitingAscii', {
  template: '<div data-testid="waiting-ascii" />'
})

mockComponent('UButton', {
  props: ['label'],
  emits: ['click'],
  template: '<button @click="$emit(\'click\')">{{ label }}</button>'
})

const activeVersion: WidgetVersion = {
  id: 'v1',
  prompt: 'p',
  code: 'const a = 1',
  createdAt: 1_700_000_000_000
}

describe('CodeTab', () => {
  it('always shows the code editor when code is present', async () => {
    const wrapper = await mountSuspended(CodeTab, {
      props: {
        modelValue: 'const a = 1',
        activeVersion,
        isModified: false
      },
    })
    expect(wrapper.find('[data-testid="code-editor"]').exists()).toBe(true)
  })

  it('shows the editor for a version-less widget (starter skeleton is display-only)', async () => {
    const wrapper = await mountSuspended(CodeTab, {
      props: {
        modelValue: '',
        activeVersion: null,
        isModified: false
      },
    })
    const editor = wrapper.findComponent({ name: 'CodeEditor' })
    expect(wrapper.find('[data-testid="code-editor"]').exists()).toBe(true)
    expect(editor.props('initialDoc')).toBe(WIDGET_STARTER_TEMPLATE)
    expect(wrapper.text()).not.toContain('No code yet.')
  })

  it('does not seed the parent draft with the starter template', async () => {
    const wrapper = await mountSuspended(CodeTab, {
      props: {
        modelValue: '',
        activeVersion: null,
        isModified: false
      },
    })
    expect(wrapper.emitted('update:modelValue')).toBeFalsy()
  })

  it('surfaces save actions when modified and emits save / updateCurrent / cancel', async () => {
    const wrapper = await mountSuspended(CodeTab, {
      props: {
        modelValue: 'const a = 2',
        activeVersion,
        isModified: true
      },
    })
    const buttons = wrapper.findAll('button')
    const cancelBtn = buttons.find((b) => b.text().includes('Cancel'))
    const updateBtn = buttons.find((b) => b.text().includes('Update current version'))
    const saveBtn = buttons.find((b) => b.text().includes('Save as new version'))
    expect(cancelBtn).toBeTruthy()
    expect(updateBtn).toBeTruthy()
    expect(saveBtn).toBeTruthy()

    await cancelBtn!.trigger('click')
    expect(wrapper.emitted('cancel')).toBeTruthy()

    await updateBtn!.trigger('click')
    expect(wrapper.emitted('updateCurrent')).toBeTruthy()

    await saveBtn!.trigger('click')
    expect(wrapper.emitted('save')).toBeTruthy()
  })

  it('hides save actions when not modified', async () => {
    const wrapper = await mountSuspended(CodeTab, {
      props: {
        modelValue: 'const a = 1',
        activeVersion,
        isModified: false
      },
    })
    const buttons = wrapper.findAll('button')
    expect(buttons.some((b) => b.text().includes('Save as new version'))).toBe(false)
  })

  it('shows a live code preview while generating', async () => {
    const wrapper = await mountSuspended(CodeTab, {
      props: {
        modelValue: '',
        activeVersion: null,
        isModified: false,
        generating: true,
        streamedCode: 'export async function render(ctx){}'
      },
    })
    expect(wrapper.find('[data-testid="code-block"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="code-editor"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('export async function render(ctx){}')
  })

  it('keeps the current version visible while a rebuild waits for the first stream chunk', async () => {
    const wrapper = await mountSuspended(CodeTab, {
      props: {
        modelValue: 'const a = 1',
        activeVersion,
        isModified: false,
        generating: true,
        streamedCode: ''
      },
    })
    expect(wrapper.find('[data-testid="code-block"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="waiting-ascii"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('const a = 1')
    expect(wrapper.text()).not.toContain('// Generating')
  })

  it('shows waiting ASCII art on the first build before any code arrives', async () => {
    const wrapper = await mountSuspended(CodeTab, {
      props: {
        modelValue: '',
        activeVersion: null,
        isModified: false,
        generating: true,
        streamedCode: ''
      },
    })
    expect(wrapper.find('[data-testid="waiting-ascii"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="code-block"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="code-editor"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('// Generating')
  })
})
