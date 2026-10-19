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
import { countWidgets } from '~/marketplace/capture'
import { detectPayloadConnectors, detectWidgetConnectors } from '~/composables/marketplace/useAssetPublish'
import type { Dashboard, Workspace } from '~/composables/widgets/useDashboards'
import type { ShareMeta } from '~/composables/marketplace/useShareDialog'
import type { WidgetPublishScope } from '~/types/profileFeed'
import { publishWidgetArtifact } from '~/utils/community/widgetArtifact'
import { readEmbedWidget } from '~/utils/dashboard/embedWidget'
import { readImageWidget } from '~/utils/dashboard/imageWidget'
import { widgetPublishKind, type WidgetPublishKind } from '~/utils/dashboard/widgetPublishKind'
import { isCompiledWidget } from '~/widgets/compiled'
import { buildFeedEndpoints, type FeedEndpointDraft } from '~/widgets/dataFeedPublish'
import type { WidgetDataCall } from '~/widgets/dataSignature'
import { PROVIDERS } from '~/connections'
import { notify } from '~/utils/notify'
import type { LibraryEntry } from '~/widgets/db'
import { scannableCode } from '~/widgets/files'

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
  /** Versions this thing has, and turns in its conversation — what the "how much of
   *  it travels" controls are offering. Absent means there is nothing to choose. */
  versionCount?: number
  chatCount?: number
  /** The widget's keyed reads, grouped into publishable endpoints. Empty means the
   *  widget reads nothing private and the dialog shows no data-feed section. */
  dataFeedEndpoints?: FeedEndpointDraft[]
  /** Lineage the feed is keyed on — the only widget identity that survives install
   *  and fork, so every installed copy resolves the same feed. */
  dataFeedLineageId?: string
  /** True when this is the "Insert website" / link-launch starter — a wrapper
   *  around someone else's URL, which has no business on the marketplace shelf. */
  isWebsite?: boolean
  /** The payload + connector facets, built at publish time — after the author has
   *  said how much of it should travel. */
  build: (scope: WidgetPublishScope) => { payload: AssetPayload; connectors: string[] }
  /** Persist the provenance stamp onto whatever local record backs this share, so
   *  the NEXT publish continues the lineage instead of forking one. */
  stamp?: (origin: AssetOrigin, meta: ShareMeta) => Promise<void>
  /** Shown once the share succeeds, when the share also created something local. */
  createdNote?: string
}

/** A community post preview — websites, photos, videos and other non-code starters. */
export interface SharePostRequest {
  kind: Exclude<WidgetPublishKind, 'code'>
  title: string
  url?: string
  imageUrl?: string
  entry?: LibraryEntry
  /** Live canvas widget to stamp after the post lands, so the header can link it. */
  widgetId?: string
}

/**
 * Group a widget's recorded reads into publishable endpoints.
 *
 * The connection is resolved HERE rather than recorded on the call, because the
 * signature deliberately drops connectionId (it must never reach a public URL) and
 * because the author may have re-connected the venue since. Keyless venues and
 * venues with no connection drop out — see buildFeedEndpoints.
 */
function feedEndpointsFor(calls: WidgetDataCall[]): FeedEndpointDraft[] {
  if (!calls.length) return []
  const { defaultConnectionForVenue } = useConnections()
  return buildFeedEndpoints(calls, {
    connectionIdFor: (venueId) => defaultConnectionForVenue(venueId)?.id ?? null,
    requiresKey: (venueId) => PROVIDERS[venueId]?.requiresKey
  })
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
    open: useState<boolean>('nexow-share-open', () => false),
    postRequest: useState<SharePostRequest | null>('nexow-share-post-request', () => null),
    postOpen: useState<boolean>('nexow-share-post-open', () => false)
  }
}

