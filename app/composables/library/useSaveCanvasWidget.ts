import { notify } from '~/utils/notify'
import { usePersistedStringState } from '~/composables/ui-chrome/usePersistedState'
import type { LibraryView } from '~/widgets/libraryOrganisation'

/**
 * "Guardar en la biblioteca" for a widget that is ON the canvas — from its card in the
 * On canvas tab or from its own header menu. One place for both, so the two doors save
 * the same thing and say the same thing: a saved card (see useWidgetLibrary's
 * saveCanvasWidget), a toast naming it, and a button that opens the Library on its
 * Saved view, where the card now is.
 */
export function useSaveCanvasWidget() {
  const { t } = useI18n({ useScope: 'global' })
  const { saveCanvasWidget, openLibraryTab } = useWidgetLibrary()
  const libraryView = usePersistedStringState<LibraryView>('nexow-library-view', 'all')
  // Shared, so a second click — from either door — waits for the save in flight.
  const savingWidgetId = useState<string | null>('nexow-saving-canvas-widget', () => null)

  function showSaved() {
    libraryView.value = 'saved'
    openLibraryTab('library')
  }

  async function saveToLibrary(widgetId: string, title: string): Promise<boolean> {
    if (savingWidgetId.value) return false
    savingWidgetId.value = widgetId
    try {
      const result = await saveCanvasWidget(widgetId, title)
      if (!result) {
        notify({ level: 'warn', title: t('library.saveFromCanvas.nothing'), force: true })
        return false
      }
      notify({
        level: 'success',
        title: result.alreadySaved
          ? t('library.saveFromCanvas.already', { title: result.entry.title })
          : t('library.org.versionSaved', { title: result.entry.title }),
        actions: [{ label: t('library.saveFromCanvas.open'), onClick: showSaved }],
        force: true
      })
      return true
    } catch {
      notify({ level: 'error', title: t('library.saveFromCanvas.failed'), force: true })
      return false
    } finally {
      savingWidgetId.value = null
    }
  }

  return { saveToLibrary, savingWidgetId: readonly(savingWidgetId) }
}
