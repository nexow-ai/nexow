// Installing a published (or saved) asset onto the live canvas.
//
// buildScreen/buildScreens (app/marketplace/install.ts) do the pure part — id
// remapping and the object graph — and this composable performs the I/O around it:
// write each widget's code record and each link BEFORE the boxes join the tree, so a
// WidgetBox that mounts the moment the screen appears always finds its code (the
// same ordering createScreenWithWidgets relies on).
//
// One undo snapshot per install, so "add this workspace" is a single Ctrl+Z.

import { createWidgetRecord, newId, saveToLibrary, type WidgetVersion } from '~/widgets/db'
import { addLink, addLinkVersion, setLinkEnabled } from '~/widgets/db/linkDb'
import {
  originFromInstall,
  parseBotArtifact,
  parseScreenArtifact,
  parseWorkspaceArtifact,
  type AssetKind,
  type ScreenPayload,
  type WorkspaceArtifact
} from '~/marketplace/assetTypes'
import { botInstallPlan } from '~/marketplace/botAssets'
import type { WidgetArtifact } from '~/types/profileFeed'
import { libraryInputFromArtifact } from '~/utils/community/widgetArtifact'
import { buildScreen, buildScreens, uniqueName, type ScreenBuild } from '~/marketplace/install'
import type { Workspace } from '~/composables/widgets/useDashboards'

export function useAssetInstall() {
  const { workspaces, activeWorkspace, setActive, setActiveWorkspace, snapshot, deployWidgetArtifact } = useDashboards()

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

  // ---- Installing straight from the marketplace ------------------------------

  const { fetchForInstall } = useMarketplaceAssets()
  const { addScreenEntry } = useScreenLibrary()
  const { addWorkspaceEntry } = useWorkspaceLibrary()
  const { loadLibrary } = useWidgetLibrary()
  const botStore = useBots()

  /**
   * Install a published asset by id: pull its runnable payload (which also counts
   * the download), then either put it to work on the canvas or file it in the
   * matching library. Either way the copy is STAMPED with the version it came from,
   * so editing and republishing it continues that lineage instead of forking a new
   * one — for the canvas path that means also filing a saved copy, since the live
   * canvas has nowhere to carry provenance.
   *
   * Returns the asset kind on success (callers show a kind-specific toast), or null.
   */
  async function installFromMarketplace(
    assetId: string,
    target: 'canvas' | 'library'
  ): Promise<AssetKind | null> {
    const result = await fetchForInstall(assetId)
    if (!result) return null
    const origin = originFromInstall(result, Date.now())
    const meta = { description: result.description, category: result.category, tags: result.tags }

    if (result.kind === 'widget') {
      const artifact = result.payload as WidgetArtifact
      if (target === 'canvas') {
        await deployWidgetArtifact(artifact)
      } else {
        await saveToLibrary({ ...libraryInputFromArtifact(artifact), origin })
        await loadLibrary()
      }
      return 'widget'
    }

    if (result.kind === 'bot') {
      // A bot has no canvas/library split — either target recreates it as a
      // PAUSED bot in the installer's cloud fleet (the Bots panel is where it
      // lives from here). Bots carry their provenance in the marketplace row
      // only: the bots table has no origin column, so a republished install
      // starts a lineage of its own for now.
      const artifact = parseBotArtifact(result.payload)
      if (!artifact) return null
      const plan = botInstallPlan(artifact, result.title)
      if (!plan) return null
      await botStore.create({ ...plan, enabled: false })
      return 'bot'
    }

    if (result.kind === 'screen') {
      const artifact = parseScreenArtifact(result.payload)
      if (!artifact) return null
      if (target === 'canvas' && !(await installScreen(artifact))) return null
      await addScreenEntry({ title: artifact.title || result.title, screen: artifact, meta, origin })
      return 'screen'
    }

    const artifact = parseWorkspaceArtifact(result.payload)
    if (!artifact) return null
    if (target === 'canvas' && !(await installWorkspace(artifact))) return null
    await addWorkspaceEntry({
      title: artifact.title || result.title,
      ...(artifact.icon ? { icon: artifact.icon } : {}),
      screens: artifact.screens,
      meta,
      origin
    })
    return 'workspace'
  }

  return { installScreen, installWorkspace, installFromMarketplace }
}
