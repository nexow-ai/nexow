// Deleting a sheet asks in the app (never a native window.confirm) and only then
// removes it.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import * as XLSX from 'xlsx'
import SheetFile from '~/components/files/SheetFile.client.vue'
import SheetTabs from '~/components/files/sheet/SheetTabs.vue'
import type { AssetPointer } from '~/widgets/assets'

function workbookBytes(): ArrayBuffer {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['a', 1]]), 'Sales')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['b', 2]]), 'Costs')
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
  return out
}

const pointer: AssetPointer = {
  $asset: 1,
  name: 'book.xlsx',
  kind: 'excel',
  mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  size: 10,
  sha256: 'c'.repeat(64),
  ext: 'xlsx',
  owner: ''
}

afterEach(() => vi.unstubAllGlobals())

describe('SheetFile · deleting a sheet', () => {
  it('removes it only after the in-app confirmation', async () => {
    const confirm = vi.fn()
    vi.stubGlobal('confirm', confirm)
    const wrapper = await mountSuspended(SheetFile, {
      props: { pointer, url: null, loadBytes: async () => workbookBytes(), editing: true, compact: false }
    })
    await vi.waitFor(() => expect(wrapper.findComponent(SheetTabs).exists()).toBe(true))
    const names = () => (wrapper.findComponent(SheetTabs).props('sheets') as { name: string }[]).map((s) => s.name)
    expect(names()).toEqual(['Sales', 'Costs'])

    wrapper.findComponent(SheetTabs).vm.$emit('remove', 1)
    await wrapper.vm.$nextTick()
    const dialog = wrapper.findComponent({ name: 'UiConfirmModal' })
    expect(dialog.props('open')).toBe(true)
    expect(dialog.props('description')).toContain('Costs')
    expect(names()).toEqual(['Sales', 'Costs'])

    dialog.vm.$emit('confirm')
    await vi.waitFor(() => expect(names()).toEqual(['Sales']))
    expect(confirm).not.toHaveBeenCalled()
  })

  it('keeps the sheet when the dialog is cancelled', async () => {
    const wrapper = await mountSuspended(SheetFile, {
      props: { pointer, url: null, loadBytes: async () => workbookBytes(), editing: true, compact: false }
    })
    await vi.waitFor(() => expect(wrapper.findComponent(SheetTabs).exists()).toBe(true))
    wrapper.findComponent(SheetTabs).vm.$emit('remove', 0)
    await wrapper.vm.$nextTick()
    wrapper.findComponent({ name: 'UiConfirmModal' }).vm.$emit('update:open', false)
    await wrapper.vm.$nextTick()
    expect(wrapper.findComponent({ name: 'UiConfirmModal' }).props('open')).toBe(false)
    expect((wrapper.findComponent(SheetTabs).props('sheets') as unknown[]).length).toBe(2)
  })
})
