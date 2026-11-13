// Install a widget from the registry at ANY version, and bring an older version of an
// installed widget back from it.
//
//   installCommit — "use this version" / "fork from here" in the tree, and the marketplace's
//                   install when the release is in the registry: the commit, its path back to
//                   the widget's first version, the code that is readable and the conversation
//                   that built it, placed on the canvas as a copy of that repo. Its first
//                   change forks the repo — from the version changed (~/widgets/lineage).
//   importCommit  — "go back to the original": an inherited commit's code fetched and held
//                   as a local version, without committing anything.

import { useDashboards } from '~/composables/widgets/useDashboards'
import { addCheckedOutVersion, setWidgetRepo } from '~/widgets/db'
import { checkout } from '~/widgets/repo/client'
import { materializeCheckout, versionFromCommit } from '~/widgets/repo/checkout'
import { parseWidgetIcon } from '~/widgets/widgetIcon'
import type { LineageInstall } from '~/widgets/lineage'
import type { AssetOrigin } from '~/marketplace/assetTypes'
import type { WidgetVersion } from '~/widgets/db'

type Deploy = ReturnType<typeof useDashboards>['deployWidgetArtifact']

export interface InstallCommitOptions {
  at?: { x: number; y: number }
  origin?: AssetOrigin
  install?: Partial<LineageInstall>
}

/**
 * Place a copy of `lineageId` at `commitId` on the active screen. Null when the registry is
 * not deployed, the commit is unknown, or none of its code is readable (paywall, a
 * metadata-only fork). Takes the deploy action rather than reaching for it, so callers that
 * get here after an await (outside a setup context) can pass the one they already hold.
 */
export async function installCommitWith(
  deployWidgetArtifact: Deploy,
  lineageId: string,
  commitId: string,
  opts: InstallCommitOptions = {}
): Promise<string | null> {
  const result = await checkout(lineageId, commitId, { bodies: 10 })
  if (!result) return null
  const copy = materializeCheckout(result)
  if (!copy) return null
  const install: LineageInstall = {
    source: 'repo',
    at: Date.now(),
    ...(result.repo.ownerId ? { authorId: result.repo.ownerId } : {}),
    ...(result.repo.ownerUsername ? { authorUsername: result.repo.ownerUsername } : {}),
    ...opts.install
  }
  const icon = parseWidgetIcon(result.repo.icon)
  const widgetId = await deployWidgetArtifact(
    {
      title: copy.title,
      versions: copy.versions,
      activeVersionId: copy.activeVersionId,
      lineage: copy.lineage,
      ancestry: copy.ancestry,
      chat: copy.chat,
      ...(icon ? { icon } : {})
    },
    opts.at,
    install,
    opts.origin
  )
  if (!widgetId) return null
  // The copy knows where it came from, so its first change is filed as a fork of it.
  await setWidgetRepo(widgetId, { upstream: copy.upstream }).catch(() => {})
  return widgetId
}

/** Fetch an inherited commit's code and hold it on `widgetId`. */
export async function importCommit(widgetId: string, lineageId: string, commitId: string): Promise<WidgetVersion | null> {
  const result = await checkout(lineageId, commitId, { bodies: 1, withPath: false })
  const body = result?.bodies[commitId]
  if (!result || !body) return null
  return addCheckedOutVersion(widgetId, versionFromCommit(result.commit, body))
}

export function useRepoInstall() {
  const { deployWidgetArtifact } = useDashboards()
  return {
    installCommit: (lineageId: string, commitId: string, opts?: InstallCommitOptions) =>
      installCommitWith(deployWidgetArtifact, lineageId, commitId, opts),
    importCommit
  }
}
