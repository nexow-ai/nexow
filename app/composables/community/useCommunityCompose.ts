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

import type { Database, Json } from '~/types/database.types'
import type { PostArtifact } from '~/types/profileFeed'
import type { LibraryEntry } from '~/widgets/db'
import { getWidgetState } from '~/widgets/db'
import { feedWidgetArtifact } from '~/utils/community/widgetArtifact'
import { detectWidgetConnectors } from '~/composables/marketplace/useAssetPublish'
import { useWidgetCapture } from '~/composables/widgets/useWidgetCapture'
import { useWidgetConnections } from '~/composables/widgets/useWidgetConnections'
import { asPostVisibility, type PostVisibility } from '~/utils/community/postVisibility'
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
  // Audience for the next post. null = follow the account default (Account →
  // Privacy); picking a tier in the composer overrides it for this draft only.
  const visibilityOverride = useState<PostVisibility | null>('nexow-community-compose-visibility', () => null)
  const visibility = computed<PostVisibility>({
    get: () => visibilityOverride.value
      ?? asPostVisibility(auth.profile.value?.default_post_visibility),
    set: (value) => { visibilityOverride.value = value }
  })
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
    for (const id of detectWidgetConnectors(code)) ids.add(id)
    return [...ids]
  }

  const { ensureWidgetMeta } = useWidgetMeta()
  /** True while discovery metadata is being AI-completed for the attachment. */
  const metaPending = ref(false)

  /** Attach a saved library widget as the post's shareable artifact. Discovery
   *  metadata (description/category/tags) prefills from the entry or the source
   *  widget — AI-completed on the spot when missing — and stays editable in the
   *  composer until the post ships. */
  function attachWidget(entry: LibraryEntry, opts?: { sourceWidgetId?: string }) {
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
  }

  function reset() {
    body.value = ''
    files.value = []
    artifact.value = null
    visibilityOverride.value = null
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
      // A widget attachment is a COMMUNITY post, not a marketplace listing: the
      // artifact (active version's code + reviewed metadata, history stripped)
      // rides the profile_posts row directly. Publishing to the marketplace is
      // the library's separate "Publish to marketplace" action.
      const artifactRow = attached ? feedWidgetArtifact(attached) : null
      if (attached && !artifactRow) return { error: 'failed' }
      const { data: post, error: postErr } = await supabase
        .from('profile_posts')
        .insert({
          profile_id: uid,
          body: text || null,
          kind: artifactRow ? 'widget' : 'text',
          artifact: artifactRow ? (artifactRow as unknown as Json) : null,
          visibility: visibility.value
        })
        .select()
        .single()
      if (postErr || !post) return { error: 'failed' }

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
    visibility,
    posting,
    canPost,
    addFiles,
    removeFile,
    attachWidget,
    updateArtifactMeta,
    metaPending,
    clearArtifact,
    reset,
    submit,
    open,
    stageImage,
    sendWidgetImage,
    sendWidgetData
  }
}
