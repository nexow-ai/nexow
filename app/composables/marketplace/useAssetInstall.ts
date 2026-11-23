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

import { createWidgetRecord, newId, saveToLibrary, setWidgetState, putWidgetDataItem, type ScreenResumeSource, type WidgetMeta, type WidgetVersion } from '~/widgets/db'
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
import { beginWidgetDataOperation } from '~/widgets/db/operationScope'
import { resolveOwnedArchiveSource } from '~/widgets/db/archiveSource'
import { notify } from '~/utils/notify'
import { commitOutboxJournal } from '~/sync/outbox'
import { isCloudMode } from '~/sync/mode'
import { uid } from '~/sync/session'

/** Where a canvas install goes. Without a screen, the one in front of the reader. */
export interface InstallTargetOptions {
  screenId?: string
}

export function useAssetInstall() {
  const { workspaces, activeWorkspace, setActive, setActiveWorkspace, snapshot, deployWidgetArtifact } = useDashboards()
  const rerender = useWidgetRerender()

  /** Write the code records + links a built screen needs, before it is displayed. */
  async function materialize(build: ScreenBuild, install: LineageInstall, assertCurrent: () => void = () => {}) {
    for (const record of build.records) {
      assertCurrent()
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
      assertCurrent()
    }
    for (const pending of build.links) {
      const link = await addLink({
        sourceWidgetId: pending.sourceWidgetId,
        targetWidgetId: pending.targetWidgetId,
        title: pending.title,
        bidirectional: pending.bidirectional
      })
      assertCurrent()
      await addLinkVersion(link.id, { prompt: pending.title, code: pending.code })
      assertCurrent()
      if (!pending.enabled) await setLinkEnabled(link.id, false)
      assertCurrent()
    }
  }

  /**
   * Add a screen payload as a NEW screen. Defaults to the active workspace; the
   * name is de-duplicated against its siblings. Returns the new screen id, or null
   * when the payload had nothing installable.
   */
  async function installScreen(
    payload: ScreenPayload,
    opts?: { workspaceId?: string; activate?: boolean; install?: LineageInstall; resumeSources?: ScreenResumeSource[] }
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
    if (!build.dashboard.widgets.length && !build.dashboard.boardElements?.length) return null

    const operation = beginWidgetDataOperation()
    const ownerId = uid()
    try {
      const recovered = new Map<string, NonNullable<ScreenResumeSource['runtimeData']>>()
      const reused = new Set<string>()
      const shared = new Set<string>()
      if (opts?.resumeSources) {
        const sources = new Map(opts.resumeSources.map(source => [source.ref, source]))
        if (sources.size !== opts.resumeSources.length) throw new Error('The saved screen sources are incomplete. Its archive has been kept.')
        const references = payload.widgets.filter(widget => widget.code.trim())
        const remap = new Map<string, string>()
        for (let index = 0; index < build.records.length; index++) {
          const record = build.records[index]!, widget = references[index]!, source = sources.get(widget.ref)
          if (!source?.sourceWidgetId) throw new Error('A saved widget source is missing. Its screen archive has been kept.')
          const restored = await resolveOwnedArchiveSource(source, versionFiles(widget))
          operation.assert()
          if (restored) {
            remap.set(record.widgetId, restored.widgetId)
            reused.add(restored.widgetId)
            if (restored.shared) shared.add(restored.widgetId)
          }
          else {
            if (!source.runtimeData) throw new Error('The original widget was deleted and no private data backup is available. Its screen archive has been kept.')
            recovered.set(record.widgetId, source.runtimeData)
          }
        }
        for (const widget of build.dashboard.widgets) widget.id = remap.get(widget.id) ?? widget.id
        for (const group of build.dashboard.groups ?? []) {
          group.memberIds = group.memberIds.map(id => remap.get(id) ?? id)
          if (group.activeWidgetId) group.activeWidgetId = remap.get(group.activeWidgetId) ?? group.activeWidgetId
        }
        build.records = build.records.filter(record => !remap.has(record.widgetId))
        build.links = build.links.map(link => ({ ...link, sourceWidgetId: remap.get(link.sourceWidgetId) ?? link.sourceWidgetId,
          targetWidgetId: remap.get(link.targetWidgetId) ?? link.targetWidgetId }))
          // Retained sources keep their current links, including explicit deletes;
          // recreating archived links between them would duplicate old routes.
          .filter(link => !reused.has(link.sourceWidgetId) || !reused.has(link.targetWidgetId))
      }
      operation.assert()
      await materialize(build, opts?.install ?? { source: 'library', at: Date.now() }, operation.assert)
      operation.assert()
      for (const [widgetId, data] of recovered) {
        await setWidgetState(widgetId, JSON.parse(JSON.stringify(data.state)))
        operation.assert()
        for (const item of data.items) {
          await putWidgetDataItem({ ...JSON.parse(JSON.stringify(item)), widgetId })
          operation.assert()
        }
      }
      if (opts?.resumeSources && isCloudMode()) commitOutboxJournal(ownerId)
      operation.assert()
      if (!workspaces.value.includes(target)) throw new Error('The destination workspace changed. Reopen the screen archive to retry.')
      snapshot()
      target.dashboards.push(build.dashboard)
      for (const id of shared) rerender.rerender(id)
      if (recovered.size) notify({ level: 'info', title: 'Restored archived widget copies', description: 'Their original sources were deleted. The recovered copies use the data saved with this screen.' })
      if (opts?.activate !== false && target.id === activeWorkspace.value.id) {
        setActive(build.dashboard.id)
      }
      return build.dashboard.id
    } catch (error) {
      if (opts?.resumeSources) notify({ level: 'error', title: 'Screen could not be restored', description: error instanceof Error ? error.message : 'Its archive has been kept. Try again.' })
      throw error
    } finally { operation.dispose() }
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
    target: 'canvas' | 'library',
    opts?: InstallTargetOptions
  ): Promise<{ kind?: AssetKind; payment?: PaymentRequired }> {
    // A widget lands on the ACTIVE screen. When the caller named one (the store's
    // Install asks which), go there first — before anything is fetched or counted — so
    // the widget appears in front of the reader, on the screen they chose, through the
    // same placement every install uses.
    if (target === 'canvas' && opts?.screenId && !openScreen(opts.screenId)) {
      throw new Error('The chosen screen is gone or locked.')
    }
    const { result, payment } = await fetchForInstallOrPrice(assetId)
    if (payment) return { payment }
    if (!result) return {}
    const kind = await materializeInstall(result, target)
    return kind ? { kind } : {}
  }

  /** Make [screenId] the screen in front of the reader. False when no workspace has it,
   *  or it is locked (an install would be refused there). */
  function openScreen(screenId: string): boolean {
    const workspace = workspaces.value.find((w) => w.dashboards.some((d) => d.id === screenId))
    const screen = workspace?.dashboards.find((d) => d.id === screenId)
    if (!workspace || !screen || screen.locked) return false
    if (workspace.id !== activeWorkspace.value.id) setActiveWorkspace(workspace.id)
    setActive(screenId)
    return true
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
