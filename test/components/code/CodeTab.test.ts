import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CodeTab from '~/components/code/CodeTab.vue'
import type { WidgetVersion } from '~/utils/widgetDb'

// Stub the heavy children (CodeBlock = Shiki, CodeEditor = CodeMirror) so the
// tab's own logic — view/edit toggle, save-action visibility, emitted events —
// is what we exercise, deterministically and fast.
const globalStubs = {
  global: { stubs: { CodeEditor: true, CodeBlock: true } }
}

const activeVersion: WidgetVersion = {
  id: 'v1',
  prompt: 'p',
  code: 'const a = 1',
  createdAt: 1_700_000_000_000
}

describe('CodeTab', () => {
  it('shows the CodeBlock (stub) in view mode when code is present', async () => {
    const wrapper = await mountSuspended(CodeTab, {
      props: {
        modelValue: 'const a = 1',
        codeMode: 'view',
        activeVersion,
        isModified: false
      },
      ...globalStubs
    })
    // The stubbed CodeBlock renders as <code-block-stub> (or similar).
    expect(wrapper.find('code-block-stub').exists()).toBe(true)
  })

  it('is edit-only (no View/Edit toggle, editor shown) when there is no version yet', async () => {
    const wrapper = await mountSuspended(CodeTab, {
      props: {
        modelValue: '',
        // codeMode stays 'view' but a version-less widget has nothing to view,
        // so the editor renders and the toggle is hidden.
        codeMode: 'view',
        activeVersion: null,
        isModified: false
      },
      ...globalStubs
    })
    // No View/Edit toggle, and the editor (stub) is rendered directly.
    const viewToggle = wrapper.findAll('button').find((b) => b.text().includes('View'))
    expect(viewToggle).toBeFalsy()
    expect(wrapper.find('code-editor-stub').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('No code yet.')
  })

  it('emits update:codeMode when toggling the View/Edit control', async () => {
    const wrapper = await mountSuspended(CodeTab, {
      props: {
        modelValue: 'const a = 1',
        codeMode: 'view',
        activeVersion,
        isModified: false
      },
      ...globalStubs
    })
    // The SegmentedControl renders one button per mode item; click "Edit".
    const editBtn = wrapper.findAll('button').find((b) => b.text().includes('Edit'))
    expect(editBtn).toBeTruthy()
    await editBtn!.trigger('click')
    expect(wrapper.emitted('update:codeMode')?.[0]).toEqual(['edit'])
  })

  it('surfaces save actions in edit mode when modified and emits save / updateCurrent', async () => {
    const wrapper = await mountSuspended(CodeTab, {
      props: {
        modelValue: 'const a = 2',
        codeMode: 'edit',
        activeVersion,
        isModified: true
      },
      ...globalStubs
    })
    // Two save buttons appear: "Update current version" and "Save as new version".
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

  it('hides save actions in edit mode when not modified', async () => {
    const wrapper = await mountSuspended(CodeTab, {
      props: {
        modelValue: 'const a = 1',
        codeMode: 'edit',
        activeVersion,
        isModified: false
      },
      ...globalStubs
    })
    const buttons = wrapper.findAll('button')
    expect(buttons.some((b) => b.text().includes('Save as new version'))).toBe(false)
  })
})