export function useShareHost() {
  const { request, open, postRequest, postOpen } = shareHostState()

  const { requireAccount, originIsMine } = useShareDialog()
  const { t } = useI18n({ useScope: 'global' })
  const { saveWidgetToLibrary } = useWidgetLibrary()
  const { saveScreen, stampScreenOrigin } = useScreenLibrary()
  const { saveWorkspace, stampWorkspaceOrigin } = useWorkspaceLibrary()
  const { captureThumbnailFor } = useWidgetThumbnails()

  /** Open the dialog on an already-built request. */
  function share(next: ShareRequest) {
    if (!requireAccount()) return
    request.value = next
    open.value = true
  }

  /** Close the dialog. The request is deliberately LEFT in place: clearing it would
   *  unmount the modal mid-transition and the dialog would vanish rather than close.
   *  The next `share()` overwrites it. */
  function close() {
    open.value = false
  }

  function closePost() {
    postOpen.value = false
  }

  /** Open the community post preview for a starter (website / photo / media / other). */
  function sharePost(next: SharePostRequest) {
    if (!requireAccount()) return
    postRequest.value = next
    postOpen.value = true
  }

  function sharePostFromCode(
    title: string,
    code: string,
    entry?: LibraryEntry,
    widgetId?: string
  ): boolean {
    const kind = widgetPublishKind(code)
    if (kind === 'code') return false
    // A phone is a billed resource bound to one account: never a post, never a listing.
    if (kind === 'phone') {
      notify({ level: 'warn', title: t('phones.share.refused'), force: true })
      return true
    }
    const embed = readEmbedWidget(code)
    const image = readImageWidget(code)
    sharePost({
      kind,
      title,
      ...(embed ? { url: embed.url } : {}),
      ...(image ? { imageUrl: image.url } : {}),
      ...(entry ? { entry } : {}),
      ...(widgetId ? { widgetId } : {})
    })
    return true
  }

  /** Library publish button: starters go to the post preview, not the shelf. */
  function shareLibraryWidget(entry: LibraryEntry) {
    if (!requireAccount()) return false
    const code = entry.versions.find((v) => v.id === entry.activeVersionId)?.code
      ?? entry.versions.at(-1)?.code
      ?? ''
    return sharePostFromCode(entry.title, code, entry)
  }

  /**
   * Share a widget that is live on the canvas. Archives it to the library first,
   * because the library entry — not the canvas box — is what carries the widget's
   * version history and its origin stamp. (The canvas already archived on its way
   * into the old feed-post flow, for the same reason.)
   */
  async function shareCanvasWidget(widget: { id: string; title: string }) {
    if (!requireAccount()) return
    const entry = await saveWidgetToLibrary(widget.id, widget.title).catch(() => null)
    if (!entry) {
      notify({ level: 'error', title: t('widget.shareToCommunityNoCode') })
      return
    }
    // Republishing someone's COMPILED program is exactly what publishing it compiled said
    // no to. Unlike the other compiled restrictions this one protects a third party rather
    // than the installer's expectations, so it refuses out loud instead of hiding a button.
    if (isCompiledWidget(entry)) {
      notify({ level: 'error', title: t('marketplace.publish.compiledCannotRepublish') })
      return
    }
    const title = widget.title.trim() || entry.title
    const code = entry.versions.find((v) => v.id === entry.activeVersionId)?.code ?? ''
    if (sharePostFromCode(title, code, entry, widget.id)) return
    // Best-effort mosaic/catalogue picture, captured from the still-live canvas
    // widget while it's right here — a failed/slow capture just leaves the
    // listing on its placeholder card, never blocks the share.
    const thumbnail = await captureThumbnailFor(widget.id)
    // What this widget actually reads. Hydrated first so a widget that hasn't
    // re-run since the last reload still offers its recorded calls — the author
    // may well build on one machine and publish from another.
    const calls = useWidgetDataCalls()
    await calls.hydrateFor(widget.id).catch(() => {})
    const dataCalls = calls.listFor(widget.id)
    share({
      kind: 'widget',
      title,
      isWebsite: !!readEmbedWidget(code),
      summary: t('marketplace.publish.summaryWidget'),
      widgetCount: 1,
      description: entry.meta?.description,
      category: entry.meta?.category,
      tags: entry.meta?.tags,
      origin: entry.origin ?? null,
      versionCount: entry.versions.length,
      chatCount: entry.chat?.length ?? 0,
      dataFeedEndpoints: feedEndpointsFor(dataCalls),
      dataFeedLineageId: entry.lineage?.id,
      build: (scope: WidgetPublishScope) => {
        // The whole tree: a listing's connector facets must declare a venue named in
        // lib/data.js exactly as one named in index.js.
        const code = scannableCode(entry.versions.find((v) => v.id === entry.activeVersionId))
        const connectors = detectWidgetConnectors(code)
        // Projected here rather than uploaded whole: what the author didn't tick
        // never leaves the device, and the server sanitizer is the second lock on
        // the same door rather than the only one.
        const payload = publishWidgetArtifact(
          {
            kind: 'widget',
            title,
            versions: entry.versions,
            activeVersionId: entry.activeVersionId,
            connectors,
            description: entry.meta?.description ?? '',
            category: entry.meta?.category ?? 'other',
            tags: entry.meta?.tags ?? [],
            ...(thumbnail ? { thumbnail } : {}),
            ...(entry.lineage ? { lineage: entry.lineage } : {}),
            ...(entry.ancestry?.length ? { history: entry.ancestry } : {}),
            ...(entry.chat?.length ? { chat: entry.chat } : {})
          },
          scope
        )
        return { connectors, payload: (payload ?? { kind: 'widget', title }) as unknown as AssetPayload }
      },
      stamp: async (origin) => {
        const { stampLibraryEntryOrigin, stampWidgetRecordOrigin } = await import('~/widgets/db')
        const { bumpWidgetOriginTick } = await import('~/composables/widgets/useWidgetOriginTick')
        await Promise.all([
          stampLibraryEntryOrigin(entry.id, origin).catch(() => {}),
          stampWidgetRecordOrigin(widget.id, origin).catch(() => {})
        ])
        bumpWidgetOriginTick()
      }
    })
  }

  /**
   * Share a screen straight off its tab. The library copy is made FIRST and its
   * payload is what gets shared — capturing a screen walks every widget's code out
   * of IndexedDB, and doing it once for the record and again for the listing would
   * read the whole screen twice for no reason. A failed save stops the share
   * rather than falling back to a provenance-less one: silently forking a new
   * lineage every time is worse than saying the save failed.
   */
  async function shareLiveScreen(dashboard: Dashboard) {
    if (!requireAccount()) return
    const entry = await saveScreen(dashboard).catch(() => null)
    if (!entry) {
      notify({ level: 'info', title: t('library.screens.nothingToSave') })
      return
    }
    share({
      kind: 'screen',
      title: dashboard.name,
      widgetCount: entry.screen.widgets.length,
      origin: entry.origin ?? null,
      build: () => ({
        payload: { kind: 'screen', ...entry.screen, title: dashboard.name } as AssetPayload,
        connectors: detectPayloadConnectors([entry.screen])
      }),
      stamp: async (origin, meta) => {
        await stampScreenOrigin(entry.id, origin, {
          description: meta.description,
          category: meta.category,
          tags: meta.tags
        }).catch(() => {})
      },
      createdNote: t('marketplace.publish.savedCopy')
    })
  }

  /** Share a whole workspace — every screen in it — from the rail. Same
   *  save-first-then-share-that reasoning as a screen, times N screens. */
  async function shareLiveWorkspace(workspace: Workspace) {
    if (!requireAccount()) return
    const entry = await saveWorkspace(workspace).catch(() => null)
    if (!entry) {
      notify({ level: 'info', title: t('library.workspaces.nothingToSave') })
      return
    }
    share({
      kind: 'workspace',
      title: workspace.name,
      widgetCount: countWidgets(entry.screens),
      screenCount: entry.screens.length,
      origin: entry.origin ?? null,
      build: () => ({
        payload: {
          kind: 'workspace',
          title: workspace.name,
          ...(workspace.icon ? { icon: workspace.icon } : {}),
          screens: entry.screens
        } as AssetPayload,
        connectors: detectPayloadConnectors(entry.screens)
      }),
      stamp: async (origin, meta) => {
        await stampWorkspaceOrigin(entry.id, origin, {
          description: meta.description,
          category: meta.category,
          tags: meta.tags
        }).catch(() => {})
      },
      createdNote: t('marketplace.publish.savedCopy')
    })
  }

  /**
   * Reshare a live widget to the community feed only — a new post, not a new
   * marketplace version. Starters keep their preview modal; code widgets attach
   * the library entry as a widget artifact.
   */
  async function shareCanvasCommunity(widget: { id: string; title: string }) {
    if (!requireAccount()) return
    const entry = await saveWidgetToLibrary(widget.id, widget.title).catch(() => null)
    if (!entry) {
      notify({ level: 'error', title: t('widget.shareToCommunityNoCode') })
      return
    }
    if (isCompiledWidget(entry)) {
      notify({ level: 'error', title: t('marketplace.publish.compiledCannotRepublish') })
      return
    }
    const title = widget.title.trim() || entry.title
    const code = entry.versions.find((v) => v.id === entry.activeVersionId)?.code ?? ''
    if (sharePostFromCode(title, code, entry, widget.id)) return
    sharePost({ kind: 'other', title, entry, widgetId: widget.id })
  }

  return {
    request,
    open,
    share,
    close,
    postRequest,
    postOpen,
    sharePost,
    closePost,
    shareLibraryWidget,
    originIsMine,
    shareCanvasWidget,
    shareCanvasCommunity,
    shareLiveScreen,
    shareLiveWorkspace
  }
}
