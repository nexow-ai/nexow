import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockComponent, mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import CodeTab from '~/components/code/CodeTab.vue'
import type { WidgetVersion } from '~/widgets/db'
import { WIDGET_STARTER_TEMPLATE } from '~/codegen/widgetPrompt'

vi.mock('~/components/code/CodeEditor.vue', () => ({
  default: {
    name: 'CodeEditor',
    props: ['modelValue', 'initialDoc', 'language'],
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

// `ariaLabel` and `disabled` are declared so the icon-only toolbar buttons (which carry
// no text) are findable and their disabled state assertable.
mockComponent('UButton', {
  props: ['label', 'icon', 'ariaLabel', 'loading', 'disabled'],
  emits: ['click'],
  template: '<button :aria-label="ariaLabel" :disabled="disabled" @click="$emit(\'click\')">{{ label }}</button>'
})

type SaveOutcome = 'saved' | 'downloaded' | 'cancelled' | 'failed'
const saveFile = vi.fn<(contents: Blob | string, options: { suggestedName: string }) => Promise<SaveOutcome>>()
const openFiles = vi.fn<(options: { multiple?: boolean }) => Promise<File[]>>()
mockNuxtImport('useFilePicker', () => () => ({
  nativeFilesSupported: { value: false },
  saveFile,
  openFiles
}))

// PARTIAL mock: app/plugins/notify.client.ts imports registerNotifySink from the same
// module at app init, and a bare factory would break every mount in this file.
const notify = vi.fn()
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: (n: unknown) => notify(n)
}))

/** A File the picker would hand back, without needing a real File constructor. */
function pickedFile(name: string, text: string): File {
  return { name, text: async () => text } as unknown as File
}

beforeEach(() => {
  saveFile.mockClear()
  openFiles.mockClear()
  notify.mockClear()
  saveFile.mockResolvedValue('saved')
  openFiles.mockResolvedValue([])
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

  describe('file explorer', () => {
    it('renders for a LEGACY single-file widget, listing index.js', async () => {
      // The whole point of showing the pane unconditionally: a pre-repo widget must look
      // like a repo of one file, not like a broken/absent explorer.
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'const a = 1', activeVersion, isModified: false }
      })
      const tree = wrapper.findComponent({ name: 'CodeFileTree' })
      expect(tree.exists()).toBe(true)
      expect(tree.props('files')).toEqual([{ path: 'index.js', code: 'const a = 1' }])
    })

    it('renders for a widget with no version at all', async () => {
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: '', activeVersion: null, isModified: false }
      })
      expect(wrapper.findComponent({ name: 'CodeFileTree' }).props('files'))
        .toEqual([{ path: 'index.js', code: '' }])
    })

    it('feeds the entry row the live DRAFT, not the stored version', async () => {
      // So the row reflects unsaved edits (size + the dirty dot) rather than lying.
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'const a = 999', activeVersion, isModified: true }
      })
      const tree = wrapper.findComponent({ name: 'CodeFileTree' })
      expect(tree.props('files')[0].code).toBe('const a = 999')
      expect(tree.props('dirtyPaths')).toEqual(['index.js'])
    })

    it('lists every file of a multi-file version', async () => {
      const multi: WidgetVersion = {
        ...activeVersion,
        files: [
          { path: 'index.js', code: 'entry' },
          { path: 'lib/format.js', code: 'fmt' }
        ]
      }
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'entry', activeVersion: multi, isModified: false }
      })
      expect(wrapper.findComponent({ name: 'CodeFileTree' }).props('files').map((f: { path: string }) => f.path))
        .toEqual(['index.js', 'lib/format.js'])
    })

    it('stays visible while a build streams, and marks the file being written', async () => {
      // It used to hide during a build, which meant a stuck or long-running generation
      // left no sidebar AND no way to open one — indistinguishable from the feature being
      // broken. "Show it for every widget" has to include "while it is building".
      const wrapper = await mountSuspended(CodeTab, {
        props: {
          modelValue: '', activeVersion: null, isModified: false,
          generating: true, streamedCode: 'export async function render(ctx){}'
        }
      })
      const tree = wrapper.findComponent({ name: 'CodeFileTree' })
      expect(tree.exists()).toBe(true)
      expect(tree.props('streamingPath')).toBe('index.js')
      // The stream still owns the right-hand pane.
      expect(wrapper.find('[data-testid="code-block"]').exists()).toBe(true)
    })

    it('edits a non-entry file and saves it together with the entry', async () => {
      const multi: WidgetVersion = {
        ...activeVersion,
        files: [
          { path: 'index.js', code: 'entry' },
          { path: 'README.md', code: '# Old' }
        ]
      }
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'entry', activeVersion: multi, isModified: false }
      })
      wrapper.findComponent({ name: 'CodeFileTree' }).vm.$emit('update:modelValue', 'README.md')
      await nextTick()
      const editor = wrapper.findComponent({ name: 'CodeEditor' })
      expect(editor.props('modelValue')).toBe('# Old')

      editor.vm.$emit('update:modelValue', '# New')
      await nextTick()
      expect(wrapper.findComponent({ name: 'CodeFileTree' }).props('dirtyPaths')).toEqual(['README.md'])

      const save = wrapper.findAll('button').find((b) => b.text().includes('Save as new version'))!
      await save.trigger('click')
      expect(wrapper.emitted('save')![0]).toEqual([{ 'README.md': '# New' }])
    })

    it('tells the host about unsaved non-entry edits (version-switch guard)', async () => {
      const multi: WidgetVersion = {
        ...activeVersion,
        files: [{ path: 'index.js', code: 'entry' }, { path: 'README.md', code: '# Old' }]
      }
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'entry', activeVersion: multi, isModified: false }
      })
      wrapper.findComponent({ name: 'CodeFileTree' }).vm.$emit('update:modelValue', 'README.md')
      await nextTick()
      wrapper.findComponent({ name: 'CodeEditor' }).vm.$emit('update:modelValue', '# New')
      await nextTick()
      expect(wrapper.emitted('dirty')!.at(-1)).toEqual([true])
    })

    it('creates a file through editFiles, carrying pending edits, and opens it', async () => {
      const multi: WidgetVersion = {
        ...activeVersion,
        files: [{ path: 'index.js', code: 'entry' }, { path: 'README.md', code: '# Old' }]
      }
      const editFiles = vi.fn(async () => ({ landed: { 'notes.md': 'docs/notes.md' } }))
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'entry', activeVersion: multi, isModified: false, editFiles }
      })
      wrapper.findComponent({ name: 'CodeFileTree' }).vm.$emit('update:modelValue', 'README.md')
      await nextTick()
      wrapper.findComponent({ name: 'CodeEditor' }).vm.$emit('update:modelValue', '# New')
      await nextTick()
      await wrapper.find('button[aria-label="New file"]').trigger('click')
      const dialog = wrapper.findComponent({ name: 'UiPromptModal' })
      expect(dialog.props('open')).toBe(true)
      expect(dialog.props('initialValue')).toBe('docs/notes.md')
      dialog.vm.$emit('submit', 'notes.md')
      await vi.waitFor(() => expect(editFiles).toHaveBeenCalled())
      expect(editFiles).toHaveBeenCalledWith({ create: ['notes.md'], edits: { 'README.md': '# New' } })
    })

    async function mountWithFile(editFiles: (change: unknown) => Promise<{ landed?: Record<string, string> }>) {
      const multi: WidgetVersion = {
        ...activeVersion,
        files: [{ path: 'index.js', code: 'entry' }, { path: 'lib/util.js', code: 'export {}' }]
      }
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'entry', activeVersion: multi, isModified: false, editFiles }
      })
      wrapper.findComponent({ name: 'CodeFileTree' }).vm.$emit('update:modelValue', 'lib/util.js')
      await nextTick()
      return wrapper
    }

    it('renames through the in-app dialog, starting from the current path', async () => {
      const prompt = vi.fn()
      vi.stubGlobal('prompt', prompt)
      const editFiles = vi.fn(async () => ({ landed: {} }))
      const wrapper = await mountWithFile(editFiles)
      await wrapper.find('button[aria-label="Rename or move this file"]').trigger('click')
      const rename = wrapper.findComponent({ name: 'UiPromptModal' })
      expect(rename.props('initialValue')).toBe('lib/util.js')
      rename.vm.$emit('submit', 'lib/format.js')
      await vi.waitFor(() => expect(editFiles).toHaveBeenCalledWith(expect.objectContaining({ rename: [{ from: 'lib/util.js', to: 'lib/format.js' }] })))
      expect(prompt).not.toHaveBeenCalled()
      vi.unstubAllGlobals()
    })

    it('deletes only after the in-app confirmation', async () => {
      const confirm = vi.fn()
      vi.stubGlobal('confirm', confirm)
      const editFiles = vi.fn(async () => ({ landed: {} }))
      const wrapper = await mountWithFile(editFiles)
      await wrapper.find('button[aria-label="Delete this file"]').trigger('click')
      const dialog = wrapper.findComponent({ name: 'UiConfirmModal' })
      expect(dialog.props('open')).toBe(true)
      expect(editFiles).not.toHaveBeenCalled()
      dialog.vm.$emit('confirm')
      await vi.waitFor(() => expect(editFiles).toHaveBeenCalledWith(expect.objectContaining({ remove: ['lib/util.js'] })))
      expect(confirm).not.toHaveBeenCalled()
      vi.unstubAllGlobals()
    })

    it('removes an uploaded file only after the in-app confirmation', async () => {
      const confirm = vi.fn()
      vi.stubGlobal('confirm', confirm)
      const pointer = { $asset: 1, name: 'Report.pdf', sha256: 'a'.repeat(64), size: 10, ext: 'pdf', owner: '' }
      const withAsset: WidgetVersion = {
        ...activeVersion,
        files: [{ path: 'index.js', code: 'entry' }, { path: 'assets/report.pdf.json', code: JSON.stringify(pointer) }]
      }
      const commitAssets = vi.fn(async () => null)
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'entry', activeVersion: withAsset, isModified: false, commitAssets },
        global: { stubs: { FilesFileViewer: true } }
      })
      wrapper.findComponent({ name: 'CodeFileTree' }).vm.$emit('update:modelValue', 'assets/report.pdf.json')
      await nextTick()
      await wrapper.find('button[aria-label="Remove this file from the widget"]').trigger('click')
      const dialog = wrapper.findAllComponents({ name: 'UiConfirmModal' }).find((d) => d.props('open'))!
      expect(dialog.props('description')).toContain('Report.pdf')
      expect(commitAssets).not.toHaveBeenCalled()
      dialog.vm.$emit('confirm')
      await vi.waitFor(() => expect(commitAssets).toHaveBeenCalledWith({ remove: ['assets/report.pdf.json'] }))
      expect(confirm).not.toHaveBeenCalled()
      vi.unstubAllGlobals()
    })

    it('drops an edit that returns to the stored text', async () => {
      const multi: WidgetVersion = {
        ...activeVersion,
        files: [{ path: 'index.js', code: 'entry' }, { path: 'README.md', code: '# Old' }]
      }
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'entry', activeVersion: multi, isModified: false }
      })
      wrapper.findComponent({ name: 'CodeFileTree' }).vm.$emit('update:modelValue', 'README.md')
      await nextTick()
      const editor = wrapper.findComponent({ name: 'CodeEditor' })
      editor.vm.$emit('update:modelValue', '# New')
      editor.vm.$emit('update:modelValue', '# Old')
      await nextTick()
      expect(wrapper.findComponent({ name: 'CodeFileTree' }).props('dirtyPaths')).toEqual([])
    })

    it('shows a non-entry file read-only on a compiled copy', async () => {
      const multi: WidgetVersion = {
        ...activeVersion,
        files: [{ path: 'index.js', code: 'entry' }, { path: 'lib/format.js', code: 'export const fmt = 1' }]
      }
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'entry', activeVersion: multi, isModified: false, readOnly: true }
      })
      wrapper.findComponent({ name: 'CodeFileTree' }).vm.$emit('update:modelValue', 'lib/format.js')
      await nextTick()
      expect(wrapper.find('[data-testid="code-editor"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="code-block"]').text()).toContain('export const fmt = 1')
    })

    it('stays visible on a NARROW panel — collapsing is a choice, not a width rule', async () => {
      // Regression: a container query used to hide the pane below 30rem, so an ordinary
      // dashboard tile (~425px of panel) showed no explorer at all — the opposite of
      // "show it for every widget".
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'const a = 1', activeVersion, isModified: false },
        attrs: { style: 'width: 380px' }
      })
      expect(wrapper.findComponent({ name: 'CodeFileTree' }).exists()).toBe(true)
      expect(wrapper.find('.code-tab-explorer').exists()).toBe(true)
    })

    it('collapses from the header and re-opens from the small icon', async () => {
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'const a = 1', activeVersion, isModified: false }
      })
      // Expanded by default.
      expect(wrapper.findComponent({ name: 'CodeFileTree' }).exists()).toBe(true)

      wrapper.findComponent({ name: 'CodeFileTree' }).vm.$emit('collapse')
      await nextTick()
      expect(wrapper.findComponent({ name: 'CodeFileTree' }).exists()).toBe(false)
      // The pane itself survives as a thin rail carrying the re-open control — a
      // collapse with no way back is a dead end.
      const rail = wrapper.find('.code-tab-explorer')
      expect(rail.exists()).toBe(true)
      const reopen = rail.find('button')
      expect(reopen.exists()).toBe(true)

      await reopen.trigger('click')
      expect(wrapper.findComponent({ name: 'CodeFileTree' }).exists()).toBe(true)
    })

    it('hides the resize handle while collapsed', async () => {
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'const a = 1', activeVersion, isModified: false }
      })
      expect(wrapper.find('.code-tab-handle').exists()).toBe(true)
      wrapper.findComponent({ name: 'CodeFileTree' }).vm.$emit('collapse')
      await nextTick()
      expect(wrapper.find('.code-tab-handle').exists()).toBe(false)
      // Restore, so the shared collapse state cannot leak into another test.
      await wrapper.find('.code-tab-explorer button').trigger('click')
    })

    it('falls back to the entry when the selected file disappears', async () => {
      const multi: WidgetVersion = {
        ...activeVersion,
        files: [{ path: 'index.js', code: 'entry' }, { path: 'gone.js', code: 'x' }]
      }
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'entry', activeVersion: multi, isModified: false }
      })
      wrapper.findComponent({ name: 'CodeFileTree' }).vm.$emit('update:modelValue', 'gone.js')
      await nextTick()
      expect(wrapper.findComponent({ name: 'CodeEditor' }).props('modelValue')).toBe('x')

      // Restoring a version that no longer has gone.js must not strand the editor.
      await wrapper.setProps({ activeVersion })
      await nextTick()
      expect(wrapper.findComponent({ name: 'CodeEditor' }).props('modelValue')).toBe('entry')
    })
  })

  describe('upload / download', () => {
    const multi: WidgetVersion = {
      ...activeVersion,
      files: [
        { path: 'index.js', code: 'const a = 1' },
        { path: 'lib/format.js', code: 'export const fmt = 1' },
        { path: 'README.md', code: '# Sun clock' }
      ]
    }

    /** The toolbar's icon buttons carry no text; find them by their tooltip hint. */
    function toolbarButton(wrapper: Awaited<ReturnType<typeof mountSuspended>>, hint: string) {
      const tip = wrapper
        .findAll('[title]')
        .find((el: { attributes(name: string): string | undefined }) => el.attributes('title')?.startsWith(hint))
      const button = tip?.find('button')
      return button?.exists() ? button : undefined
    }

    it('names the file being edited, so a collapsed explorer is not the only clue', async () => {
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'const a = 1', activeVersion, isModified: false }
      })
      expect(wrapper.find('.code-tab-toolbar').text()).toContain('index.js')
    })

    it('downloads the whole tree as a zip named after the widget', async () => {
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'const a = 1', activeVersion: multi, isModified: false, widgetTitle: 'Sun & Moon Clock' }
      })
      await toolbarButton(wrapper, 'Download')!.trigger('click')
      await nextTick()
      expect(saveFile).toHaveBeenCalledTimes(1)
      const [blob, options] = saveFile.mock.calls[0] as unknown as [Blob, { suggestedName: string }]
      expect(options.suggestedName).toBe('sun-moon-clock.zip')
      // Read the archive back far enough to prove it holds the real files, under one folder.
      const text = new TextDecoder().decode(new Uint8Array(await blob.arrayBuffer()))
      for (const path of ['sun-moon-clock/index.js', 'sun-moon-clock/lib/format.js', 'sun-moon-clock/README.md']) {
        expect(text).toContain(path)
      }
      expect(text).toContain('export const fmt = 1')
    })

    it('downloads what is ON SCREEN — the unsaved draft, not the stored entry', async () => {
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'const DRAFTED = 9', activeVersion: multi, isModified: true, widgetTitle: 'w' }
      })
      await toolbarButton(wrapper, 'Download')!.trigger('click')
      await nextTick()
      const [blob] = saveFile.mock.calls[0] as unknown as [Blob]
      const text = new TextDecoder().decode(new Uint8Array(await blob.arrayBuffer()))
      expect(text).toContain('const DRAFTED = 9')
      expect(text).not.toContain('const a = 1')
    })

    it('says so when the download cannot be prepared', async () => {
      saveFile.mockResolvedValue('failed')
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'const a = 1', activeVersion, isModified: false }
      })
      await toolbarButton(wrapper, 'Download')!.trigger('click')
      await nextTick()
      expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }))
    })

    it('emits the picked files as TEXT — the host owns the merge and the commit', async () => {
      openFiles.mockResolvedValue([
        pickedFile('lib/color.js', 'export const red = 1'),
        pickedFile('guide.md', '# Guide')
      ])
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'const a = 1', activeVersion, isModified: false }
      })
      await toolbarButton(wrapper, 'Upload')!.trigger('click')
      await nextTick()
      expect(openFiles).toHaveBeenCalledWith(expect.objectContaining({ multiple: true }))
      expect(wrapper.emitted('upload')).toEqual([[[
        { name: 'lib/color.js', text: 'export const red = 1' },
        { name: 'guide.md', text: '# Guide' }
      ]]])
    })

    it('emits nothing when the picker is cancelled', async () => {
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'const a = 1', activeVersion, isModified: false }
      })
      await toolbarButton(wrapper, 'Upload')!.trigger('click')
      await nextTick()
      expect(wrapper.emitted('upload')).toBeFalsy()
    })

    it('hides upload on a compiled copy, but still allows download', async () => {
      // The store refuses these writes, so offering the button would do nothing silently.
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: 'const a = 1', activeVersion, isModified: false, readOnly: true }
      })
      expect(toolbarButton(wrapper, 'Upload')).toBeFalsy()
      expect(toolbarButton(wrapper, 'Download')).toBeTruthy()
    })

    it('disables upload while a build is streaming', async () => {
      const wrapper = await mountSuspended(CodeTab, {
        props: { modelValue: '', activeVersion, isModified: false, generating: true, streamedCode: 'x' }
      })
      expect(toolbarButton(wrapper, 'Upload')!.attributes('disabled')).toBeDefined()
    })
  })
})
