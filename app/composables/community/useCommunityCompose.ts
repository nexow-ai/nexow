// The Community composer: publish a post (text + up to 8 image/video files) to
// the signed-in user's own profile feed. It writes the same profile_posts /
// profile_post_media rows + storage layout as useProfileFeed.createPost, but
// standalone (no owner-feed load / realtime side effects) since the Community
// panel only needs to publish and then refresh the aggregated feed.
//
// Draft state is shared via useState so the widget context menu ("Send image /
// data to new post") and CommunityComposer talk to one draft.

import type { Database } from '~/types/database.types'
import type { PostArtifact } from '~/types/profileFeed'
import type { LibraryEntry } from '~/widgets/db'
import { getWidgetState, stampLibraryEntryOrigin } from '~/widgets/db'
import { getVenue } from '~/connections/connectionCatalog'
import { scanWidgetCode } from '~/connections/scanWidgetCode'
import { PROVIDERS } from '~/connections'
import { useWidgetCapture } from '~/composables/widgets/useWidgetCapture'
import { useWidgetConnections } from '~/composables/widgets/useWidgetConnections'
import { notify } from '~/utils/notify'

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
  const { t } = useI18n({ useScope: 'global' })
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()
  const { requestCompose } = useCommunity()
  const capture = useWidgetCapture()

  const body = useState('nexow-community-compose-body', () => '')
  const files = useState<File[]>('nexow-community-compose-files', () => [])
  const artifact = useState<PostArtifact | null>('nexow-community-compose-artifact', () => null)
  // Which library entry the attachment came from, and the published version it
  // descends from (when it was installed from the marketplace). Publishing threads
  // that as the lineage parent, and stamps the result back onto the entry.
  const artifactSource = useState<{ entryId: string; parentAssetId: string | null } | null>(
    'nexow-community-compose-artifact-source',
    () => null
  )
  const posting = ref(false)

  const canPost = computed(() =>
    !posting.value && (!!body.value.trim() || files.value.length > 0 || !!artifact.value)
  )

  function addFiles(list: File[]) {
    files.value = [...files.value, ...list].slice(0, MAX_FILES)
  }

  function removeFile(index: number) {
    files.value = files.value.filter((_, i) => i !== index)
  }

  const { usageFor } = useWidgetConnections()

  /** Venue ids the widget uses, stamped on the artifact so viewers don't have to
   *  rediscover them. Static scan of the active code, plus — when the widget is
   *  shared from a live dashboard instance — the venues its runtime actually
   *  resolved to (catches auto-detected providers the scan can't see). */
  function detectConnectors(entry: LibraryEntry, sourceWidgetId?: string): string[] {
    const ids = new Set<string>()
    if (sourceWidgetId) for (const u of usageFor(sourceWidgetId)) ids.add(u.venueId)
    const code = entry.versions.find((v) => v.id === entry.activeVersionId)?.code ?? ''
    for (const id of scanWidgetCode(code).venueIds) {
      if (PROVIDERS[id] || getVenue(id)) ids.add(id)
    }
    return [...ids]
  }

  const { publish: publishAsset, originFromPublish } = useAssetPublish()
  const { ensureWidgetMeta } = useWidgetMeta()
  /** True while discovery metadata is being AI-completed for the attachment. */
  const metaPending = ref(false)

  /** Attach a saved library widget as the post's shareable artifact. Discovery
   *  metadata (description/category/tags) prefills from the entry or the source
   *  widget — AI-completed on the spot when missing — and stays editable in the
   *  composer until the post ships. */
  function attachWidget(entry: LibraryEntry, opts?: { sourceWidgetId?: string }) {
    artifactSource.value = { entryId: entry.id, parentAssetId: entry.origin?.assetId ?? null }
    artifact.value = {
      kind: 'widget',
      title: entry.title,
      versions: entry.versions,
      activeVersionId: entry.activeVersionId,
      connectors: detectConnectors(entry, opts?.sourceWidgetId),
      description: entry.meta?.description ?? '',
      category: entry.meta?.category ?? 'other',
      tags: entry.meta?.tags ?? []
    }
    // Backfill: entries/widgets predating metadata get theirs generated now, so
    // the author reviews real suggestions instead of empty fields.
    if (!entry.meta && opts?.sourceWidgetId) {
      metaPending.value = true
      void ensureWidgetMeta(opts.sourceWidgetId, entry.title)
        .then((meta) => {
          if (!meta) return
          const current = artifact.value
          if (current?.kind === 'widget' && current.title === entry.title) {
            artifact.value = {
              ...current,
              description: current.description || meta.description,
              category: current.category && current.category !== 'other' ? current.category : meta.category,
              tags: current.tags?.length ? current.tags : meta.tags
            }
          }
        })
        .finally(() => {
          metaPending.value = false
        })
    }
  }

  /** Author edits to the attachment's discovery metadata (composer fields). */
  function updateArtifactMeta(patch: { description?: string; category?: string; tags?: string[] }) {
    if (artifact.value?.kind !== 'widget') return
    artifact.value = { ...artifact.value, ...patch }
  }

  function clearArtifact() {
    artifact.value = null
    artifactSource.value = null
  }

  function reset() {
    body.value = ''
    files.value = []
    artifact.value = null
    artifactSource.value = null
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

  /** Publish. Returns an i18n-key error code, or {} on success. */
  async function submit(): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    const text = body.value.trim()
    const media = files.value.slice(0, MAX_FILES)
    const attached = artifact.value
    if (!text && !media.length && !attached) return { error: 'empty' }

    const kinds = media.map(mediaKind)
    if (kinds.some((k) => !k)) return { error: 'unsupported' }

    posting.value = true
    try {
      // A widget attachment is a PUBLICATION, not just a post: it goes through
      // publish_marketplace_asset, which stamps the author/timestamp/version
      // server-side, threads the lineage from the attachment's origin, and writes
      // the announcement post in the same call. A plain text/media post still takes
      // the direct insert.
      let post: { id: string } | null = null
      if (attached) {
        const source = artifactSource.value
        const { result, error } = await publishAsset({
          kind: 'widget',
          payload: attached,
          description: attached.description ?? '',
          category: attached.category ?? 'other',
          tags: attached.tags ?? [],
          connectors: attached.connectors ?? [],
          parentAssetId: source?.parentAssetId ?? null,
          body: text,
          shareToFeed: true
        })
        if (error || !result?.postId) return { error: error === 'notSignedIn' ? 'notSignedIn' : 'failed' }
        post = { id: result.postId }
        // Remember the version we just published so the entry's next publish
        // continues this chain instead of starting a second lineage.
        if (source?.entryId) {
          await stampLibraryEntryOrigin(
            source.entryId,
            originFromPublish('widget', result, auth.profile.value?.username ?? '')
          ).catch(() => {})
        }
      } else {
        const { data, error: postErr } = await supabase
          .from('profile_posts')
          .insert({
            profile_id: uid,
            body: text || null,
            kind: 'text',
            artifact: null
          })
          .select()
          .single()
        if (postErr || !data) return { error: 'failed' }
        post = data
      }
      if (!post) return { error: 'failed' }

      const rows: Database['public']['Tables']['profile_post_media']['Insert'][] = []
      for (const [index, file] of media.entries()) {
        const kind = kinds[index]!
        const ext = (file.name.split('.').pop() || kind).toLowerCase().replace(/[^a-z0-9]/g, '') || kind
        const path = `${uid}/${post.id}/${index}-${Date.now()}.${ext}`
        const { error: upErr } = await supabase.storage
          .from('profile-posts')
          .upload(path, file, { cacheControl: '3600', contentType: file.type || undefined })
        if (upErr) return { error: 'failed' }
        const { data } = supabase.storage.from('profile-posts').getPublicUrl(path)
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
        const { error: mediaErr } = await supabase.from('profile_post_media').insert(rows)
        if (mediaErr) return { error: 'failed' }
      }

      reset()
      return {}
    } finally {
      posting.value = false
    }
  }

  return {
    body,
    files,
    artifact,
    posting,
    canPost,
    addFiles,
    removeFile,
    attachWidget,
    updateArtifactMeta,
    metaPending,
    clearArtifact,
    artifactSource: readonly(artifactSource),
    reset,
    submit,
    open,
    stageImage,
    sendWidgetImage,
    sendWidgetData
  }
}
