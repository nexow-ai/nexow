// The Word file's save flow: the first Save of a session holds for "Save anyway" when the
// file has things the editor drops (here, a header), Keep editing leaves the edits in
// place, and Discard drops them.
import { describe, it, expect, vi } from 'vitest'
import { defineComponent, h, reactive, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { Editor } from '@tiptap/core'
import { Document, Header, Packer, Paragraph } from 'docx'
import mammoth from 'mammoth'
import WordFile from '~/components/files/WordFile.client.vue'
import type { FileExport } from '~/files/editor'
import type { AssetPointer } from '~/widgets/assets'
import { DOCX_MIME } from '~/files/docxConvert'

// Vitest resolves mammoth's Node build, which reads `{ buffer }`; the browser build the app
// ships (its package's "browser" field) reads the `{ arrayBuffer }` the component passes.
vi.mock('mammoth', async (importOriginal) => {
  const real = ((await importOriginal<{ default: typeof import('mammoth') }>()).default)
  type In = Parameters<typeof real.convertToHtml>[0]
  const toNode = (input: In) => ('arrayBuffer' in input ? { buffer: Buffer.from(input.arrayBuffer) } : input)
  const shim = { ...real, convertToHtml: (input: In, options?: Parameters<typeof real.convertToHtml>[1]) => real.convertToHtml(toNode(input), options) }
  return { default: shim, ...shim }
})

async function until(check: () => boolean, ms = 8000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
}

async function sampleDocx(): Promise<ArrayBuffer> {
  const doc = new Document({
    sections: [{
      headers: { default: new Header({ children: [new Paragraph('Letterhead')] }) },
      children: [new Paragraph('Hello world')]
    }]
  })
  return (await Packer.toBlob(doc)).arrayBuffer()
}

describe('WordFile', () => {
  it('asks once before simplifying, then saves a .docx', async () => {
    const bytes = await sampleDocx()
    const pointer: AssetPointer = {
      $asset: 1, name: 'a.docx', kind: 'word', mime: DOCX_MIME, size: bytes.byteLength, sha256: 'a'.repeat(64), ext: 'docx', owner: ''
    }
    const state = reactive({ editing: false })
    const held = ref<{ exportFile: () => Promise<FileExport | null> } | null>(null)
    const dirty: boolean[] = []
    const Host = defineComponent({
      render: () => h('div', { style: 'height: 600px' }, [h(WordFile, {
        ref: held,
        pointer,
        url: null,
        loadBytes: async () => bytes.slice(0),
        editing: state.editing,
        onDirty: (v: boolean) => dirty.push(v)
      })])
    })
    const wrapper = await mountSuspended(Host)

    state.editing = true
    await until(() => wrapper.find('.ProseMirror').exists())
    const pm = wrapper.find('.ProseMirror')
    expect(pm.text()).toContain('Hello world')
    const editor = (pm.element as HTMLElement & { editor?: Editor }).editor!

    // Nothing changed yet: nothing to save.
    expect(await held.value!.exportFile()).toBeNull()

    editor.chain().setTextSelection(1).insertContent('Edited ').run()
    await until(() => dirty.at(-1) === true)

    // First Save: held for the warning, which names what this file loses.
    let pending = held.value!.exportFile()
    await until(() => wrapper.text().includes('Save anyway'))
    expect(wrapper.text()).toContain('Headers and footers')
    await wrapper.findAll('button').find((b) => b.text() === 'Keep editing')!.trigger('click')
    await expect(pending).rejects.toThrow('Not saved')
    expect(pm.text()).toContain('Edited Hello world')

    pending = held.value!.exportFile()
    await until(() => wrapper.text().includes('Save anyway'))
    await wrapper.findAll('button').find((b) => b.text() === 'Save anyway')!.trigger('click')
    const out = await pending
    expect(out?.blob.type).toBe(DOCX_MIME)
    const text = (await mammoth.extractRawText({ buffer: Buffer.from(await out!.blob.arrayBuffer()) })).value
    expect(text).toContain('Edited Hello world')

    // Acknowledged for the rest of the session: no second question.
    const again = await held.value!.exportFile()
    expect(again?.blob).toBeTruthy()

    // Discard: back to the stored file, nothing dirty.
    state.editing = false
    await until(() => !wrapper.find('.ProseMirror').exists())
    expect(dirty.at(-1)).toBe(false)
  })
})
