import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { EditorView } from '@codemirror/view'

const { default: CodeEditor } = await import('~/components/code/CodeEditor.vue')

function editorView(wrapper: Awaited<ReturnType<typeof mountSuspended>>): EditorView {
  const el = wrapper.find('.cm-editor').element as HTMLElement
  const view = EditorView.findFromDOM(el)
  if (!view) throw new Error('CodeMirror editor not mounted')
  return view
}

describe('CodeEditor', () => {
  it('mounts a CodeMirror editor with the current document', async () => {
    const wrapper = await mountSuspended(CodeEditor, {
      props: { modelValue: 'const a = 1' }
    })
    expect(wrapper.find('.cm-editor').exists()).toBe(true)
    expect(editorView(wrapper).state.doc.toString()).toBe('const a = 1')
  })

  it('emits updates from the editor', async () => {
    const wrapper = await mountSuspended(CodeEditor, {
      props: { modelValue: 'const a = 1' }
    })
    const view = editorView(wrapper)
    view.dispatch({ changes: { from: 10, to: 11, insert: '2' } })
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['const a = 2'])
  })

  it('seeds initialDoc on focus when modelValue is empty', async () => {
    const wrapper = await mountSuspended(CodeEditor, {
      props: { modelValue: '', initialDoc: 'const seeded = 1' }
    })
    await wrapper.find('.cm-content').trigger('focus')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['const seeded = 1'])
  })

  it('selects all text with the native shortcut inside the editor', async () => {
    const wrapper = await mountSuspended(CodeEditor, {
      props: { modelValue: 'line 1\nline 2\nline 3' }
    })
    const view = editorView(wrapper)
    view.dispatch({ selection: { anchor: 0, head: 0 } })
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true }))
    expect(view.state.selection.main.from).toBe(0)
    expect(view.state.selection.main.to).toBe(view.state.doc.length)
  })
})
