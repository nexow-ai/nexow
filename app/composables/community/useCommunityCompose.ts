// The Community composer: publish a post (text + up to 8 image/video files,
// optionally a widget) to the signed-in user's own profile feed. It writes the
// same profile_posts / profile_post_media rows + storage layout as
// useProfileFeed.createPost, but standalone (no owner-feed load / realtime side
// effects) since the Community panel only needs to publish and then refresh the
// aggregated feed.
//
// Posting here is a COMMUNITY act: a widget attachment rides the post as an
// artifact and never mints a marketplace asset. Listing in the marketplace is
// the library's separate, explicit "Publish to marketplace" action.
//
// Draft state is shared via useState so the widget context menu ("Send image /
// data to new post") and CommunityComposer talk to one draft.

import { getCurrentInstance } from 'vue'
import type { Database, Json } from '~/types/database.types'
import { uploadWithProgress } from '~/utils/storageUploadProgress'
import { collectAssetPointers } from '~/widgets/assets'
import { publishAssetCopies } from '~/widgets/assetStore'
import type { PostArtifact } from '~/types/profileFeed'
import type { LibraryEntry } from '~/widgets/db'
import { getWidgetState, setLibraryEntryCategory } from '~/widgets/db'
import { normalizeWidgetCategory } from '~/codegen/metaContract'
import { generateMeta, needsDiscoveryMeta } from '~/composables/widgets/useWidgetMeta'
import { scannableCode } from '~/widgets/files'
import { feedWidgetArtifact } from '~/utils/community/widgetArtifact'
import { detectWidgetConnectors } from '~/composables/marketplace/useAssetPublish'
import { useWidgetCapture } from '~/composables/widgets/useWidgetCapture'
import { useWidgetConnections } from '~/composables/widgets/useWidgetConnections'
import { asPostVisibility, type PostVisibility } from '~/utils/community/postVisibility'
import { mentionsNexow } from '~/utils/community/nexowMention'
import { extractFirstLink } from '~/utils/community/textTokens'
import type { PostLinkArtifact } from '~/utils/community/postLink'
import { notify } from '~/utils/notify'
import { usePostVideoPosters, withinPosterWait } from '~/composables/community/usePostVideoPosters'

type MediaKind = 'image' | 'video'

const MAX_FILES = 8

function mediaKind(file: File): MediaKind | null {
  if (file.type.startsWith('image/')) return 'image'
  if (file.type.startsWith('video/')) return 'video'
  return null
}

function slug(title: string | undefined, fallback: string): string {
  const base = (title ?? '').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
  return base || fallback
}

async function dataUrlToFile(dataUrl: string, filename: string): Promise<File> {
  const res = await fetch(dataUrl)
  const blob = await res.blob()
  return new File([blob], filename, { type: blob.type || 'image/png' })
}

