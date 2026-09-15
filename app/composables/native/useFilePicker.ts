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

/**
 * Why an open-dialog produced no file.
 *
 * `openFiles` collapses all three into `[]`, which is right for a caller that only wants
 * the files — and wrong for one that has to SAY something, because "you changed your
 * mind" and "the dialog never opened" are not the same sentence. A caller that shows a
 * toast uses `openFilesDetailed` instead.
 */
export type OpenOutcome = 'picked' | 'cancelled' | 'failed'

export interface OpenFilesResult {
  files: File[]
  outcome: OpenOutcome
}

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

  /**
   * The classic `<input type=file>` dialog — the fallback, and on most engines the only
   * path there is.
   *
   * Every branch settles. That is not a nicety: a file chooser only opens with transient
   * user activation, and a click the browser IGNORES fires no `change`, no `cancel` and
   * no `focus` — so a promise waiting for one of those waits forever, and the feature
   * that called it does nothing, says nothing, and never finishes. That is how a failed
   * picker becomes "I clicked it and nothing happened".
   */
  function openWithInput(options: OpenFileOptions): Promise<OpenFilesResult> {
    return new Promise<OpenFilesResult>((resolve) => {
      // Checked BEFORE the click, because afterwards there is nothing to observe. The
      // usual way to arrive here without activation is the native picker having just
      // rejected: that await is what spends it.
      if (navigator.userActivation && !navigator.userActivation.isActive) {
        resolve({ files: [], outcome: 'failed' })
        return
      }

      const input = document.createElement('input')
      input.type = 'file'
      input.accept = options.extensions.join(',')
      if (options.multiple) input.multiple = true
      // Off-screen rather than detached: Safari has historically refused to open the
      // chooser for an input that is not in the document.
      input.style.cssText = 'position:fixed;left:-9999px;width:1px;height:1px;opacity:0'
      document.body.appendChild(input)

      let settled = false
      const settle = (result: OpenFilesResult) => {
        if (settled) return
        settled = true
        window.removeEventListener('focus', onFocus)
        input.remove()
        resolve(result)
      }
      const picked = (): OpenFilesResult => {
        const files = input.files ? [...input.files] : []
        return files.length ? { files, outcome: 'picked' } : { files: [], outcome: 'cancelled' }
      }
      function onFocus() {
        // The window comes back when the dialog closes — either way. A short grace
        // period lets `change` win, since it carries the files.
        setTimeout(() => settle(picked()), 400)
      }

      input.addEventListener('change', () => settle(picked()), { once: true })
      // Chrome 113+ / Firefox 109+ fire this on a dismissed dialog, which is both faster
      // and more certain than inferring it from focus.
      input.addEventListener('cancel', () => settle({ files: [], outcome: 'cancelled' }), { once: true })
      window.addEventListener('focus', onFocus, { once: true })
      input.click()
    })
  }

  /**
   * Let the user choose a file to read, reporting WHY when there is none.
   *
   * The native picker is tried first where it exists; a cancel there is a cancel and
   * stops, while any other rejection falls through to the `<input>` (some Chromium
   * builds throw SecurityError for the picker outside a trusted gesture, and an input
   * still works there — when activation survives, which openWithInput checks).
   */
  async function openFilesDetailed(options: OpenFileOptions): Promise<OpenFilesResult> {
    if (!import.meta.client) return { files: [], outcome: 'failed' }

    if (nativeFilesSupported.value && window.showOpenFilePicker) {
      try {
        const handles = await window.showOpenFilePicker({
          multiple: options.multiple ?? false,
          id: options.pickerId,
          types: [{ accept: { [options.mimeType]: options.extensions } }]
        })
        const files = await Promise.all(handles.map(h => h.getFile()))
        return files.length ? { files, outcome: 'picked' } : { files: [], outcome: 'cancelled' }
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return { files: [], outcome: 'cancelled' }
        // Fall through to the input fallback.
      }
    }

    return openWithInput(options)
  }

  /** Let the user choose a file to read. Returns [] when they cancel — or when the
   *  dialog could not be opened at all; use openFilesDetailed to tell those apart. */
  async function openFiles(options: OpenFileOptions): Promise<File[]> {
    return (await openFilesDetailed(options)).files
  }

  return { nativeFilesSupported, saveFile, openFiles, openFilesDetailed }
}
