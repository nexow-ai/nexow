import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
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

const mountOpts = {
  global: {
    stubs: {
      Transition: { template: '<div><slot /></div>' },
      UButton: {
        props: ['label'],
        template: '<button @click="$emit(\'click\')">{{ label }}</button>'
      }
    }
  }
}

const activeVersion: WidgetVersion = {
  id: 'v1',
  prompt: 'p',
  code: 'const a = 1',
  createdAt: 1_700_000_000_000
}

describe('CodeTab', () => {
  it('always shows the syntax-highlighted editor when code is present', async () => {
    const wrapper = await mountSuspended(CodeTab, {
      props: {
        modelValue: 'const a = 1',
        activeVersion,
        isModified: false
      },
      ...mountOpts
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
      ...mountOpts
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
      ...mountOpts
    })
    expect(wrapper.emitted('update:modelValue')).toBeFalsy()
  })

  it('surfaces save actions when modified and emits save / updateCurrent', async () => {
    const wrapper = await mountSuspended(CodeTab, {
      props: {
        modelValue: 'const a = 2',
        activeVersion,
        isModified: true
      },
      ...mountOpts
    })
    const buttons = wrapper.findAll('button')
    const updateBtn = buttons.find((b) => b.text().includes('Update current version'))
    const saveBtn = buttons.find((b) => b.text().includes('Save as new version'))
    expect(updateBtn).toBeTruthy()
    expect(saveBtn).toBeTruthy()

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
      ...mountOpts
    })
    const buttons = wrapper.findAll('button')
    expect(buttons.some((b) => b.text().includes('Save as new version'))).toBe(false)
  })
})
