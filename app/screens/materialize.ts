// Writing a built bundle into the record stores.
//
// Split out of useScreenBundle for two reasons, and the second is the important one:
//
//   1. It is the only part of the import that touches storage, so keeping it apart from
//      the file picker and the toasts leaves the composable as pure sequencing.
//   2. IT IS TESTABLE. A test that re-implements this sequence proves nothing about the
//      sequence the app actually runs — the app could stop writing thumbnails and every
//      assertion would still pass. Both drivers (IndexedDB and cloud) are exercised
//      against THIS function in test/screens/screenBundle.test.ts.
//
// ORDERING IS LOAD-BEARING: everything here must land before the screen joins the
// workspace tree, because a WidgetBox mounts the moment its box appears and reads its
// code immediately. The caller owns that ordering; this just has to finish first.

import { putWidgetDataItem, restoreWidgetFromRecycle, saveThumbnail } from '~/widgets/db'
import type { Link } from '~/widgets/db/linkDb'
import type { BundleInstall } from '~/screens/install'

/**
 * Write every record a built bundle needs: the widget records (versions + chat + lineage
 * + API draft), runtime state, the wires, attachments, ctx.store items and previews.
 *
 * `restoreWidgetFromRecycle` is the writer rather than `createWidgetRecord` on purpose.
 * It is the one entry point that takes a record VERBATIM in both storage backends — with
 * the version ids we minted, so the chat's pointers into them survive. createWidgetRecord
 * re-mints those ids underneath the caller and drops the conversation entirely by design,
 * which is most of what a clone IS.
 */
export async function writeScreenBundle(build: BundleInstall): Promise<void> {
  // Each wire is written once, with the widget it flows FROM. Both endpoints belong to
  // this same build, so the far end is always there by the time the screen mounts.
  const linksBySource = new Map<string, Link[]>()
  for (const link of build.links) {
    const list = linksBySource.get(link.sourceWidgetId) ?? []
    list.push(link)
    linksBySource.set(link.sourceWidgetId, list)
  }

  for (const widget of build.widgets) {
    const id = widget.record.widgetId
    await restoreWidgetFromRecycle({
      record: widget.record,
      state: widget.state,
      links: linksBySource.get(id) ?? [],
      attachments: widget.attachments
    })
    for (const item of widget.store) {
      await putWidgetDataItem({ widgetId: id, key: item.key, value: item.value, updatedAt: item.updatedAt })
    }
    if (widget.thumbnail) await saveThumbnail(id, widget.thumbnail)
  }
}
