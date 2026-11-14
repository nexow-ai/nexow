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
import { isCompiledWidget, type MaybeCompiled } from '~/widgets/compiled'
import { buildFeedEndpoints, type FeedEndpointDraft } from '~/widgets/dataFeedPublish'
import type { WidgetDataCall } from '~/widgets/dataSignature'
import { PROVIDERS } from '~/connections'
import { notify } from '~/utils/notify'
// Static, not dynamic: useWidgetLibrary, useWidgetThumbnails and useWidgetDataCalls
// already import this module, so it costs nothing, and a dynamic import of it has been
// seen to resolve to an unmocked copy under test.
import { getThumbnail, getWidgetRecord, type LibraryEntry, type WidgetVersion } from '~/widgets/db'
import { scannableCode } from '~/widgets/files'
import { needsDiscoveryMeta } from '~/composables/widgets/useWidgetMeta'
import { activeCommitNumber } from '~/widgets/commit'
import { commitIdOf } from '~/widgets/commitId'
import type { PublicCommit } from '~/widgets/history'
import { loadHostedPicture, versionPicture, type VersionPicture, type VersionPictureOptions } from '~/marketplace/versionPicture'
import { fitListingPicture, mosaicPicture, screensPicture } from '~/marketplace/layoutPicture'
import { useScreenPictures } from '~/composables/library/useScreenPictures'
import { shouldPictureScreen } from '~/widgets/dashboards/screenPictures'
import { useVersionThumbUrl } from '~/composables/widgets/useVersionThumbUrl'
import { isCloudMode } from '~/sync/mode'

/** What the version being published looks like, for the door to show and ship. */
export interface SharePreview {
  picture?: VersionPicture
}

/** Whatever holds the version being published: a widget record or a library entry. */
interface PictureHolder {
  versions: WidgetVersion[]
  activeVersionId: string | null
  ancestry?: PublicCommit[]
}

/** What a share publishes: the payload and the listing's connector facets. */
export interface ShareBuild {
  payload: AssetPayload
  connectors: string[]
}

/** Everything the host needs to render the dialog and publish what it collects. */
export interface ShareRequest extends SharePreview {
  kind: AssetKind
  title: string
  /** Overrides the dialog's computed count line. */
  summary?: string
  widgetCount: number
  screenCount?: number
  description?: string
  category?: string
  /** True when `category` is one the author already picked (WidgetMeta.categoryByAuthor). */
  categoryByAuthor?: boolean
  /** Discovery metadata is still being generated; the dialog's suggestion lands later. */
  categoryPending?: boolean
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
   *  said how much of it should travel. May wait for work the share started in the
   *  background (a canvas widget's library copy and thumbnail); null means that work
   *  failed and there is nothing safe to publish. */
  build: (scope: WidgetPublishScope) => ShareBuild | null | Promise<ShareBuild | null>
  /** Persist the provenance stamp onto whatever local record backs this share, so
   *  the NEXT publish continues the lineage instead of forking one. */
  stamp?: (origin: AssetOrigin, meta: ShareMeta) => Promise<void>
  /** Shown once the share succeeds, when the share also created something local. */
  createdNote?: string
}

/** A community post preview — websites, photos, videos and other non-code starters. */
export interface SharePostRequest extends SharePreview {
  /** Never 'code' or 'file' (those post as 'other', a widget post), never 'phone' or 'pc'
   *  (refused before a post opens). */
  kind: Exclude<WidgetPublishKind, 'code' | 'file' | 'phone' | 'pc'>
  title: string
  url?: string
  imageUrl?: string
  entry?: LibraryEntry
  /** The library copy still being written, when the post opened before it was ready
   *  (a live canvas widget). The modal waits for it only when it needs it: to build a
   *  widget post, or to stamp the copy after posting. */
  entryReady?: Promise<LibraryEntry | null>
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
  const screenPictures = import.meta.client ? useScreenPictures() : null
  const { captureThumbnailFor, thumbnailFor, replaceVersionThumb } = useWidgetThumbnails()
  const { userId } = useAuth()
  const versionThumbUrl = useVersionThumbUrl()
  const { ensureWidgetMeta, setAuthorCategory } = useWidgetMeta()

