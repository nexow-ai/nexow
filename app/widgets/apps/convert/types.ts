// What every converter hands back: a complete app-widget tree plus the parsed manifest it
// serialized into `app.json`, ready for createWidgetRecord / the version rail. Pure data.

import type { WidgetFile } from '~/widgets/files'
import type { AppManifest } from '~/widgets/apps/manifest'

export interface ConvertedWidget {
  /** The widget's display title (the bot's / agent's name). */
  title: string
  /** The canonical tree: `index.js`, `app.json`, `backend/index.js`, `docs/legacy/*.json`,
   *  `README.md`. Normalized (entry first, then path-sorted) so hashWidgetFiles is stable. */
  files: WidgetFile[]
  /** The manifest `app.json` holds — already validated. */
  manifest: AppManifest
  /** The widget-bus topic the backend emits on (`bot:<id>` / `agent:<id>`): the SAME
   *  topic the legacy runner used, so widgets wired to it keep receiving. */
  legacyTopic: string
}
