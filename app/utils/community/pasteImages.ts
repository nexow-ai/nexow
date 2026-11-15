// Pasting a picture into a text field: the shared reading of the clipboard.
//
// A screenshot, or "Copy image" from a page or an editor, puts an image file on the
// clipboard — and a text field ignores it, so the paste did nothing. Every chat input
// reads it through here so they all agree on WHEN a paste is a picture.
//
// Text wins. Copying a spreadsheet range, or a rich-text selection, puts a rendered
// PICTURE of it on the clipboard next to the text; taking the picture would swallow
// what the user meant to paste. Only a paste with no text in it is treated as an image.
import { clipboardImageFiles } from '~/utils/dashboard/mediaInput'

/** The images a paste event carries, or [] when it is (also) text or carries none. */
export function pastedImages(e: ClipboardEvent): File[] {
  const data = e.clipboardData
  if (!data) return []
  if (data.getData('text/plain').trim()) return []
  return clipboardImageFiles(data)
}

/** The same files as a FileList, for inputs whose handler takes the file picker's shape. */
export function fileListOf(files: File[]): FileList {
  const transfer = new DataTransfer()
  for (const file of files) transfer.items.add(file)
  return transfer.files
}
