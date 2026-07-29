// "Share this" from wherever the thing actually lives.
//
// The library panels can afford to own a share dialog each — they already hold the
// entry being shared. The canvas cannot: a widget box, a screen tab and a workspace
// square are transient, numerous, and mounting a modal per instance would be absurd.
// So the dialog is hoisted to ONE host (MarketplaceShareHost, mounted beside the
// panels) and every surface just hands it a request.
//
// Sharing something LIVE has one wrinkle worth knowing: the canvas has nowhere to
// keep provenance. A screen tab is not a record — it has no id the marketplace can
// stamp — so sharing one first files a library copy and shares THAT. Which is the
// same thing installing to the canvas already does, for the same reason: the
// lineage has to hang off something that persists, or every publish forks a new
// one. The toast says so, because a share that silently creates a library entry
// would otherwise be a small mystery.

import type { AssetKind, AssetOrigin, AssetPayload } from '~/marketplace/assetTypes'
import { captureScreen, captureWorkspacePayload, countWidgets } from '~/marketplace/capture'
import { detectPayloadConnectors, detectWidgetConnectors } from '~/composables/marketplace/useAssetPublish'
import type { Dashboard, Workspace } from '~/composables/widgets/useDashboards'
import type { ShareMeta } from '~/composables/marketplace/useShareDialog'
import { notify } from '~/utils/notify'

/** Everything the host needs to render the dialog and publish what it collects. */
export interface ShareRequest {
  kind: AssetKind
  title: string
  /** Overrides the dialog's computed count line. */
  summary?: string
  widgetCount: number
  screenCount?: number
  description?: string
  category?: string
  tags?: string[]
  origin?: AssetOrigin | null
  /** The payload + connector facets, built at publish time. */
  build: () => { payload: AssetPayload; connectors: string[] }
  /** Persist the provenance stamp onto whatever local record backs this share, so
   *  the NEXT publish continues the lineage instead of forking one. */
  stamp?: (origin: AssetOrigin, meta: ShareMeta) => Promise<void>
  /** Shown once the share succeeds, when the share also created something local. */
  createdNote?: string
}

/**
 * The dialog's raw state, with none of the i18n- or store-dependent helpers.
 * Split out so it can be read outside a component setup — `useShareHost` calls
 * `useI18n`, which may only be called during setup, and a test (or any non-setup
 * caller) that just wants to know whether the dialog is open shouldn't have to
 * stand up a component to ask.
 */
export function shareHostState() {
  return {
    request: useState<ShareRequest | null>('nexow-share-request', () => null),
    open: useState<boolean>('nexow-share-open', () => false)
  }
}

export function useShareHost() {
  const { request, open } = shareHostState()

  const { requireAccount, originIsMine } = useShareDialog()
  const { t } = useI18n({ useScope: 'global' })
  const { saveWidgetToLibrary } = useWidgetLibrary()
  const { saveScreen } = useScreenLibrary()
  const { saveWorkspace } = useWorkspaceLibrary()

  /** Open the dialog on an already-built request. */
  function share(next: ShareRequest) {
    if (!requireAccount()) return
    request.value = next
    open.value = true
  }

  function close() {
    open.value = false
    request.value = null
  }

  /**
   * Share a widget that is live on the canvas. Archives it to the library first
   * (the same call the canvas already makes when sharing to the feed), because the
   * library entry is what carries the widget's version history and its origin
   * stamp.
   */
  async function shareCanvasWidget(widget: { id: string; title: string }) {
    if (!requireAccount()) return
    const entry = await saveWidgetToLibrary(widget.id, widget.title).catch(() => null)
    if (!entry) {
      notify({ level: 'error', title: t('widget.shareToCommunityNoCode') })
      return
    }
    const title = widget.title.trim() || entry.title
    share({
      kind: 'widget',
      title,
      summary: t('marketplace.publish.summaryWidget'),
      widgetCount: 1,
      description: entry.meta?.description,
      category: entry.meta?.category,
      tags: entry.meta?.tags,
      origin: entry.origin ?? null,
      build: () => {
        const code = entry.versions.find((v) => v.id === entry.activeVersionId)?.code ?? ''
        const connectors = detectWidgetConnectors(code)
        return {
          connectors,
          payload: {
            kind: 'widget',
            title,
            versions: entry.versions,
            activeVersionId: entry.activeVersionId,
            connectors,
            description: entry.meta?.description ?? '',
            category: entry.meta?.category ?? 'other',
            tags: entry.meta?.tags ?? []
          } as unknown as AssetPayload
        }
      },
      stamp: async (origin) => {
        const { stampLibraryEntryOrigin } = await import('~/widgets/db')
        await stampLibraryEntryOrigin(entry.id, origin).catch(() => {})
      }
    })
  }

  /** Share a screen straight off its tab. Files a library copy to hold provenance. */
  async function shareLiveScreen(dashboard: Dashboard) {
    if (!requireAccount()) return
    const captured = await captureScreen(dashboard).catch(() => null)
    if (!captured) {
      notify({ level: 'info', title: t('library.screens.nothingToSave') })
      return
    }
    const entry = await saveScreen(dashboard).catch(() => null)
    const { stampScreenOrigin } = useScreenLibrary()
    share({
      kind: 'screen',
      title: dashboard.name,
      widgetCount: captured.widgets.length,
      origin: entry?.origin ?? null,
      build: () => ({
        payload: { kind: 'screen', ...captured, title: dashboard.name } as AssetPayload,
        connectors: detectPayloadConnectors([captured])
      }),
      ...(entry
        ? {
            stamp: async (origin, meta) => {
              await stampScreenOrigin(entry.id, origin, {
                description: meta.description,
                category: meta.category,
                tags: meta.tags
              }).catch(() => {})
            },
            createdNote: t('marketplace.publish.savedCopy')
          }
        : {})
    })
  }

  /** Share a whole workspace — every screen in it — from the rail. */
  async function shareLiveWorkspace(workspace: Workspace) {
    if (!requireAccount()) return
    const captured = await captureWorkspacePayload(workspace).catch(() => null)
    if (!captured) {
      notify({ level: 'info', title: t('library.workspaces.nothingToSave') })
      return
    }
    const entry = await saveWorkspace(workspace).catch(() => null)
    const { stampWorkspaceOrigin } = useWorkspaceLibrary()
    share({
      kind: 'workspace',
      title: workspace.name,
      widgetCount: countWidgets(captured.screens),
      screenCount: captured.screens.length,
      origin: entry?.origin ?? null,
      build: () => ({
        payload: { kind: 'workspace', ...captured } as AssetPayload,
        connectors: detectPayloadConnectors(captured.screens)
      }),
      ...(entry
        ? {
            stamp: async (origin, meta) => {
              await stampWorkspaceOrigin(entry.id, origin, {
                description: meta.description,
                category: meta.category,
                tags: meta.tags
              }).catch(() => {})
            },
            createdNote: t('marketplace.publish.savedCopy')
          }
        : {})
    })
  }

  return {
    request,
    open,
    share,
    close,
    originIsMine,
    shareCanvasWidget,
    shareLiveScreen,
    shareLiveWorkspace
  }
}
