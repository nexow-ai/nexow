// The contract between FileViewer.vue and the per-format viewers/editors under
// app/components/files/ (ImageFile, VideoFile, AudioFile, PdfFile, WordFile, SheetFile).
//
// FileViewer owns everything the formats share — the toolbar (Edit / Save / Discard /
// Download / Fullscreen), loading the bytes, storing an edit (putAsset) and committing it
// as a version (the `commit` callback its host passes). A format component only knows how
// to SHOW its bytes and, while `editing`, how to change them and hand back the result.
//
// Each format component:
//   props  FileFormatProps
//   emits  dirty(boolean)   — whether there is an unsaved change (enables Save)
//          error(string)    — a user-facing problem (bad file, unsupported feature)
//   expose FileFormatExpose — exportFile(), called by Save
//
// Bytes are handed over through `loadBytes()` rather than as a prop so a video or an image
// can stream from `url` and never download whole unless it is edited.

import type { AssetPointer } from '~/widgets/assets'

export interface FileFormatProps {
  pointer: AssetPointer
  /** A URL the HOST page can load the file from (signed, public or blob:), or null. */
  url: string | null
  /** The file's bytes (cached; each call returns a fresh copy). */
  loadBytes: () => Promise<ArrayBuffer>
  /** Edit mode. Off: a read-only viewer. */
  editing: boolean
  /** Tight chrome (the file is shown inside a widget box, not a full-screen modal). */
  compact?: boolean
}

/** What Save stores. */
export interface FileExport {
  blob: Blob
  /** The stored extension when the save changes format (.mov → mp4, .xls → xlsx).
   *  Omitted: the pointer's own extension. */
  ext?: string
  /** A video's poster frame, as a JPEG. `null` clears it; omitted keeps the current one. */
  poster?: Blob | null
}

export interface FileFormatExpose {
  /** The edited file, or null when there is nothing to save. May throw a user-facing Error. */
  exportFile: () => Promise<FileExport | null>
}

/** Formats that have an editor. Legacy .doc and PowerPoint decks are read-only previews. */
export function canEditFormat(p: Pick<AssetPointer, 'kind' | 'ext'>): boolean {
  if (p.kind === 'slides') return false
  if (p.kind === 'word') return p.ext === 'docx'
  if (p.kind === 'image') return p.ext !== 'svg' && p.ext !== 'gif'
  return true
}

/** The file's name with its extension swapped (a .mov saved as .mp4 keeps its name). */
export function renameExt(name: string, ext: string): string {
  const dot = name.lastIndexOf('.')
  return `${dot > 0 ? name.slice(0, dot) : name}.${ext}`
}
