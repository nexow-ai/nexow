// The two-file tree a File widget starts as: the one-line viewer (`index.js`, see
// ~/utils/dashboard/fileWidget) and the uploaded file's pointer (~/widgets/assets).
// Shared by every door that turns a file into a widget — the empty widget's "Add media"
// tile, a drop or paste on the canvas — so they can't drift.
import { ENTRY_PATH, type WidgetFile } from '~/widgets/files'
import { assetDisplayPath, assetPathFor, serializePointer, type AssetPointer } from '~/widgets/assets'
import { fileWidgetCode } from '~/utils/dashboard/fileWidget'
import { AssetStoreError } from '~/widgets/assetStore'
import { MAX_ASSET_BYTES, formatAssetSize } from '~/widgets/assets'

export interface FileWidgetTree {
  code: string
  files: WidgetFile[]
  /** The widget's title: the file's name without its extension. */
  title: string
  /** The rail's label for the first version. */
  prompt: string
}

export function fileWidgetTree(pointer: AssetPointer): FileWidgetTree {
  const path = assetPathFor(pointer.name, pointer.ext, pointer.sha256)
  const code = fileWidgetCode({ path: assetDisplayPath(path) })
  const title = pointer.name.replace(/\.[^.]+$/, '').trim() || pointer.name
  return {
    code,
    files: [{ path: ENTRY_PATH, code }, { path, code: serializePointer(pointer) }],
    title: title.slice(0, 80),
    prompt: `(added ${pointer.name})`
  }
}

/** A dropped File widget's starting size in canvas pixels: a document needs room to be
 *  read (and edited — the toolbar, a formula bar), a picture or a clip less. The canvas's
 *  default box is sized for a chart and leaves a spreadsheet one row tall. */
export function fileWidgetSize(kind: AssetPointer['kind']): { w: number; h: number } {
  if (kind === 'pdf' || kind === 'word' || kind === 'excel' || kind === 'text' || kind === 'slides') return { w: 520, h: 440 }
  if (kind === 'audio') return { w: 380, h: 180 }
  return { w: 460, h: 320 }
}

/** The i18n key (+ params) for a failed upload, shared by every upload door. */
export function assetErrorMessage(
  err: unknown,
  t: (key: string, params?: Record<string, unknown>) => string,
  name: string
): string {
  if (err instanceof AssetStoreError) {
    switch (err.code) {
      case 'unsupported': return t('files.error.unsupported')
      case 'too-large': return t('files.error.tooLarge', { name, limit: formatAssetSize(MAX_ASSET_BYTES) })
      case 'signed-out': return t('files.error.signedOut')
      case 'bucket-missing': return t('files.error.bucketMissing')
      default: return t('files.error.uploadFailed')
    }
  }
  return t('files.error.uploadFailed')
}
