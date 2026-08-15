import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CodeFileTree from '~/components/code/CodeFileTree.vue'
import { ENTRY_PATH, versionFiles } from '~/widgets/files'

// Mounts the REAL UTree (reka-ui TreeRoot/TreeItem underneath) rather than a stub: the
// three things most likely to break here are all library-contract details — the key
// function, what v-model carries, and how a folder row is expressed — and a stub would
// assert none of them. Structure/ordering logic is covered separately and cheaply in
// test/widgets/fileTree.test.ts.

const rowsOf = (wrapper: { findAll: (s: string) => { text: () => string }[] }) =>
  wrapper.findAll('[data-slot="link"]').map((r) => r.text().replace(/\s+/g, ' ').trim())

describe('CodeFileTree', () => {
  it('renders a LEGACY single-file widget as one index.js row', async () => {
    // The case the explorer exists to not look broken for.
    const wrapper = await mountSuspended(CodeFileTree, {
      props: { files: versionFiles({ code: 'export function render(){}' }), modelValue: ENTRY_PATH }
    })
    const rows = rowsOf(wrapper)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain('index.js')
  })

  it('badges the entry file', async () => {
    const wrapper = await mountSuspended(CodeFileTree, {
      props: { files: versionFiles({ code: 'x' }), modelValue: ENTRY_PATH }
    })
    expect(rowsOf(wrapper)[0]).toContain('entry')
  })

  it('shows the file count in the header', async () => {
    const wrapper = await mountSuspended(CodeFileTree, {
      props: {
        files: [{ path: ENTRY_PATH, code: '' }, { path: 'a.js', code: '' }, { path: 'lib/b.js', code: '' }],
        modelValue: ENTRY_PATH
      }
    })
    expect(wrapper.text()).toContain('Files')
    expect(wrapper.text()).toContain('3')
  })

  it('renders folder rows and their children, expanded by default', async () => {
    const wrapper = await mountSuspended(CodeFileTree, {
      props: {
        files: [{ path: ENTRY_PATH, code: '' }, { path: 'lib/format.js', code: '' }],
        modelValue: ENTRY_PATH
      }
    })
    const rows = rowsOf(wrapper)
    // Directories sort first; the child is visible without a click because directories
    // seed `expanded` — a collapsed tree hides the one thing this pane is for.
    expect(rows.some((r) => r.includes('lib'))).toBe(true)
    expect(rows.some((r) => r.includes('format.js'))).toBe(true)
  })

  it('emits the PATH when a file row is chosen', async () => {
    const wrapper = await mountSuspended(CodeFileTree, {
      props: {
        files: [{ path: ENTRY_PATH, code: '' }, { path: 'chart.js', code: '' }],
        modelValue: ENTRY_PATH
      }
    })
    const chart = wrapper.findAll('[data-slot="link"]').find((r) => r.text().includes('chart.js'))!
    await chart.trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['chart.js'])
  })

  it('ignores a click on a FOLDER row instead of blanking the editor', async () => {
    // UTree selects folders too. Without the kind guard, clicking `lib/` would emit a
    // path no file has and the editor would go empty.
    const wrapper = await mountSuspended(CodeFileTree, {
      props: {
        files: [{ path: ENTRY_PATH, code: '' }, { path: 'lib/format.js', code: '' }],
        modelValue: ENTRY_PATH
      }
    })
    const dir = wrapper.findAll('[data-slot="link"]').find((r) => {
      const t = r.text()
      return t.includes('lib') && !t.includes('format.js')
    })!
    await dir.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeFalsy()
  })

  it('emits collapse when the FILES header is clicked', async () => {
    const wrapper = await mountSuspended(CodeFileTree, {
      props: { files: versionFiles({ code: 'x' }), modelValue: ENTRY_PATH }
    })
    const header = wrapper.findAll('button').find((b) => b.text().includes('Files'))!
    await header.trigger('click')
    expect(wrapper.emitted('collapse')).toBeTruthy()
    // The header is not a tree row, so it must not also change the selected file.
    expect(wrapper.emitted('update:modelValue')).toBeFalsy()
  })

  it('keeps same-named files in different folders as distinct rows', async () => {
    // UTree keys by LABEL unless :get-key is passed; both of these are "index.js".
    const wrapper = await mountSuspended(CodeFileTree, {
      props: {
        files: [{ path: ENTRY_PATH, code: '' }, { path: 'lib/index.js', code: '' }],
        modelValue: ENTRY_PATH
      }
    })
    const rows = rowsOf(wrapper)
    expect(rows.filter((r) => r.includes('index.js')).length).toBe(2)
  })
})
