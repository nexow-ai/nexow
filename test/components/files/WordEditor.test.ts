// The Word editor mounted for real (Nuxt UI's UEditor + the Word table nodes): it shows
// mammoth-style HTML with its tables and inline images, reports an edit as dirty, clears
// it when the edit is undone, and hands back the JSON Save converts.
import { describe, it, expect } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { Editor } from '@tiptap/core'
import WordEditor from '~/components/files/word/WordEditor.vue'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAEklEQVR4nGP4z8DwHwyBNMN/AE5ZBfu7sAEJAAAAAElFTkSuQmCC'
const HTML = `<h1>Title</h1><p>Body <strong>bold</strong></p><table><thead><tr><th><p>H</p></th></tr></thead><tbody><tr><td><p>cell</p></td></tr></tbody></table><p><img alt="dot" src="${PNG}" /></p>`

async function until(check: () => boolean, ms = 4000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
}

describe('WordEditor', () => {
  it('loads the document, tracks dirty against it, and exposes its JSON', async () => {
    // Held through a template ref, as WordFile holds it.
    const held = ref<{ getJSON: () => { content?: { type: string }[] } | null } | null>(null)
    const dirty: boolean[] = []
    const Host = defineComponent({
      render: () => h(WordEditor, { ref: held, html: HTML, onDirty: (v: boolean) => dirty.push(v) })
    })
    const wrapper = await mountSuspended(Host)
    await until(() => wrapper.find('.ProseMirror').exists())

    const pm = wrapper.find('.ProseMirror')
    expect(pm.find('h1').text()).toBe('Title')
    expect(pm.find('table th').text()).toBe('H')
    expect(pm.find('img').attributes('src')).toBe(PNG)
    // The Word toolbar, labelled for screen readers.
    expect(wrapper.find('[aria-label="Bold"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="Table"]').exists()).toBe(true)

    const editor = (pm.element as HTMLElement & { editor?: Editor }).editor!
    expect(editor).toBeTruthy()
    editor.chain().setTextSelection(3).insertContent('X').run()
    await until(() => dirty.length > 0)
    expect(dirty.at(-1)).toBe(true)

    editor.commands.undo()
    await until(() => dirty.at(-1) === false)

    const json = held.value!.getJSON()!
    expect(json.content?.map((n) => n.type)).toEqual(['heading', 'paragraph', 'table', 'paragraph'])
    expect(JSON.stringify(json)).toContain('"type":"image"')
  })
})
