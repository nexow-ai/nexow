// Leaving edit mode: a clean edit just closes; unsaved changes go only after the
// in-app confirmation (never a native window.confirm).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import FileViewer from '~/components/files/FileViewer.vue'
import type { AssetPointer } from '~/widgets/assets'

vi.mock('~/widgets/assetStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/widgets/assetStore')>()),
  assetUrl: vi.fn(async () => 'blob:image')
}))

const pointer: AssetPointer = {
  $asset: 1, name: 'chart.png', kind: 'image', mime: 'image/png', size: 10, sha256: 'b'.repeat(64), ext: 'png', owner: ''
}
const ImageFile = { name: 'ImageFileStub', emits: ['dirty', 'error'], template: '<div class="image-stub" />' }

async function mount() {
  const wrapper = await mountSuspended(FileViewer, {
    props: { pointer, path: 'assets/chart.png', canEdit: true, startEditing: true, commit: vi.fn(async () => null) },
    global: { stubs: { LazyFilesImageFile: ImageFile, FilesImageFile: ImageFile } }
  })
  await vi.waitFor(() => expect(wrapper.find('.image-stub').exists()).toBe(true))
  return wrapper
}
const discardButton = (wrapper: Awaited<ReturnType<typeof mount>>) =>
  wrapper.findAll('button').find((b) => b.text() === 'Discard')!

afterEach(() => vi.unstubAllGlobals())

describe('FileViewer discard', () => {
  it('closes a clean edit straight away', async () => {
    const wrapper = await mount()
    await discardButton(wrapper).trigger('click')
    expect(wrapper.emitted('update:editing')!.at(-1)).toEqual([false])
    expect(wrapper.findComponent({ name: 'UiConfirmModal' }).props('open')).toBe(false)
  })

  it('asks before dropping unsaved changes, in the app', async () => {
    const confirm = vi.fn()
    vi.stubGlobal('confirm', confirm)
    const wrapper = await mount()
    wrapper.findComponent({ name: 'ImageFileStub' }).vm.$emit('dirty', true)
    await nextTick()
    await discardButton(wrapper).trigger('click')
    const dialog = wrapper.findComponent({ name: 'UiConfirmModal' })
    expect(dialog.props('open')).toBe(true)
    expect(dialog.props('title')).toContain('chart.png')
    expect(wrapper.emitted('update:editing')!.at(-1)).toEqual([true])
    dialog.vm.$emit('confirm')
    await nextTick()
    expect(wrapper.emitted('update:editing')!.at(-1)).toEqual([false])
    expect(confirm).not.toHaveBeenCalled()
  })
})
