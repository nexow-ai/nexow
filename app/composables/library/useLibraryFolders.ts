// The Library's folders: the owner's own way of filing saved widgets ("Trabajo", "Ocio"…),
// Gmail-label style — an entry may sit in several, and deleting a folder never deletes a
// widget. The folder LIST is a durable settings key (it syncs to the owner's other devices,
// see SETTINGS_DOC_KEYS); which entries sit in a folder lives on the entries themselves
// (LibraryEntry.folderIds), so it travels with the widget.

import { usePersistedJsonState } from '~/composables/ui-chrome/usePersistedState'
import { FOLDER_COLORS, isLibraryFolderList, type LibraryFolder } from '~/widgets/libraryOrganisation'

export const LIBRARY_FOLDERS_KEY = 'nexow-library-folders'

export function useLibraryFolders() {
  const folders = usePersistedJsonState<LibraryFolder[]>(LIBRARY_FOLDERS_KEY, () => [], isLibraryFolderList)
  const { forgetFolder } = useWidgetLibrary()

  function newFolderId(): string {
    return typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2, 11)
  }

  /** Create a folder (or return the one already called that). */
  function createFolder(name: string): LibraryFolder | null {
    const clean = name.trim().slice(0, 40)
    if (!clean) return null
    const existing = folders.value.find((f) => f.name.toLowerCase() === clean.toLowerCase())
    if (existing) return existing
    const folder: LibraryFolder = { id: newFolderId(), name: clean, color: folders.value.length % FOLDER_COLORS.length }
    folders.value = [...folders.value, folder]
    return folder
  }

  function renameFolder(id: string, name: string) {
    const clean = name.trim().slice(0, 40)
    if (!clean) return
    folders.value = folders.value.map((f) => (f.id === id ? { ...f, name: clean } : f))
  }

  /** Remove the folder and take it off every entry. The widgets themselves stay. */
  async function deleteFolder(id: string) {
    folders.value = folders.value.filter((f) => f.id !== id)
    await forgetFolder(id)
  }

  function colorClass(folder: LibraryFolder): string {
    return FOLDER_COLORS[folder.color % FOLDER_COLORS.length]!
  }

  return { folders, createFolder, renameFolder, deleteFolder, colorClass }
}
