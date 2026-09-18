// @vitest-environment nuxt
//
// Two code paths for one caller: a real File System Access dialog on desktop
// Chromium, an anchor download / <input type=file> everywhere else. The tests are
// about the seams between them, because that is where the user-visible mistakes
// live:
//
//  - a CANCELLED save dialog must return 'cancelled' and must NOT fall through to
//    the download fallback. That is the comment in the source, and getting it
//    wrong means "I changed my mind" silently drops a file in ~/Downloads;
//  - a cancelled OPEN dialog is [] and likewise no <input> may pop up behind it;
//  - a picker that throws for any OTHER reason (Chromium throws SecurityError
//    outside a trusted gesture) DOES fall through, because an <input> still works
//    there — the opposite decision to the one above, from the same catch block;
//  - the outcome word is a claim about what happened: 'saved' and 'downloaded'
//    are different sentences in the UI;
//  - the <input> fallback resolves on a cancel that fires no event at all, via the
//    focus fallback — without it the returned promise never settles.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { useFilePicker } from '~/composables/native/useFilePicker'
import { useNativeCapabilities } from '~/composables/native/useNativeCapabilities'

type Api = ReturnType<typeof useFilePicker>

/** Track what we bolt onto the happy-dom globals so each test can undo it. */
const added: { target: Record<string, unknown>, key: string }[] = []

function stub(target: object, key: string, value: unknown) {
  added.push({ target: target as Record<string, unknown>, key })
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
}

// --- the fake File System Access API --------------------------------------

const write = vi.fn(async (_data: Blob) => {})
const close = vi.fn(async () => {})
const createWritable = vi.fn(async () => ({ write, close }))
const saveHandle = { createWritable } as unknown as FileSystemFileHandle

const showSaveFilePicker = vi.fn(async (_options?: SaveFilePickerOptions) => saveHandle)
const showOpenFilePicker = vi.fn(async (_options?: OpenFilePickerOptions): Promise<FileSystemFileHandle[]> => [])

function withNativePickers() {
  stub(window, 'showSaveFilePicker', showSaveFilePicker)
  stub(window, 'showOpenFilePicker', showOpenFilePicker)
}

function handleFor(file: File): FileSystemFileHandle {
  return { getFile: async () => file } as unknown as FileSystemFileHandle
}

// --- what the fallbacks touch ---------------------------------------------

/** Every element the composable built for a fallback path, in order — the anchor
 *  for a download, the <input type=file> for an open. */
const created: HTMLElement[] = []
const realCreateElement = document.createElement.bind(document)
/** Neutralised: a real anchor click would navigate happy-dom to the blob URL. */
let clickSpy = vi.fn()

const SAVE = { suggestedName: 'nexow-backup.json', mimeType: 'application/json', extensions: ['.json'] }
const OPEN = { mimeType: 'application/json', extensions: ['.json'] }

async function withPicker(): Promise<Api> {
  let api!: Api
  await mountSuspended(defineComponent({
    setup() {
      useNativeCapabilities().refresh()
      api = useFilePicker()
      return () => null
    }
  }))
  return api
}

/** The <input> the fallback just created. */
function lastInput(): HTMLInputElement {
  const input = created.at(-1)
  if (!input || input.tagName !== 'INPUT') throw new Error('the <input> fallback did not run')
  return input as HTMLInputElement
}

function setFiles(input: HTMLInputElement, files: File[]) {
  ;(input as unknown as { files: File[] }).files = files
}

beforeEach(() => {
  created.length = 0
  write.mockClear()
  close.mockClear()
  createWritable.mockClear()
  showSaveFilePicker.mockReset()
  showSaveFilePicker.mockResolvedValue(saveHandle)
  showOpenFilePicker.mockReset()
  showOpenFilePicker.mockResolvedValue([])
  clickSpy = vi.fn()
  vi.spyOn(HTMLElement.prototype, 'click').mockImplementation(() => { clickSpy() })
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    const el = realCreateElement(tag)
    if (tag === 'a' || tag === 'input') created.push(el)
    return el
  }) as unknown as typeof document.createElement)
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:nexow/1')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  while (added.length) {
    const { target, key } = added.pop()!
    delete target[key]
  }
})

describe('capability gate', () => {
  it('is off in a browser with no save picker — Safari, Firefox, Chrome Android', async () => {
    const { nativeFilesSupported } = await withPicker()
    expect(nativeFilesSupported.value).toBe(false)
  })

  it('is on once showSaveFilePicker exists', async () => {
    withNativePickers()
    const { nativeFilesSupported } = await withPicker()
    expect(nativeFilesSupported.value).toBe(true)
  })
})