export function useCommunityCompose() {
  // useI18n() only works in a component's setup; the Copilot (and Kwami) post through
  // this composable from a tool call, outside one. The global instance is the same
  // composer — the app has no component-local messages.
  const i18n = getCurrentInstance()
    ? useI18n({ useScope: 'global' })
    : (useNuxtApp().$i18n as unknown as { t: (key: string, named?: Record<string, unknown>) => string })
  const t = i18n.t as (key: string, named?: Record<string, unknown>) => string
  const supabase = useSupabaseClient<Database>()
  const posters = usePostVideoPosters()
  const auth = useAuth()
  const { requestCompose } = useCommunity()
  const capture = useWidgetCapture()

  const body = useState('nexow-community-compose-body', () => '')
  const files = useState<File[]>('nexow-community-compose-files', () => [])
  const artifact = useState<PostArtifact | null>('nexow-community-compose-artifact', () => null)
  // Audience for the next post. null = follow the account default (Account →
  // Privacy); picking a tier in the composer overrides it for this draft only.
  const visibilityOverride = useState<PostVisibility | null>('nexow-community-compose-visibility', () => null)
  const visibility = computed<PostVisibility>({
    get: () => visibilityOverride.value
      ?? asPostVisibility(auth.profile.value?.default_post_visibility),
    set: (value) => { visibilityOverride.value = value }
  })
  const posting = ref(false)
  /** Share of the post's media sent while publishing, 0..1 (null when nothing is uploading). */
  const uploadProgress = ref<number | null>(null)

  const canPost = computed(() =>
    !posting.value && (!!body.value.trim() || files.value.length > 0 || !!artifact.value)
  )

  function addFiles(list: File[]) {
    files.value = [...files.value, ...list].slice(0, MAX_FILES)
  }

  function removeFile(index: number) {
    files.value = files.value.filter((_, i) => i !== index)
  }

  // --- Link preview (WhatsApp-style) ----------------------------------------
  // The first URL in the draft unfurls into a removable preview card. Shared
  // useState (like the rest of the draft) so the card survives panel remounts.
  // The DISMISSED url is remembered so removing the card doesn't turn into a
  // fetch/show loop on the next keystroke — repasting a different URL re-offers.
  const linkPreview = useState<PostLinkArtifact | null>('nexow-community-compose-link', () => null)
  const linkPreviewLoading = ref(false)
  const dismissedLinkUrl = useState<string | null>('nexow-community-compose-link-dismissed', () => null)
  // The in-flight unfurl, so submit() can AWAIT a fetch the debounce already
  // started instead of racing it — pasting a URL and hitting Post immediately
  // must still ship the card (see submit).
  let linkFetch: { url: string; promise: Promise<void> } | null = null

  /** Unfurl `url` and (when `keepIf` still holds after the round trip) stage it
   *  as the draft's card. `keepIf` exists because the two callers disagree about
   *  staleness: the live refresh must drop a result whose URL was edited out of
   *  the draft meanwhile, while submit — whose text is already captured — wants
   *  the result unconditionally (the vanish animation clears `body` mid-flight). */
  function fetchLinkPreview(url: string, keepIf: () => boolean): Promise<void> {
    if (linkFetch?.url === url) return linkFetch.promise
    if (!auth.userId.value) return Promise.resolve()
    linkPreviewLoading.value = true
    const promise = (async () => {
      try {
        const preview = await $fetch<Omit<PostLinkArtifact, 'kind'>>('/api/boards/resolve-link', {
          method: 'POST',
          body: { url }
        })
        if (keepIf()) {
          linkPreview.value = { kind: 'link', ...preview, url }
          dismissedLinkUrl.value = null
        }
      } catch {
        // Invalid/blocked URL: no card, the text still renders as a clickable link.
      } finally {
        if (linkFetch?.url === url) linkFetch = null
        linkPreviewLoading.value = false
      }
    })()
    linkFetch = { url, promise }
    return promise
  }

  /** Sync the preview card to the draft's first URL — called by the composer on
   *  (debounced) body changes. Unfurls server-side (SSRF-gated); a page that
   *  blocks unfurlers still yields a bare url+provider card. */
  function refreshLinkPreview(): Promise<void> {
    const url = extractFirstLink(body.value)
    if (!url) {
      linkPreview.value = null
      dismissedLinkUrl.value = null
      return Promise.resolve()
    }
    if (url === dismissedLinkUrl.value || url === linkPreview.value?.url) return Promise.resolve()
    return fetchLinkPreview(url, () => extractFirstLink(body.value) === url)
  }

  /** "Remove preview" (the card's X): the post ships as plain text. */
  function dismissLinkPreview() {
    dismissedLinkUrl.value = linkPreview.value?.url ?? extractFirstLink(body.value)
    linkPreview.value = null
  }

  const { usageFor } = useWidgetConnections()

  /** Venue ids the widget uses, stamped on the artifact so viewers don't have to
   *  rediscover them. Static scan of the active code, plus — when the widget is
   *  shared from a live dashboard instance — the venues its runtime actually
   *  resolved to (catches auto-detected providers the scan can't see). */
  function detectConnectors(entry: LibraryEntry, sourceWidgetId?: string): string[] {
    const ids = new Set<string>()
    if (sourceWidgetId) for (const u of usageFor(sourceWidgetId)) ids.add(u.venueId)
    const code = scannableCode(entry.versions.find((v) => v.id === entry.activeVersionId))
    for (const id of detectWidgetConnectors(code)) ids.add(id)
    return [...ids]
  }

  const { ensureWidgetMeta, setAuthorCategory } = useWidgetMeta()
  /** True while discovery metadata is being AI-completed for the attachment. */
  const metaPending = ref(false)
  /**
   * The attachment's category story. `suggested` is the metadata model's pick (it wears
   * a sparkle in the picker); `entryId` / `sourceWidgetId` are where the chosen category
   * is written back once the post lands — the library entry and, when attached from a
   * live widget, its record — so the next publish starts from the author's choice.
   */
  const attachedCategory = useState<{
    suggested: string | null
    entryId: string | null
    sourceWidgetId: string | null
  } | null>('nexow-community-compose-category', () => null)

  /** Attach a saved library widget as the post's shareable artifact. Discovery
   *  metadata (description/category/tags) prefills from the entry or the source
   *  widget — AI-completed on the spot when missing — and stays editable in the
   *  composer until the post ships. */
  function attachWidget(entry: LibraryEntry, opts?: { sourceWidgetId?: string }) {
    const byAuthor = entry.meta?.categoryByAuthor === true
    artifact.value = {
      kind: 'widget',
      title: entry.title,
      versions: entry.versions,
      activeVersionId: entry.activeVersionId,
      connectors: detectConnectors(entry, opts?.sourceWidgetId),
      description: entry.meta?.description ?? '',
      category: normalizeWidgetCategory(entry.meta?.category),
      tags: entry.meta?.tags ?? []
    }
    attachedCategory.value = {
      suggested: !byAuthor && entry.meta?.category ? normalizeWidgetCategory(entry.meta.category) : null,
      entryId: entry.id,
      sourceWidgetId: opts?.sourceWidgetId ?? null
    }
    // Backfill: entries/widgets predating metadata get theirs generated now, so the
    // author picks from a real suggestion instead of a silent 'other'.
    if (!needsDiscoveryMeta(entry.meta)) return
    const active = entry.versions.find((v) => v.id === entry.activeVersionId) ?? entry.versions[entry.versions.length - 1]
    metaPending.value = true
    const generated = opts?.sourceWidgetId
      ? ensureWidgetMeta(opts.sourceWidgetId, entry.title)
      : active
        ? generateMeta({ title: entry.title, prompt: active.prompt, code: scannableCode(active) })
        : Promise.resolve(null)
    void generated
      .then((meta) => {
        if (!meta) return
        const current = artifact.value
        // Only onto the attachment that asked (a different widget may be attached now).
        if (current?.kind !== 'widget' || attachedCategory.value?.entryId !== entry.id) return
        const keepCategory = byAuthor || current.category !== normalizeWidgetCategory(entry.meta?.category)
        artifact.value = {
          ...current,
          description: current.description || meta.description,
          category: keepCategory ? current.category : normalizeWidgetCategory(meta.category),
          tags: current.tags?.length ? current.tags : meta.tags
        }
        const story = attachedCategory.value
        if (!byAuthor && story) attachedCategory.value = { ...story, suggested: normalizeWidgetCategory(meta.category) }
      })
      .catch(() => {})
      .finally(() => {
        metaPending.value = false
      })
  }

  /** Author edits to the attachment's discovery metadata (composer fields). */
  function updateArtifactMeta(patch: { description?: string; category?: string; tags?: string[] }) {
    if (artifact.value?.kind !== 'widget') return
    const next = patch.category === undefined ? patch : { ...patch, category: normalizeWidgetCategory(patch.category) }
    artifact.value = { ...artifact.value, ...next }
  }

  /** What the picker should mark as the model's pick, if anything. */
  const suggestedCategory = computed(() => attachedCategory.value?.suggested ?? null)

  /** The posted widget's category is the author's now (WidgetMeta.categoryByAuthor). */
  async function rememberCategory(category: string) {
    const target = attachedCategory.value
    if (!target) return
    await Promise.all([
      target.entryId ? setLibraryEntryCategory(target.entryId, category).catch(() => {}) : Promise.resolve(),
      target.sourceWidgetId ? setAuthorCategory(target.sourceWidgetId, category).catch(() => {}) : Promise.resolve()
    ])
  }

  /** The mosaic tile's picture, captured by the composer right after attaching (see
   *  ThumbnailStage) — best-effort, so a failed/slow capture just leaves the tile on
   *  its placeholder card rather than blocking the post. Ignored if the attachment
   *  changed (a different widget, or cleared) while the capture was in flight. */
  function setArtifactThumbnail(dataUrl: string, forVersionId: string | null) {
    if (artifact.value?.kind !== 'widget' || artifact.value.activeVersionId !== forVersionId) return
    artifact.value = { ...artifact.value, thumbnail: dataUrl }
  }

  function clearArtifact() {
    artifact.value = null
    attachedCategory.value = null
  }

  function reset() {
    body.value = ''
    files.value = []
    artifact.value = null
    attachedCategory.value = null
    visibilityOverride.value = null
    linkPreview.value = null
    dismissedLinkUrl.value = null
  }

  function open() {
    requestCompose()
  }

  /** Stage an already-rasterized PNG in the composer (shared by widget + group sends). */
  async function stageImage(opts: { dataUrl: string, title?: string, fallback?: string }) {
    open()
    const file = await dataUrlToFile(opts.dataUrl, `${slug(opts.title, opts.fallback ?? 'widget')}.png`)
    addFiles([file])
    notify({ level: 'success', title: t('community.compose.stagedImage', { name: opts.title || t('community.compose.widget') }) })
  }

  /** "Post to Community" from a chat room's Share menu: title + description +
   *  the room's public link become the draft text, and the cover (image or
   *  video) is fetched and staged as real post media — not a link-preview
   *  card, so a video cover plays inline instead of sitting behind a static
   *  thumbnail. The room URL would otherwise trigger the composer's own
   *  debounced auto-unfurl (refreshLinkPreview) and produce a second, mostly
   *  duplicate card repeating the same title/thumbnail — pre-marking it
   *  dismissed (the same mechanism a real dismiss click uses) suppresses
   *  that without touching the URL's plain-text visibility in the body. */
  async function shareRoomAnnouncement(room: {
    title: string
    description: string | null
    coverUrl: string | null
    coverKind: 'image' | 'video' | null
    url: string
  }) {
    open()
    const parts = [room.title]
    if (room.description) parts.push(room.description)
    parts.push(room.url)
    body.value = parts.join('\n\n')
    dismissedLinkUrl.value = room.url
    linkPreview.value = null
    if (room.coverUrl) {
      try {
        const ext = room.coverKind === 'video' ? 'mp4' : 'jpg'
        const file = await dataUrlToFile(room.coverUrl, `${slug(room.title, 'room')}.${ext}`)
        addFiles([file])
      } catch {
        // Cover fetch failed — the post still ships with title/description/link staged.
      }
    }
    notify({ level: 'success', title: t('community.compose.stagedRoom', { name: room.title }) })
  }

  /** "Send image to new post": rasterize the widget and stage it as media. */
  async function sendWidgetImage(widget: { id: string, title?: string }) {
    try {
      const { dataUrl } = await capture.snapshotWidget({ id: widget.id })
      await stageImage({ dataUrl, title: widget.title })
    }
    catch {
      notify({ level: 'error', title: t('community.compose.sendError') })
    }
  }

  /** "Send data to new post": read the widget's host-visible state and stage it as JSON text. */
  async function sendWidgetData(widget: { id: string, title?: string }) {
    open()
    try {
      const state = await getWidgetState(widget.id).catch(() => ({}))
      const payload = { widget: { id: widget.id, title: widget.title ?? '' }, state }
      const json = JSON.stringify(payload, null, 2)
      const block = widget.title ? `${widget.title}\n\n${json}` : json
      body.value = body.value.trim() ? `${body.value.trim()}\n\n---\n\n${block}` : block
      notify({ level: 'success', title: t('community.compose.stagedData', { name: widget.title || t('community.compose.widget') }) })
    }
    catch {
      notify({ level: 'error', title: t('community.compose.sendError') })
    }
  }

  /**
   * Insert a post from an explicit draft. Does not read or reset the composer
   * state — the share-from-widget preview modal posts this way so an in-progress
   * community draft is left alone.
   */
  async function publishDirect(input: {
    body: string
    files?: File[]
    artifact?: PostArtifact | null
    link?: PostLinkArtifact | null
  }): Promise<{ error?: string; postId?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    const text = input.body.trim()
    const media = (input.files ?? []).slice(0, MAX_FILES)
    const attached = input.artifact ?? null
    const link = input.link ?? null
    if (!text && !media.length && !attached && !link) return { error: 'empty' }

    const kinds = media.map(mediaKind)
    if (kinds.some((k) => !k)) return { error: 'unsupported' }

    const held = posting.value
    if (!held) posting.value = true
    try {
      const artifactRow = attached ? feedWidgetArtifact(attached) : null
      // The widget's own files go public with the code it shares (~/widgets/assetStore).
      if (artifactRow) await publishAssetCopies(collectAssetPointers(artifactRow)).catch(() => 0)
      if (attached && !artifactRow) return { error: 'failed' }
      const { data: post, error: postErr } = await supabase
        .from('profile_posts')
        .insert({
          profile_id: uid,
          body: text || null,
          kind: artifactRow ? 'widget' : link ? 'link' : 'text',
          artifact: artifactRow
            ? (artifactRow as unknown as Json)
            : link
              ? (link as unknown as Json)
              : null,
          visibility: visibility.value
        })
        .select()
        .single()
      if (postErr || !post) return { error: 'failed' }

      const rows: Database['public']['Tables']['profile_post_media']['Insert'][] = []
      const sources = new Map<string, Blob>()
      for (const [index, file] of media.entries()) {
        const kind = kinds[index]!
        const ext = (file.name.split('.').pop() || kind).toLowerCase().replace(/[^a-z0-9]/g, '') || kind
        const path = `${uid}/${post.id}/${index}-${Date.now()}.${ext}`
        uploadProgress.value = index / media.length
        const { error: upErr } = await uploadWithProgress(supabase, 'profile-posts', path, file, {
          contentType: file.type || undefined,
          onProgress: (f) => { uploadProgress.value = (index + f) / media.length }
        })
        if (upErr) return { error: 'failed' }
        const { data } = supabase.storage.from('profile-posts').getPublicUrl(path)
        sources.set(path, file)
        rows.push({
          post_id: post.id,
          profile_id: uid,
          url: data.publicUrl,
          storage_path: path,
          media_type: kind,
          position: index
        })
      }
      if (rows.length) {
        const { data: inserted, error: mediaErr } = await supabase
          .from('profile_post_media')
          .insert(rows)
          .select('id, storage_path, media_type')
        if (mediaErr) return { error: 'failed' }
        // Each video's still, read from the picked file, before the feed refetches.
        await withinPosterWait(posters.attachPosters(inserted ?? [], sources))
      }
      // "@nexow …" in the post body: start the reply now, with the photos already
      // attached (best effort — the per-minute sweep runs it otherwise).
      if (mentionsNexow(text)) {
        void $fetch('/api/nexow/replies/kick', { method: 'POST', body: { postId: post.id } }).catch(() => {})
      }
      return { postId: post.id }
    } finally {
      uploadProgress.value = null
      if (!held) posting.value = false
    }
  }

  /** Publish. Returns an i18n-key error code, or {} on success. */
  async function submit(): Promise<{ error?: string }> {
    const text = body.value.trim()
    const media = files.value.slice(0, MAX_FILES)
    const attached = artifact.value
    if (!text && !media.length && !attached) return { error: 'empty' }

    posting.value = true
    try {
      // A widget attachment is a COMMUNITY post, not a marketplace listing: the
      // artifact (active version's code + reviewed metadata, history stripped)
      // rides the profile_posts row directly. Publishing to the marketplace is
      // the library's separate "Publish to marketplace" action.
      const artifactRow = attached ? feedWidgetArtifact(attached) : null
      // The widget's own files go public with the code it shares (~/widgets/assetStore).
      if (artifactRow) await publishAssetCopies(collectAssetPointers(artifactRow)).catch(() => 0)
      if (attached && !artifactRow) return { error: 'failed' }
      // Paste-and-post race: posting right after typing a URL must not beat the
      // debounced unfurl to the insert — wait for it (or start it) here, like
      // WhatsApp does. Keyed on the CAPTURED text, never on `body`: the vanish
      // animation clears the input while we're in flight. A dismissed card stays
      // dismissed; a dead unfurl resolves to no card and the post ships as text.
      const postUrl = extractFirstLink(text)
      if (!artifactRow && postUrl && postUrl !== dismissedLinkUrl.value && linkPreview.value?.url !== postUrl) {
        if (linkFetch) await linkFetch.promise.catch(() => {})
        if (linkPreview.value?.url !== postUrl) await fetchLinkPreview(postUrl, () => true)
      }
      // The link card ships only when its URL is still in the final text (the
      // author may have edited it away after the unfurl) and nothing bigger is
      // attached — a widget outranks it; the URL stays clickable in the body.
      const link = !artifactRow && linkPreview.value && postUrl === linkPreview.value.url
        ? linkPreview.value
        : null
      const result = await publishDirect({
        body: text,
        files: media,
        artifact: attached,
        link
      })
      if (!result.error) {
        if (attached?.kind === 'widget') await rememberCategory(normalizeWidgetCategory(attached.category))
        reset()
      }
      return result
    } finally {
      posting.value = false
    }
  }

  return {
    uploadProgress,
    body,
    files,
    artifact,
    visibility,
    posting,
    canPost,
    addFiles,
    removeFile,
    attachWidget,
    updateArtifactMeta,
    setArtifactThumbnail,
    metaPending,
    suggestedCategory,
    clearArtifact,
    linkPreview,
    linkPreviewLoading,
    refreshLinkPreview,
    dismissLinkPreview,
    reset,
    submit,
    publishDirect,
    open,
    stageImage,
    shareRoomAnnouncement,
    sendWidgetImage,
    sendWidgetData
  }
}
