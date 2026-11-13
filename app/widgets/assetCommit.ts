// Commit a change to a widget's FILES (add, replace, remove one uploaded file) as a version.
//
// A plain module, not a composable: three very different callers need it — the builder's
// Code tab, the File widget's editor, and a running widget calling ctx.files.save/pick —
// and useWidgetVersions brings the whole AI stack (useWidgetAI, useConnections, useApiKey)
// with it. Same write path as every other commit (addVersion), so a hand-added file is a
// real version with a parent, an author stamp and a place on the rail.
//
// WHICH version it builds on is the caller's call (see the reading-head rule in
// useWidgetVersionPick): the builder edits the version you have PICKED; the running widget
// and the File widget edit the version that is RUNNING (the default here).

import { addVersion, getWidgetRecord, type WidgetVersion } from '~/widgets/db'
import { broadcastStoreChange, emitStoreChangeLocally } from '~/utils/persistence/crossTab'
import { isCompiledWidget } from '~/widgets/compiled'
import { ENTRY_PATH, versionFiles } from '~/widgets/files'
import { assetDisplayPath, planAssetChange, type AssetChange, type AssetChangePlan } from '~/widgets/assets'
import { fileWidgetCode } from '~/utils/dashboard/fileWidget'

export interface AssetCommitResult extends AssetChangePlan {
  /** The new version, or null when nothing was committed (`error` says why). */
  versionId: string | null
}

export interface AssetCommitOptions {
  /** The version to build on. Omitted: the widget's ACTIVE (running) version. */
  base?: WidgetVersion | null
  /** Who made the change (stamped on the version, like any manual commit). */
  author?: { authorId?: string; authorUsername?: string }
}

/** `(added report.pdf)` / `(edited report.pdf)` / `(removed 2 files)` — the rail's label,
 *  in the same shape as '(uploaded …)' and '(manual edit)'. */
function labelFor(plan: AssetChangePlan): string {
  const name = (p: string) => assetDisplayPath(p).split('/').pop() ?? p
  const one = (verb: string, paths: string[]) => `(${verb} ${paths.length === 1 ? name(paths[0]!) : `${paths.length} files`})`
  if (plan.added.length && !plan.replaced.length && !plan.removed.length) return one('added', plan.added)
  if (plan.replaced.length && !plan.added.length && !plan.removed.length) return one('edited', plan.replaced)
  if (plan.removed.length && !plan.added.length && !plan.replaced.length) return one('removed', plan.removed)
  return `(changed ${plan.added.length + plan.replaced.length + plan.removed.length} files)`
}

export async function commitAssetChange(
  widgetId: string,
  change: AssetChange,
  opts: AssetCommitOptions = {}
): Promise<AssetCommitResult> {
  const refuse = (error: string): AssetCommitResult =>
    ({ files: null, error, added: [], replaced: [], removed: [], versionId: null })

  const record = await getWidgetRecord(widgetId)
  if (isCompiledWidget(record)) return refuse('This widget was published compiled — its files cannot be changed.')
  const base = opts.base !== undefined
    ? opts.base
    : (record?.versions.find((v) => v.id === record.activeVersionId) ?? null)

  const plan = planAssetChange(
    base ? versionFiles(base) : [],
    change,
    // A widget with no program yet (a file dropped on a new widget, or attached on its
    // first chat turn) gets the File widget's one-line viewer, so the version boots and
    // shows the file straight away.
    (first) => fileWidgetCode({ path: first ? assetDisplayPath(first) : '' })
  )
  if (!plan.files) return { ...plan, versionId: null }

  const version = await addVersion(widgetId, {
    prompt: labelFor(plan),
    code: plan.files.find((f) => f.path === ENTRY_PATH)?.code ?? '',
    files: plan.files,
    parentId: base?.id ?? undefined,
    provenance: { origin: 'manual', ...(opts.author ?? {}) }
  })
  // Other tabs reload from storage; THIS tab's open views (the running widget, the
  // builder) hear it through the same-tab store subscribers.
  broadcastStoreChange('widgets', widgetId)
  emitStoreChangeLocally('widgets', widgetId)
  return { ...plan, versionId: version.id }
}
