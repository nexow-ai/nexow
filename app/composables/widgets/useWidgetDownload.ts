// Download a widget's tree as a .zip — the Code tab's download button and the widget
// box's context menu ("Export") both go through here.
import type { WidgetFile } from '~/widgets/files'
import { zipSlug, zipTextFiles, type ZipEntry } from '~/widgets/zip'
import { assetDisplayPath, findAsset, isAssetPointerPath } from '~/widgets/assets'
import { assetBytes } from '~/widgets/assetStore'
import { useFilePicker } from '~/composables/native/useFilePicker'
import { notify } from '~/utils/notify'
import { useI18n } from '#imports'

export function useWidgetDownload() {
  const { saveFile } = useFilePicker()
  const { t } = useI18n({ useScope: 'global' })

  /** Zip `files` into `<slug>/…` and hand it to the user's save dialog. An uploaded file
   *  goes in as ITSELF (`assets/report.pdf`), not as its pointer; one it can't read (a
   *  private file of someone else's) keeps its pointer, so nothing silently disappears. */
  async function download(files: readonly WidgetFile[], title: string) {
    // `sun-clock.zip` extracts to `sun-clock/index.js`, not loose files in ~/Downloads.
    const name = zipSlug(title)
    const entries: ZipEntry[] = await Promise.all(files.map(async (f): Promise<ZipEntry> => {
      const asset = isAssetPointerPath(f.path) ? findAsset([f], f.path) : null
      if (!asset) return { path: f.path, text: f.code }
      try {
        return { path: assetDisplayPath(f.path), text: '', data: new Uint8Array(await assetBytes(asset.pointer)) }
      } catch {
        return { path: f.path, text: f.code }
      }
    }))
    const bytes = zipTextFiles(entries, { prefix: name })
    const outcome = await saveFile(
      new Blob([bytes as BlobPart], { type: 'application/zip' }),
      { suggestedName: `${name}.zip`, mimeType: 'application/zip', extensions: ['.zip'], pickerId: 'widget-source' }
    )
    if (outcome === 'failed') notify({ level: 'error', title: t('widget.code.downloadFailed'), force: true })
  }

  return { download }
}