describe('saveFile through a real Save dialog', () => {
  beforeEach(withNativePickers)

  it('writes the contents and reports that it was saved', async () => {
    const { saveFile } = await withPicker()
    await expect(saveFile('{"a":1}', { ...SAVE, pickerId: 'backups' })).resolves.toBe('saved')

    expect(showSaveFilePicker.mock.calls[0]![0]).toEqual({
      suggestedName: 'nexow-backup.json',
      id: 'backups',
      types: [{ accept: { 'application/json': ['.json'] } }]
    })
    const written = write.mock.calls[0]![0]
    expect(written.type).toBe('application/json')
    await expect(written.text()).resolves.toBe('{"a":1}')
    // Without close() the file is left truncated on disk.
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('passes a Blob straight through instead of re-wrapping it', async () => {
    const blob = new Blob(['zipped'], { type: 'application/zip' })
    const { saveFile } = await withPicker()
    await saveFile(blob, { ...SAVE, mimeType: 'application/zip', extensions: ['.zip'] })
    expect(write).toHaveBeenCalledWith(blob)
  })

  it('treats a closed dialog as cancelled and does NOT download instead', async () => {
    // The whole point of the AbortError branch: changing your mind must not
    // produce a surprise file in ~/Downloads.
    showSaveFilePicker.mockRejectedValueOnce(new DOMException('cancelled', 'AbortError'))
    const { saveFile } = await withPicker()

    await expect(saveFile('{}', SAVE)).resolves.toBe('cancelled')
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(created).toHaveLength(0)
    expect(clickSpy).not.toHaveBeenCalled()
  })

  it('reports failure when the write itself blows up', async () => {
    write.mockRejectedValueOnce(new DOMException('quota', 'QuotaExceededError'))
    const { saveFile } = await withPicker()
    await expect(saveFile('{}', SAVE)).resolves.toBe('failed')
    expect(created).toHaveLength(0)
  })
})

describe('saveFile through the download fallback', () => {
  it('downloads under the suggested name and reports that word, not "saved"', async () => {
    const { saveFile } = await withPicker()
    await expect(saveFile('{"a":1}', SAVE)).resolves.toBe('downloaded')

    const anchor = created[0]
    expect(anchor?.tagName).toBe('A')
    expect(anchor?.getAttribute('href')).toBe('blob:nexow/1')
    expect(anchor?.getAttribute('download')).toBe('nexow-backup.json')
    expect(clickSpy).toHaveBeenCalledTimes(1)
  })

  it('revokes the object URL a turn later, not immediately', async () => {
    // Revoking in the same tick cancels the download on some engines.
    const { saveFile } = await withPicker()
    await saveFile('{}', SAVE)
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()

    await new Promise(resolve => setTimeout(resolve, 5))
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:nexow/1')
  })

  it('reports failure when the blob URL cannot be minted', async () => {
    vi.mocked(URL.createObjectURL).mockImplementationOnce(() => { throw new Error('blocked') })
    const { saveFile } = await withPicker()
    await expect(saveFile('{}', SAVE)).resolves.toBe('failed')
  })
})

describe('openFiles through a real Open dialog', () => {
  beforeEach(withNativePickers)

  it('returns the chosen files and forwards the picker options', async () => {
    const file = new File(['{}'], 'board.json', { type: 'application/json' })
    showOpenFilePicker.mockResolvedValueOnce([handleFor(file)])
    const { openFiles } = await withPicker()

    await expect(openFiles({ ...OPEN, multiple: true, pickerId: 'boards' })).resolves.toEqual([file])
    expect(showOpenFilePicker.mock.calls[0]![0]).toEqual({
      multiple: true,
      id: 'boards',
      types: [{ accept: { 'application/json': ['.json'] } }]
    })
  })

  it('defaults to a single file', async () => {
    const { openFiles } = await withPicker()
    await openFiles(OPEN)
    expect(showOpenFilePicker.mock.calls[0]![0]?.multiple).toBe(false)
  })

  it('treats a closed dialog as an empty choice without opening an <input> behind it', async () => {
    showOpenFilePicker.mockRejectedValueOnce(new DOMException('cancelled', 'AbortError'))
    const { openFiles } = await withPicker()

    await expect(openFiles(OPEN)).resolves.toEqual([])
    expect(created).toHaveLength(0)
  })

  it('falls back to an <input> when the picker is refused outside a gesture', async () => {
    // SecurityError is not the user cancelling — an <input> still works there, so
    // this branch must NOT resolve empty like AbortError does.
    showOpenFilePicker.mockRejectedValueOnce(new DOMException('not a gesture', 'SecurityError'))
    const file = new File(['{}'], 'board.json', { type: 'application/json' })
    const { openFiles } = await withPicker()

    const pending = openFiles(OPEN)
    // The <input> only exists once the rejected picker has been caught.
    await flushPromises()
    const input = lastInput()
    setFiles(input, [file])
    input.dispatchEvent(new Event('change'))

    await expect(pending).resolves.toEqual([file])
  })
})

describe('openFiles through the <input> fallback', () => {
  it('configures the input from the requested extensions', async () => {
    const { openFiles } = await withPicker()
    const pending = openFiles({ ...OPEN, extensions: ['.json', '.txt'], multiple: true })

    const input = lastInput()
    expect(input.type).toBe('file')
    expect(input.accept).toBe('.json,.txt')
    expect(input.multiple).toBe(true)

    input.dispatchEvent(new Event('change'))
    await expect(pending).resolves.toEqual([])
  })

  it('resolves with what the user chose', async () => {
    const a = new File(['1'], 'a.json', { type: 'application/json' })
    const b = new File(['2'], 'b.json', { type: 'application/json' })
    const { openFiles } = await withPicker()

    const pending = openFiles({ ...OPEN, multiple: true })
    const input = lastInput()
    setFiles(input, [a, b])
    input.dispatchEvent(new Event('change'))

    await expect(pending).resolves.toEqual([a, b])
  })

  it('settles on a cancel that fires no change event at all', async () => {
    // Most engines fire NOTHING when an <input type=file> is dismissed; without
    // the window-focus fallback this promise would hang forever and the caller's
    // spinner with it.
    const { openFiles } = await withPicker()
    const pending = openFiles(OPEN)
    lastInput()

    window.dispatchEvent(new Event('focus'))
    await expect(pending).resolves.toEqual([])
  }, 5_000)
})

// A picker that yields no file is three different events wearing one face. Collapsing
// them into `[]` is what turned "the browser blocked the dialog" into a menu item that
// did nothing, said nothing and never finished.
describe('openFilesDetailed — why there is no file', () => {
  it('separates a real pick from a cancelled dialog', async () => {
    const file = new File(['{}'], 'a.json', { type: 'application/json' })
    withNativePickers()
    const { openFilesDetailed } = await withPicker()

    showOpenFilePicker.mockResolvedValueOnce([handleFor(file)])
    await expect(openFilesDetailed(OPEN)).resolves.toEqual({ files: [file], outcome: 'picked' })

    showOpenFilePicker.mockRejectedValueOnce(new DOMException('no', 'AbortError'))
    await expect(openFilesDetailed(OPEN)).resolves.toEqual({ files: [], outcome: 'cancelled' })
  })

  it('reports FAILED when the dialog could not be opened, instead of never settling', async () => {
    // The path that produced the bug: the native picker rejects with something that is
    // not a cancel, the fallback runs one await later — and by then the click that
    // authorised it has been spent, so the browser ignores the <input>. Nothing is
    // clicked, so no `change`, no `cancel` and no `focus` will ever arrive.
    stub(navigator, 'userActivation', { isActive: false, hasBeenActive: true })
    withNativePickers()
    showOpenFilePicker.mockRejectedValueOnce(new DOMException('gesture', 'SecurityError'))
    const { openFilesDetailed } = await withPicker()

    await expect(openFilesDetailed(OPEN)).resolves.toEqual({ files: [], outcome: 'failed' })
    // …and it did not leave an orphan <input> behind in the document either.
    expect(created.filter((el) => el.tagName === 'INPUT' && el.isConnected)).toEqual([])
  })

  it('still opens the <input> while the click that authorised it is live', async () => {
    stub(navigator, 'userActivation', { isActive: true, hasBeenActive: true })
    const file = new File(['{}'], 'a.json', { type: 'application/json' })
    const { openFilesDetailed } = await withPicker()

    const pending = openFilesDetailed(OPEN)
    const input = lastInput()
    setFiles(input, [file])
    input.dispatchEvent(new Event('change'))

    await expect(pending).resolves.toEqual({ files: [file], outcome: 'picked' })
    expect(input.isConnected).toBe(false)
  })

  it('takes the `cancel` event as the answer where the engine fires one', async () => {
    const { openFilesDetailed } = await withPicker()
    const pending = openFilesDetailed(OPEN)
    lastInput().dispatchEvent(new Event('cancel'))
    await expect(pending).resolves.toEqual({ files: [], outcome: 'cancelled' })
  }, 5_000)

  it('keeps openFiles a plain File[] for the callers that only want the files', async () => {
    const file = new File(['{}'], 'a.json', { type: 'application/json' })
    withNativePickers()
    showOpenFilePicker.mockResolvedValueOnce([handleFor(file)])
    const { openFiles } = await withPicker()
    await expect(openFiles(OPEN)).resolves.toEqual([file])
  })
})
