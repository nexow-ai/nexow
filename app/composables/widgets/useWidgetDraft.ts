// The unsent composer text for ONE widget, as shared + durable state.
//
// It used to be a plain `ref('')` inside PromptChat, which meant it lived and died with that
// component. Two everyday actions threw the user's typing away:
//   * toggling to the running-widget view — the panel is rendered with v-if, so it unmounts;
//   * reloading, or the box remounting for any reason (screen switch, workspace switch).
//
// "Persistence begins at the first chat input" has to include the input ITSELF, not only the
// turns that were sent — otherwise the very first thing a user does with a widget is the one
// thing the app doesn't keep.
//
// Two layers, for two different failure modes:
//   * shared per-widget useState — survives unmount/remount within the session, instantly;
//   * a debounced write onto the widget HEAD — survives reload, and (being a replicated doc)
//     follows the account to another device.
//
// The head is small since the doc split, so persisting a draft costs one tiny row rather than
// re-uploading the widget's code history.

import { getWidgetRecord, setWidgetDraft } from '~/widgets/db'

/** How long to wait after the last keystroke before writing. Long enough that ordinary typing
 *  produces one write per pause rather than one per character; short enough that a reload a
 *  moment after typing still finds the text. */
const PERSIST_DEBOUNCE_MS = 700

const _timers = new Map<string, ReturnType<typeof setTimeout>>()
/** Widgets whose stored draft has already been read, so remounting doesn't re-read (and,
 *  worse, doesn't clobber text the user has typed since). */
const _hydrated = new Set<string>()

export function useWidgetDraft(widgetId: () => string) {
  const id = widgetId()
  const draft = useState<string>(`nexow-widget-draft-${id}`, () => '')

  function schedulePersist(text: string): void {
    const existing = _timers.get(id)
    if (existing) clearTimeout(existing)
    _timers.set(
      id,
      setTimeout(() => {
        _timers.delete(id)
        void setWidgetDraft(id, text).catch(() => {
          // A draft is a convenience, never worth surfacing a storage error for; the in-memory
          // copy still holds what the user typed for the rest of the session.
        })
      }, PERSIST_DEBOUNCE_MS)
    )
  }

  /** Record what the user has typed. Debounced to disk, immediate in memory. */
  function set(text: string): void {
    draft.value = text
    schedulePersist(text)
  }

  /**
   * Load the stored draft, once per widget per session.
   *
   * Skipped when something is already typed: a late-arriving read must never overwrite live
   * input. This is the same rule the thread reconcile follows — whoever is actively editing
   * wins over the store.
   */
  async function hydrate(): Promise<void> {
    if (_hydrated.has(id)) return
    _hydrated.add(id)
    if (draft.value) return
    try {
      const stored = (await getWidgetRecord(id))?.draft
      if (stored && !draft.value) draft.value = stored
    } catch {
      /* nothing typed yet is the right fallback */
    }
  }

  /** The turn has been sent (or the thread reset) — drop the draft, including on disk, and
   *  cancel any pending write so it can't resurrect the text a moment later. */
  function clear(): void {
    const pending = _timers.get(id)
    if (pending) {
      clearTimeout(pending)
      _timers.delete(id)
    }
    draft.value = ''
    void setWidgetDraft(id, '').catch(() => {})
  }

  return { draft, set, hydrate, clear }
}

/** Forget a removed widget's draft state (mirrors clearWidgetGeneration). */
export function clearWidgetDraft(widgetId: string): void {
  const pending = _timers.get(widgetId)
  if (pending) {
    clearTimeout(pending)
    _timers.delete(widgetId)
  }
  _hydrated.delete(widgetId)
  useState<string>(`nexow-widget-draft-${widgetId}`, () => '').value = ''
}

/** Test hook: drop the module-level bookkeeping between cases. */
export function __resetWidgetDrafts(): void {
  for (const t of _timers.values()) clearTimeout(t)
  _timers.clear()
  _hydrated.clear()
}
