import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'

// CodeEditor wraps CodeMirror 6. CodeMirror touches DOM/layout APIs that
// happy-dom doesn't fully implement, so we stub every @codemirror/* import the
// component uses with minimal, real-enough fakes: an EditorView with a `state`
// (exposing `doc.toString()`/`doc.length`), `dispatch`, and `destroy`, plus the
// extension helpers it calls. This keeps the mount real (the component's
// onMounted/watch logic runs) while staying deterministic and fast.

// A fake document that the component reads via `state.doc.toString()` / `.length`.
function makeDoc(text: string) {
  return {
    toString: () => text,
    length: text.length
  }
}

// Track the most recently constructed view so the watch-driven dispatch can be
// asserted if needed; the class also records destroy() calls.
class FakeEditorView {
  state: { doc: ReturnType<typeof makeDoc> }
  destroyed = false
  dispatched: unknown[] = []
  constructor(config: { state: { doc: ReturnType<typeof makeDoc> }; parent?: HTMLElement }) {
    this.state = config.state
  }
  dispatch(tr: unknown) {
    this.dispatched.push(tr)
  }
  destroy() {
    this.destroyed = true
  }
  static theme = vi.fn(() => ({ kind: 'theme' }))
  static updateListener = { of: vi.fn(() => ({ kind: 'updateListener' })) }
}

vi.mock('@codemirror/view', () => ({
  EditorView: FakeEditorView,
  keymap: { of: vi.fn(() => ({ kind: 'keymap' })) }
}))

vi.mock('@codemirror/state', () => ({
  EditorState: {
    create: vi.fn((config: { doc: string }) => ({ doc: makeDoc(config.doc ?? '') }))
  },
  Compartment: class {
    of(ext: unknown) {
      return ext
    }
    reconfigure(ext: unknown) {
      return ext
    }
  }
}))

vi.mock('@codemirror/commands', () => ({
  indentWithTab: { kind: 'indentWithTab' }
}))

vi.mock('codemirror', () => ({
  basicSetup: { kind: 'basicSetup' }
}))

vi.mock('@codemirror/lang-javascript', () => ({
  javascript: vi.fn(() => ({ kind: 'javascript' }))
}))

vi.mock('@codemirror/language', () => ({
  HighlightStyle: { define: vi.fn(() => ({ kind: 'lightHighlightStyle' })) },
  syntaxHighlighting: vi.fn((style: unknown) => ({ kind: 'syntaxHighlighting', style }))
}))

vi.mock('@lezer/highlight', () => {
  const tag = (name: string) => name
  tag.is = () => false
  const callable = (name: string) => () => tag(name)
  return {
    tags: {
      keyword: tag('keyword'),
      name: tag('name'),
      deleted: tag('deleted'),
      character: tag('character'),
      propertyName: tag('propertyName'),
      macroName: tag('macroName'),
      function: callable('function'),
      variableName: tag('variableName'),
      labelName: tag('labelName'),
      color: tag('color'),
      constant: callable('constant'),
      standard: callable('standard'),
      definition: callable('definition'),
      separator: tag('separator'),
      typeName: tag('typeName'),
      className: tag('className'),
      number: tag('number'),
      changed: tag('changed'),
      annotation: tag('annotation'),
      modifier: tag('modifier'),
      self: tag('self'),
      namespace: tag('namespace'),
      operator: tag('operator'),
      operatorKeyword: tag('operatorKeyword'),
      url: tag('url'),
      escape: tag('escape'),
      regexp: tag('regexp'),
      link: tag('link'),
      special: callable('special'),
      string: tag('string'),
      meta: tag('meta'),
      comment: tag('comment'),
      strong: tag('strong'),
      emphasis: tag('emphasis'),
      strikethrough: tag('strikethrough'),
      heading: tag('heading'),
      atom: tag('atom'),
      bool: tag('bool'),
      processingInstruction: tag('processingInstruction'),
      inserted: tag('inserted'),
      invalid: tag('invalid')
    }
  }
})

vi.mock('@codemirror/theme-one-dark', () => ({
  oneDarkTheme: { kind: 'oneDarkTheme' },
  oneDarkHighlightStyle: { kind: 'oneDarkHighlightStyle' }
}))

// Import AFTER the mocks are registered.
const { default: CodeEditor } = await import('~/components/code/CodeEditor.vue')

describe('CodeEditor', () => {
  it('mounts without error and renders its host container', async () => {
    const wrapper = await mountSuspended(CodeEditor, {
      props: { modelValue: 'const a = 1' }
    })
    // The template root is the editor host div.
    expect(wrapper.find('div').exists()).toBe(true)
    expect(wrapper.html()).toContain('rounded-lg')
  })

  it('does not throw when the modelValue prop changes', async () => {
    const wrapper = await mountSuspended(CodeEditor, {
      props: { modelValue: 'const a = 1' }
    })
    await expect(
      wrapper.setProps({ modelValue: 'const a = 2' })
    ).resolves.not.toThrow()
    // Still mounted and rendering after the update.
    expect(wrapper.find('div').exists()).toBe(true)
  })

  it('uses initialDoc when modelValue is empty', async () => {
    const { EditorState } = await import('@codemirror/state')
    await mountSuspended(CodeEditor, {
      props: { modelValue: '', initialDoc: 'const seeded = 1' }
    })
    expect(EditorState.create).toHaveBeenCalledWith(
      expect.objectContaining({ doc: 'const seeded = 1' })
    )
  })
})
