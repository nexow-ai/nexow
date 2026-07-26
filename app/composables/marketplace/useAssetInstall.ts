// Installing a published (or saved) asset onto the live canvas.
//
// buildScreen/buildScreens (app/marketplace/install.ts) do the pure part — id
// remapping and the object graph — and this composable performs the I/O around it:
// write each widget's code record and each link BEFORE the boxes join the tree, so a
// WidgetBox that mounts the moment the screen appears always finds its code (the
// same ordering createScreenWithWidgets relies on).
//
// One undo snapshot per install, so "add this workspace" is a single Ctrl+Z.

import { createWidgetRecord, newId, type WidgetVersion } from '~/widgets/db'
import { addLink, addLinkVersion, setLinkEnabled } from '~/widgets/db/linkDb'
import type { ScreenPayload, WorkspaceArtifact } from '~/marketplace/assetTypes'
import { buildScreen, buildScreens, uniqueName, type ScreenBuild } from '~/marketplace/install'
import type { Workspace } from '~/composables/widgets/useDashboards'

export function useAssetInstall() {
  const { workspaces, activeWorkspace, setActive, setActiveWorkspace, snapshot } = useDashboards()

  /** Write the code records + links a built screen needs, before it is displayed. */
  async function materialize(build: ScreenBuild) {
    for (const record of build.records) {
      const version: WidgetVersion = {
        id: newId(),
        // Installed code has no prompt — the author's prompts never travel. The
        // title stands in so the version list reads as something.
        prompt: record.title,
        code: record.code,
        createdAt: Date.now()
      }
      await createWidgetRecord(record.widgetId, [version], version.id)
    }
    for (const pending of build.links) {
      const link = await addLink({
        sourceWidgetId: pending.sourceWidgetId,
        targetWidgetId: pending.targetWidgetId,
        title: pending.title,
        bidirectional: pending.bidirectional
      })
      await addLinkVersion(link.id, { prompt: pending.title, code: pending.code })
      if (!pending.enabled) await setLinkEnabled(link.id, false)
    }
  }

  /**
   * Add a screen payload as a NEW screen. Defaults to the active workspace; the
   * name is de-duplicated against its siblings. Returns the new screen id, or null
   * when the payload had nothing installable.
   */
  async function installScreen(
    payload: ScreenPayload,
    opts?: { workspaceId?: string; activate?: boolean }
  ): Promise<string | null> {
    const target = opts?.workspaceId
      ? workspaces.value.find((w) => w.id === opts.workspaceId)
      : activeWorkspace.value
    if (!target) return null

    const build = buildScreen(
      payload,
      newId,
      uniqueName(payload.title, target.dashboards.map((d) => d.name))
    )
    if (!build.dashboard.widgets.length) return null

    snapshot()
    await materialize(build)
    target.dashboards.push(build.dashboard)
    if (opts?.activate !== false && target.id === activeWorkspace.value.id) {
      setActive(build.dashboard.id)
    }
    return build.dashboard.id
  }

  /**
   * Add a workspace payload as a NEW workspace (every screen inside it), and switch
   * to it. Returns the new workspace id, or null when nothing was installable.
   */
  async function installWorkspace(
    payload: Pick<WorkspaceArtifact, 'title' | 'icon' | 'screens'>,
    opts?: { activate?: boolean }
  ): Promise<string | null> {
    const builds = buildScreens(payload.screens, newId)
    if (!builds.length) return null

    snapshot()
    for (const build of builds) await materialize(build)

    const workspace: Workspace = {
      id: newId(),
      name: uniqueName(payload.title, workspaces.value.map((w) => w.name)),
      dashboards: builds.map((b) => b.dashboard),
      activeDashboardId: builds[0]!.dashboard.id,
      ...(payload.icon ? { icon: payload.icon } : {})
    }
    workspaces.value.push(workspace)
    if (opts?.activate !== false) setActiveWorkspace(workspace.id)
    return workspace.id
  }

  return { installScreen, installWorkspace }
}
