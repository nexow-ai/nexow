// Installing a published (or saved) asset onto the live canvas.
//
// buildScreen/buildScreens (app/marketplace/install.ts) do the pure part — id
// remapping and the object graph — and this composable performs the I/O around it:
// write each widget's code record and each link BEFORE the boxes join the tree, so a
// WidgetBox that mounts the moment the screen appears always finds its code (the
// same ordering createScreenWithWidgets relies on).
//
// One undo snapshot per install, so "add this workspace" is a single Ctrl+Z.
//
// Legacy bot/agent listings (publishing them is frozen; the shelf still shows them)
// install through the converters in app/widgets/apps/convert and land as app WIDGETS
// — there is no fleet or panel for them to land in any more (plan Part M5).

import { createWidgetRecord, newId, saveToLibrary, type WidgetMeta, type WidgetVersion } from '~/widgets/db'
import { hashWidgetFiles } from '~/widgets/db/codeHash'
import { commitFields, versionFiles } from '~/widgets/files'
import { copiedLineage, newLineage, type LineageInstall } from '~/widgets/lineage'
import { ancestryForInstall, parsePublicHistory } from '~/widgets/history'
import { commitIdOf } from '~/widgets/commitId'
import { addLink, addLinkVersion, setLinkEnabled } from '~/widgets/db/linkDb'
import {
  originFromInstall,
  parseAgentArtifact,
  parseBotArtifact,
  parseScreenArtifact,
  parseWorkspaceArtifact,
  type AssetInstallResult,
  type AssetKind,
  type AssetOrigin,
  type PaymentRequired,
  type ScreenPayload,
  type WorkspaceArtifact
} from '~/marketplace/assetTypes'
import { botInstallPlan, botPlanToDoc } from '~/marketplace/botAssets'
import { agentFromPlan, agentInstallPlan } from '~/marketplace/agentAssets'
import { fromBot } from '~/widgets/apps/convert/fromBot'
import { CONVERTED_AGENT_PROMPT, fromAgent } from '~/widgets/apps/convert/fromAgent'
import { CONVERTED_PROMPT } from '~/widgets/apps/convert/versions'
import type { ConvertedWidget } from '~/widgets/apps/convert/types'
import { parseThemeArtifact, themeInstallPlan } from '~/marketplace/themeAssets'
import type { WidgetArtifact } from '~/types/profileFeed'
import { libraryInputFromArtifact } from '~/utils/community/widgetArtifact'
import { buildScreen, buildScreens, uniqueName, type ScreenBuild } from '~/marketplace/install'
import type { Workspace } from '~/composables/widgets/useDashboards'

