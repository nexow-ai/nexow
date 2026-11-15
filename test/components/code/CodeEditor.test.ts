import { describe, it, expect, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import { EditorView } from '@codemirror/view'

const { default: CodeEditor } = await import('~/components/code/CodeEditor.vue')

// A CodeMirror view schedules its own DOM measure/update passes. A wrapper left
// mounted at the end of the file never runs the component's onBeforeUnmount →
// view.destroy(), so a pending pass can fire AFTER vitest tears the environment
// down — throwing "document is not defined" as an unhandled error that fails the
// whole run (attributed to whatever file happened to be running). Unmounting after
// each test is what cancels that work.
enableAutoUnmount(afterEach)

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

  it('wraps visually and keeps edited content, selection and undo when toggled', async () => {
    const wrapper = await mountSuspended(CodeEditor, { props: { modelValue: 'const alarm = "06:30"' } })
    const view = editorView(wrapper)
    view.dispatch({ changes: { from: 15, to: 20, insert: '07:30' }, selection: { anchor: 15, head: 20 } })
    const document = view.state.doc.toString()
    const emissions = wrapper.emitted('update:modelValue')?.length
    expect(view.contentDOM.classList.contains('cm-lineWrapping')).toBe(true)
    await wrapper.find('button[aria-pressed]').trigger('click')
    expect(view.contentDOM.classList.contains('cm-lineWrapping')).toBe(false)
    expect(view.state.doc.toString()).toBe(document)
    expect(view.state.selection.main.from).toBe(15)
    expect(wrapper.emitted('update:modelValue')?.length).toBe(emissions)
    await wrapper.find('button[aria-pressed]').trigger('click')
    expect(view.contentDOM.classList.contains('cm-lineWrapping')).toBe(true)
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