  /** The preview already stored for an id (a canvas widget or a library entry): the
   *  in-memory mirror first, then the store itself, since the mirror loads lazily. */
  async function storedThumbnail(id: string): Promise<string | null> {
    return thumbnailFor(id) ?? (await getThumbnail(id).catch(() => undefined))?.dataUrl ?? null
  }

  /**
   * The picture of the version `holder` runs, for a publish door (~/marketplace/versionPicture).
   * The uploaded picture is read only in cloud storage: privacy mode never uploads one, and
   * reading it would still tell the cloud which commit is being looked at. A version with no
   * author stamp was made here before stamping, so its picture is in this account's folder.
   */
  function versionPictureFor(
    holder: PictureHolder,
    opts: Pick<VersionPictureOptions, 'stored' | 'capture' | 'autoCapture'> & {
      /** The live canvas widget being photographed: a Retake replaces the uploaded picture
       *  only while it still runs this version. */
      widgetId?: string
    }
  ): VersionPicture {
    const { widgetId, ...picture } = opts
    const active = holder.versions.find((v) => v.id === holder.activeVersionId) ?? holder.versions.at(-1)
    const url = active && isCloudMode()
      ? versionThumbUrl(active.provenance?.authorId ?? userId.value, commitIdOf(active))
      : null
    const commit = active ? { commitId: commitIdOf(active), author: active.provenance?.authorId } : null
    return versionPicture({
      ...picture,
      hosted: url ? () => loadHostedPicture(url) : null,
      version: activeCommitNumber(holder),
      onRetake: commit
        ? (shot) => { void replaceVersionThumb(shot, commit, widgetId).catch(() => {}) }
        : null
    })
  }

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
    widgetId?: string,
    entryReady?: Promise<LibraryEntry | null>
  ): boolean {
    const kind = widgetPublishKind(code)
    // An uploaded file posts like a program does — as a widget post with its picture (the
    // file's own thumbnail) — it just can't be SOLD (refuseSale).
    if (kind === 'code' || kind === 'file') return false
    // A phone or a PC is a billed resource bound to one account: never a post, never a
    // listing.
    if (kind === 'phone' || kind === 'pc') {
      notify({ level: 'warn', title: boundRefusal(kind), force: true })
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
      ...(entryReady ? { entryReady } : {}),
      ...(widgetId ? { widgetId } : {})
    })
    return true
  }

  /** The code a library entry runs: its active version, else its newest. */
  function entryCode(entry: LibraryEntry): string {
    return entry.versions.find((v) => v.id === entry.activeVersionId)?.code
      ?? entry.versions.at(-1)?.code
      ?? ''
  }

  /**
   * Refuse to SELL what is not the author's to sell, out loud. Republishing someone's
   * COMPILED program is exactly what publishing it compiled said no to; a starter (a
   * website, a photo, a video) wraps someone else's content; a phone is a billed
   * resource bound to one account. True when refused.
   */
  function refuseSale(subject: MaybeCompiled, code: string): boolean {
    if (isCompiledWidget(subject)) {
      notify({ level: 'error', title: t('marketplace.publish.compiledCannotRepublish') })
      return true
    }
    const kind = widgetPublishKind(code)
    if (kind === 'code') return false
    notify({
      level: 'warn',
      title: kind === 'phone' || kind === 'pc' ? boundRefusal(kind) : t('widget.sell.starterRefused'),
      force: true
    })
    return true
  }

  /** Why a phone or a PC can't go anywhere: it is the author's billed machine. */
  function boundRefusal(kind: 'phone' | 'pc'): string {
    return kind === 'phone' ? t('phones.share.refused') : t('widget.pc.shareRefused')
  }

  /** Library row, marketplace icon: true when the entry may go on to the Sell dialog. */
  function canSellLibraryWidget(entry: LibraryEntry): boolean {
    if (!requireAccount()) return false
    return !refuseSale(entry, entryCode(entry))
  }

  /**
   * Library row, community icon: the free post. Starters keep their own preview. There is
   * no live widget to photograph, so the row hands over `capture` (an off-screen mount),
   * used when the entry has no picture yet and on Retake.
   */
  function postLibraryWidget(entry: LibraryEntry, capture?: () => Promise<string | null>) {
    if (!requireAccount()) return
    if (isCompiledWidget(entry)) {
      notify({ level: 'error', title: t('marketplace.publish.compiledCannotRepublish') })
      return
    }
    if (sharePostFromCode(entry.title, entryCode(entry), entry)) return
    sharePost({
      kind: 'other',
      title: entry.title,
      entry,
      picture: versionPictureFor(entry, {
        stored: thumbnailFor(entry.id) ?? null,
        capture: capture ?? null,
        autoCapture: 'when-missing'
      })
    })
  }

  /**
   * The widget's stored record, read rather than archived. Everything both doors need
   * to open on (its code, origin, counts) is already in it, so neither has to wait for
   * a library write first.
   */
  async function readCanvasWidget(widgetId: string) {
    const rec = await getWidgetRecord(widgetId).catch(() => undefined)
    if (!rec?.versions.length) {
      notify({ level: 'error', title: t('widget.shareToCommunityNoCode') })
      return null
    }
    const code = rec.versions.find((v) => v.id === rec.activeVersionId)?.code ?? rec.versions.at(-1)?.code ?? ''
    return { rec, code }
  }

  /**
   * SELL a widget that is live on the canvas (the marketplace icon).
   *
   * Opens at once. It used to archive the widget to the library and then capture its
   * thumbnail (a 1.2 s settle at the very least, up to 6 s) BEFORE the dialog appeared.
   * Both still happen, because the library entry, not the canvas box, carries the
   * widget's history and origin stamp, and the picture is the listing's card, but they
   * run while the author fills the form, and only the publish waits for them.
   */
  async function shareCanvasWidget(widget: { id: string; title: string }) {
    if (!requireAccount()) return
    const read = await readCanvasWidget(widget.id)
    if (!read) return
    const { rec, code } = read
    if (refuseSale(rec, code)) return
    const title = widget.title.trim() || t('marketplace.kinds.widget')
    const prepared = saveWidgetToLibrary(widget.id, widget.title).catch(() => null)
    // The mosaic/catalogue picture, captured from the still-live canvas widget while it's
    // right here. The dialog opens on the preview already stored and improves on it as
    // better ones land; the listing ships the one the author confirmed.
    const picture = versionPictureFor(rec, {
      stored: await storedThumbnail(widget.id),
      capture: () => captureThumbnailFor(widget.id),
      autoCapture: 'always',
      widgetId: widget.id
    })
    // What this widget actually reads. Hydrated first so a widget that hasn't
    // re-run since the last reload still offers its recorded calls: the author
    // may well build on one machine and publish from another. (One record read.)
    const calls = useWidgetDataCalls()
    await calls.hydrateFor(widget.id).catch(() => {})
    const dataCalls = calls.listFor(widget.id)
    // What the author chose in the dialog — read again once the publish lands (stamp).
    let publishedScope: WidgetPublishScope | null = null
    // The archived entry, once `build` has waited for it; `stamp` runs after `build`.
    let archivedEntry: LibraryEntry | null = null
    // A widget with no discovery metadata yet gets it generated now, so the dialog's
    // category picker lands on a real suggestion instead of a silent 'other'.
    const metaMissing = needsDiscoveryMeta(rec.meta)
    share({
      kind: 'widget',
      title,
      isWebsite: !!readEmbedWidget(code),
      summary: t('marketplace.publish.summaryWidget'),
      widgetCount: 1,
      description: rec.meta?.description,
      category: rec.meta?.category,
      categoryByAuthor: rec.meta?.categoryByAuthor === true,
      categoryPending: metaMissing,
      tags: rec.meta?.tags,
      origin: rec.origin ?? null,
      versionCount: rec.versions.length,
      chatCount: rec.chat?.length ?? 0,
      dataFeedEndpoints: feedEndpointsFor(dataCalls),
      dataFeedLineageId: rec.lineage?.id,
      picture,
      build: async (scope: WidgetPublishScope) => {
        publishedScope = scope
        const [archived, thumbnail] = await Promise.all([prepared, picture.settled()])
        // No library copy means no lineage to hang the listing on. Refusing beats
        // silently forking a new one on every publish.
        if (!archived) return null
        archivedEntry = archived
        // The whole tree: a listing's connector facets must declare a venue named in
        // lib/data.js exactly as one named in index.js.
        const code = scannableCode(archived.versions.find((v) => v.id === archived.activeVersionId))
        const connectors = detectWidgetConnectors(code)
        // Projected here rather than uploaded whole: what the author didn't tick
        // never leaves the device, and the server sanitizer is the second lock on
        // the same door rather than the only one.
        const payload = publishWidgetArtifact(
          {
            kind: 'widget',
            title,
            versions: archived.versions,
            activeVersionId: archived.activeVersionId,
            connectors,
            description: archived.meta?.description ?? '',
            category: archived.meta?.category ?? 'other',
            tags: archived.meta?.tags ?? [],
            ...(thumbnail ? { thumbnail } : {}),
            ...(archived.icon ? { icon: archived.icon } : {}),
            ...(archived.lineage ? { lineage: archived.lineage } : {}),
            ...(archived.ancestry?.length ? { history: archived.ancestry } : {}),
            ...(archived.chat?.length ? { chat: archived.chat } : {})
          },
          scope
        )
        return { connectors, payload: (payload ?? { kind: 'widget', title }) as unknown as AssetPayload }
      },
      stamp: async (origin, meta) => {
        const entry = archivedEntry as LibraryEntry | null
        if (!entry) return
        const { setLibraryEntryCategory, stampLibraryEntryOrigin, stampWidgetRecordOrigin } = await import('~/widgets/db')
        const { bumpWidgetOriginTick } = await import('~/composables/widgets/useWidgetOriginTick')
        await Promise.all([
          stampLibraryEntryOrigin(entry.id, origin).catch(() => {}),
          stampWidgetRecordOrigin(widget.id, origin).catch(() => {})
        ])
        // The category the author confirmed is theirs now: the next publish starts from
        // it, and the metadata refresh after a code change keeps it.
        await Promise.all([
          setLibraryEntryCategory(entry.id, meta.category).catch(() => {}),
          setAuthorCategory(widget.id, meta.category).catch(() => {})
        ])
        bumpWidgetOriginTick()
        // Open the widget's public repo at what was published, and push its whole local
        // history into it — the listing is a release; the repo is the widget's live history.
        if (entry.lineage) {
          const { publishWidgetRepo, repoForPublish } = await import('~/widgets/repo/sync')
          const repo = repoForPublish(publishedScope, (origin as { priceUsdc?: number }).priceUsdc ? true : false)
          void publishWidgetRepo({
            widgetId: widget.id,
            lineage: entry.lineage,
            versions: entry.versions,
            activeVersionId: entry.activeVersionId,
            ...(publishedScope?.chat && entry.chat ? { chat: entry.chat } : {}),
            ...repo,
            allVersions: publishedScope?.versions === 'all',
            title,
            ...(entry.icon ? { icon: entry.icon } : {})
          }).catch((err) => console.warn('[repo] publish sync skipped', err))
        }
      }
    })
    if (metaMissing) {
      const opened = request.value
      void ensureWidgetMeta(widget.id, title).then((meta) => {
        // Only onto the dialog that asked: a newer share replaced the request.
        const current = request.value
        if (!current || current !== opened) return
        request.value = {
          ...current,
          categoryPending: false,
          ...(meta
            ? {
                description: current.description || meta.description,
                category: meta.category,
                categoryByAuthor: meta.categoryByAuthor === true,
                tags: current.tags?.length ? current.tags : meta.tags
              }
            : {})
        }
      }).catch(() => {
        if (request.value === opened && request.value) request.value = { ...request.value, categoryPending: false }
      })
    }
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
    // The screen's own picture (its background shot) when it has one, else the drawing.
    const shot = screenPictures?.pictureForScreen(dashboard.id)
    const picture = shot ? versionPicture({ stored: shot }) : screensPicture([entry.screen])
    share({
      kind: 'screen',
      title: dashboard.name,
      widgetCount: entry.screen.widgets.length,
      origin: entry.origin ?? null,
      picture,
      // What the dialog shows ships with the listing (within the listing's picture budget).
      build: async () => {
        const thumbnail = await fitListingPicture(await picture.settled())
        return {
          payload: { kind: 'screen', ...entry.screen, title: dashboard.name, ...(thumbnail ? { thumbnail } : {}) } as AssetPayload,
          connectors: detectPayloadConnectors([entry.screen])
        }
      },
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
    // Its screens' own pictures as one mosaic; the drawing when none was ever shot.
    const cells = workspace.dashboards
      .filter(shouldPictureScreen)
      .slice(0, 4)
      .map((d) => ({ picture: screenPictures?.pictureForScreen(d.id) ?? null, title: d.name }))
    const picture = mosaicPicture(cells, entry.screens)
    share({
      kind: 'workspace',
      title: workspace.name,
      widgetCount: countWidgets(entry.screens),
      screenCount: entry.screens.length,
      origin: entry.origin ?? null,
      picture,
      build: async () => {
        const thumbnail = await fitListingPicture(await picture.settled())
        return {
          payload: {
            kind: 'workspace',
            title: workspace.name,
            ...(workspace.icon ? { icon: workspace.icon } : {}),
            screens: entry.screens,
            ...(thumbnail ? { thumbnail } : {})
          } as AssetPayload,
          connectors: detectPayloadConnectors(entry.screens)
        }
      },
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
   * POST a live widget to the community feed for free (the community icon): a new
   * post, not a marketplace version. Starters keep their preview modal; code widgets
   * attach the library entry as a widget artifact.
   *
   * Opens at once, like the Sell door: the library copy is written while the author
   * types, and the post waits for it only on Post.
   */
  async function shareCanvasCommunity(widget: { id: string; title: string }) {
    if (!requireAccount()) return
    const read = await readCanvasWidget(widget.id)
    if (!read) return
    const { rec, code } = read
    if (isCompiledWidget(rec)) {
      notify({ level: 'error', title: t('marketplace.publish.compiledCannotRepublish') })
      return
    }
    const title = widget.title.trim() || t('marketplace.kinds.widget')
    const entryReady = saveWidgetToLibrary(widget.id, widget.title).catch(() => null)
    if (sharePostFromCode(title, code, undefined, widget.id, entryReady)) return
    // The post's picture, the same way the Sell door gets it.
    sharePost({
      kind: 'other',
      title,
      entryReady,
      widgetId: widget.id,
      picture: versionPictureFor(rec, {
        stored: await storedThumbnail(widget.id),
        capture: () => captureThumbnailFor(widget.id),
        autoCapture: 'always',
        widgetId: widget.id
      })
    })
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
    canSellLibraryWidget,
    postLibraryWidget,
    versionPictureFor,
    originIsMine,
    shareCanvasWidget,
    shareCanvasCommunity,
    shareLiveScreen,
    shareLiveWorkspace
  }
}