export function useAssetInstall() {
  const { workspaces, activeWorkspace, setActive, setActiveWorkspace, snapshot, deployWidgetArtifact } = useDashboards()

  /** Write the code records + links a built screen needs, before it is displayed. */
  async function materialize(build: ScreenBuild, install: LineageInstall) {
    for (const record of build.records) {
      // The published commit record, newest last. The head commit describes the code
      // that actually travelled, so the materialised version is stamped with ITS
      // attribution — the author, the model, the content hash — instead of arriving
      // authorless. Everything older becomes ancestry: real commits by real people
      // whose code did not travel, which the rail still shows.
      const history = parsePublicHistory(record.history)
      const head = history[history.length - 1]
      // Same commit shape as every other writer: `files` only for a real tree, and the
      // hash over the whole tree (identical to the old value for one file).
      const stored = commitFields({ code: record.code, files: record.files })
      const version: WidgetVersion = {
        id: newId(),
        // Installed code has no prompt — the author's prompts never travel. The
        // title stands in so the version list reads as something.
        prompt: record.title,
        ...stored,
        createdAt: head?.createdAt ?? Date.now(),
        provenance: {
          origin: head?.origin ?? 'import',
          ...(head?.authorId ? { authorId: head.authorId } : {}),
          ...(head?.authorUsername ? { authorUsername: head.authorUsername } : {}),
          ...(head?.model ? { model: head.model } : {}),
          ...(head?.fork ? { fork: true } : {}),
          codeHash: hashWidgetFiles(versionFiles(stored))
        }
      }
      await createWidgetRecord(
        record.widgetId,
        [version],
        version.id,
        undefined,
        record.lineage ? copiedLineage(record.lineage, install) : undefined,
        ancestryForInstall(history, [version])
      )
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
    opts?: { workspaceId?: string; activate?: boolean; install?: LineageInstall }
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
    await materialize(build, opts?.install ?? { source: 'library', at: Date.now() })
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
    opts?: { activate?: boolean; install?: LineageInstall }
  ): Promise<string | null> {
    const builds = buildScreens(payload.screens, newId)
    if (!builds.length) return null

    snapshot()
    const install = opts?.install ?? { source: 'library' as const, at: Date.now() }
    for (const build of builds) await materialize(build, install)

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

  const { fetchForInstallOrPrice } = useMarketplaceAssets()
  const { notifyMissingConnectors } = useMissingConnectorNotice()
  const { addScreenEntry } = useScreenLibrary()
  const { addWorkspaceEntry } = useWorkspaceLibrary()
  const { loadLibrary } = useWidgetLibrary()
  const appearance = useAppearance()

  /**
   * The provenance a legacy bot/agent listing's converted copy carries: credit for the
   * listing (author, version, root) WITHOUT `assetId`, so republishing it starts a new
   * widget lineage instead of trying to continue a bot/agent chain (see
   * AssetOrigin.source).
   */
  function legacyOrigin(result: AssetInstallResult, kind: 'bot' | 'agent', at: number): AssetOrigin {
    return {
      kind: 'widget',
      authorId: result.authorId,
      authorUsername: result.authorUsername,
      originAuthorUsername: result.originAuthorUsername,
      publishedAt: result.publishedAt,
      installedAt: at,
      source: 'migration',
      legacyKind: kind,
      legacyAssetId: result.assetId,
      legacyRootAssetId: result.rootId
    }
  }

  /**
   * Put a converted legacy listing to work exactly as a widget install would: on the
   * canvas, or filed in the library. One 'import' version holding the converted tree,
   * a lineage of its own (the artifact really is a different thing from the bot/agent
   * row it came from), and the stamp above.
   */
  async function installConverted(
    converted: ConvertedWidget,
    prompt: string,
    origin: AssetOrigin,
    meta: WidgetMeta,
    target: 'canvas' | 'library',
    at: number
  ): Promise<void> {
    const version: WidgetVersion = {
      id: newId(),
      prompt,
      ...commitFields({ files: converted.files }),
      createdAt: at,
      provenance: { origin: 'import', codeHash: hashWidgetFiles(converted.files) }
    }
    const input = {
      title: converted.title,
      versions: [version],
      activeVersionId: version.id,
      meta,
      lineage: newLineage(newId(), at)
    }
    if (target === 'canvas') {
      await deployWidgetArtifact(input, undefined, undefined, origin)
    } else {
      await saveToLibrary({ ...input, origin })
      await loadLibrary()
    }
  }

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
    return (await installOrPrice(assetId, target)).kind ?? null
  }

  /**
   * The same install, keeping the paywall answer. A priced asset the caller hasn't
   * bought returns `{ payment }` — the checkout facts — instead of failing, so the
   * card can open the buy dialog rather than show an error for something that is
   * working exactly as intended.
   */
  async function installOrPrice(
    assetId: string,
    target: 'canvas' | 'library'
  ): Promise<{ kind?: AssetKind; payment?: PaymentRequired }> {
    const { result, payment } = await fetchForInstallOrPrice(assetId)
    if (payment) return { payment }
    if (!result) return {}
    const kind = await materializeInstall(result, target)
    return kind ? { kind } : {}
  }

  /** Install a widget release through the registry (0193) at the commit it published.
   *  False when the registry is not there, does not hold the release, or returns no code
   *  this reader may run — the payload path then installs exactly as before. */
  async function installFromRegistry(
    artifact: WidgetArtifact,
    install: LineageInstall,
    origin: AssetOrigin
  ): Promise<boolean> {
    const lineageId = artifact.lineage?.id
    const head = artifact.versions?.find((v) => v.id === artifact.activeVersionId) ?? artifact.versions?.at(-1)
    if (!lineageId || !head) return false
    try {
      const { installCommitWith } = await import('~/composables/widgets/useRepoInstall')
      const widgetId = await installCommitWith(deployWidgetArtifact, lineageId, commitIdOf(head), { origin, install })
      return !!widgetId
    } catch {
      return false
    }
  }

  /** Put an already-entitled install result to work. */
  async function materializeInstall(
    result: NonNullable<Awaited<ReturnType<typeof fetchForInstallOrPrice>>['result']>,
    target: 'canvas' | 'library'
  ): Promise<AssetKind | null> {
    const at = Date.now()
    const origin = originFromInstall(result, at)
    const meta = { description: result.description, category: result.category, tags: result.tags }
    // How this copy arrived, recorded on the lineage it carries: the marketplace, the
    // published version, and who published it. The lineage id itself is NOT re-minted
    // — an install is the same widget in a new place, not a new widget.
    const install: LineageInstall = {
      source: 'marketplace',
      at,
      assetId: result.assetId,
      assetVersion: result.version,
      rootAssetId: result.rootId,
      ...(result.authorId ? { authorId: result.authorId } : {}),
      ...(result.authorUsername ? { authorUsername: result.authorUsername } : {})
    }

    if (result.kind === 'widget') {
      const artifact = result.payload as WidgetArtifact
      const input = libraryInputFromArtifact(artifact)
      if (target === 'canvas') {
        // A release the registry holds installs FROM the registry: the copy arrives with
        // its version tree back to the widget's first version, every readable older
        // version, and the conversation along the way — not just the payload's snapshot.
        // The install itself was already counted (and the paywall checked) above.
        if (await installFromRegistry(artifact, install, origin)) {
          void notifyMissingConnectors(artifact.connectors)
          return 'widget'
        }
        // The origin rides the live record itself, so archiving the widget later
        // snapshots a stamped library entry and republishing keeps the lineage.
        await deployWidgetArtifact(input, undefined, install, origin)
      } else {
        await saveToLibrary({
          ...input,
          origin,
          ...(input.lineage ? { lineage: copiedLineage(input.lineage, install) } : {})
        })
        await loadLibrary()
      }
      // The install succeeded; whether it can reach its DATA is a separate answer,
      // and one the user would otherwise have to guess from an empty frame.
      // Fire-and-forget: a failure to notice must not fail the install.
      void notifyMissingConnectors(artifact.connectors)
      return 'widget'
    }

    if (result.kind === 'bot') {
      // A legacy listing: the same public slice as before (no connection ids, no
      // sinks — botInstallPlan strips them) goes through the bot → app-widget
      // converter and lands as a WIDGET, paused (`enabled: false` is baked into its
      // manifest's legacy block) and undeployed until its new owner says so. A
      // stripped account/wallet source yields a manifest with no connection grant;
      // the README says what to add.
      const artifact = parseBotArtifact(result.payload)
      if (!artifact) return null
      const plan = botInstallPlan(artifact, result.title)
      if (!plan) return null
      const converted = fromBot({ botId: newId(), doc: botPlanToDoc(plan), enabled: false })
      await installConverted(converted, CONVERTED_PROMPT, legacyOrigin(result, 'bot', at), meta, target, at)
      return 'bot'
    }

    if (result.kind === 'agent') {
      // Same for an agent: tool grants intact, no connections behind them, unattended
      // trading off (agentInstallPlan), converted into an app widget that is NOT
      // deployed. The first run is always something its new owner chose.
      const artifact = parseAgentArtifact(result.payload)
      if (!artifact) return null
      const plan = agentInstallPlan(artifact, result.title)
      if (!plan) return null
      const agent = agentFromPlan(plan, newId(), at)
      const converted = fromAgent({ agentId: agent.id, agent, deploy: null })
      await installConverted(converted, CONVERTED_AGENT_PROMPT, legacyOrigin(result, 'agent', at), meta, target, at)
      return 'agent'
    }

    if (result.kind === 'theme') {
      // A theme lands in the local theme library (cap-checked like any create) and
      // is NOT applied: switching someone's entire UI out from under them because
      // they pressed Add would be a hostile install.
      const artifact = parseThemeArtifact(result.payload)
      if (!artifact) return null
      const plan = themeInstallPlan(artifact, result.title)
      if (!plan) return null
      const installed = appearance.addUserTheme(plan.name, plan.prefs)
      if (!installed) return null
      if (result.description) {
        appearance.patchUserTheme(installed.id, { description: result.description })
      }
      return 'theme'
    }

    if (result.kind === 'screen') {
      const artifact = parseScreenArtifact(result.payload)
      if (!artifact) return null
      if (target === 'canvas' && !(await installScreen(artifact, { install }))) return null
      await addScreenEntry({ title: artifact.title || result.title, screen: artifact, meta, origin })
      return 'screen'
    }

    const artifact = parseWorkspaceArtifact(result.payload)
    if (!artifact) return null
    if (target === 'canvas' && !(await installWorkspace(artifact, { install }))) return null
    await addWorkspaceEntry({
      title: artifact.title || result.title,
      ...(artifact.icon ? { icon: artifact.icon } : {}),
      screens: artifact.screens,
      meta,
      origin
    })
    return 'workspace'
  }

  return { installScreen, installWorkspace, installFromMarketplace, installOrPrice }
}
