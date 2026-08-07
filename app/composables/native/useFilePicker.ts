// Saving and opening real files, through the File System Access API where it
// exists and the classic anchor-download / <input type=file> where it doesn't.
//
// Support is desktop-Chromium-only (Safari and Firefox have neither picker;
// Chrome Android has the API surface but no directory/save picker). So this is
// pure progressive enhancement, and the difference is worth having:
//
//   without — every export lands in ~/Downloads as nexow-backup-2026-07-29.json,
//             then nexow-backup-2026-07-29 (1).json, and the user manages the mess
//   with    — a real Save dialog, a chosen folder, and overwriting last week's
//             backup in place
//
// The fallback is never worse than what the app did before, and callers write one
// code path.

export interface SaveFileOptions {
  /** Default name in the dialog, and the filename for the download fallback. */
  suggestedName: string
  /** MIME type, e.g. 'application/json'. */
  mimeType: string
  /** Extensions for the picker's type filter, e.g. ['.json']. */
  extensions: string[]
  /** Remembers a per-purpose directory between calls (Chromium). */
  pickerId?: string
}

export interface OpenFileOptions {
  mimeType: string
  extensions: string[]
  multiple?: boolean
  pickerId?: string
}

export type SaveOutcome = 'saved' | 'downloaded' | 'cancelled' | 'failed'

export function useFilePicker() {
  const { isSupported } = useNativeCapabilities()

  const nativeFilesSupported = computed(() => isSupported('fileSystem'))

  /**
   * Write `contents` to a file the user chooses. Returns which path was taken so
   * the caller can word its confirmation honestly — "Saved" and "Downloaded"
   * are different claims, and a cancelled dialog is neither.
   */
  async function saveFile(contents: string | Blob, options: SaveFileOptions): Promise<SaveOutcome> {
    if (!import.meta.client) return 'failed'
    const blob = typeof contents === 'string' ? new Blob([contents], { type: options.mimeType }) : contents

    if (nativeFilesSupported.value) {
      try {
        const handle = await window.showSaveFilePicker!({
          suggestedName: options.suggestedName,
          id: options.pickerId,
          types: [{ accept: { [options.mimeType]: options.extensions } }]
        })
        const writable = await handle.createWritable()
        await writable.write(blob)
        await writable.close()
        return 'saved'
      } catch (e) {
        // AbortError is the user closing the dialog — an outcome, not a failure,
        // and it must NOT fall through to a surprise download.
        if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled'
        return 'failed'
      }
    }

    try {
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = options.suggestedName
      a.click()
      // Revoking immediately can cancel the download on some engines; one turn
      // of the event loop is enough for the click to be consumed.
      setTimeout(() => URL.revokeObjectURL(url), 0)
      return 'downloaded'
    } catch {
      return 'failed'
    }
  }

  /** Let the user choose a file to read. Returns [] when they cancel. */
  async function openFiles(options: OpenFileOptions): Promise<File[]> {
    if (!import.meta.client) return []

    if (nativeFilesSupported.value && window.showOpenFilePicker) {
      try {
        const handles = await window.showOpenFilePicker({
          multiple: options.multiple ?? false,
          id: options.pickerId,
          types: [{ accept: { [options.mimeType]: options.extensions } }]
        })
        return await Promise.all(handles.map(h => h.getFile()))
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return []
        // Fall through to the input fallback: some Chromium builds throw
        // SecurityError for the picker outside a trusted gesture, and an <input>
        // still works there.
      }
    }

    return new Promise<File[]>((resolve) => {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = options.extensions.join(',')
      if (options.multiple) input.multiple = true
      // A cancelled <input> fires nothing at all on most engines, so this promise
      // would hang forever without the focus fallback below.
      input.addEventListener('change', () => resolve(input.files ? [...input.files] : []), { once: true })
      window.addEventListener('focus', () => {
        setTimeout(() => resolve(input.files ? [...input.files] : []), 400)
      }, { once: true })
      input.click()
    })
  }

  return { nativeFilesSupported, saveFile, openFiles }
}
