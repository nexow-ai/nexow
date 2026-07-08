// The Community composer: publish a post (text + up to 8 image/video files) to
// the signed-in user's own profile feed. It writes the same profile_posts /
// profile_post_media rows + storage layout as useProfileFeed.createPost, but
// standalone (no owner-feed load / realtime side effects) since the Community
// panel only needs to publish and then refresh the aggregated feed.

import type { Database, Json } from '~/types/database.types'
import type { PostArtifact } from '~/types/profileFeed'
import type { LibraryEntry } from '~/widgets/db'

type MediaKind = 'image' | 'video'

const MAX_FILES = 8

function mediaKind(file: File): MediaKind | null {
  if (file.type.startsWith('image/')) return 'image'
  if (file.type.startsWith('video/')) return 'video'
  return null
}

export function useCommunityCompose() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const body = ref('')
  const files = ref<File[]>([])
  const artifact = ref<PostArtifact | null>(null)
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

  /** Attach a saved library widget as the post's shareable artifact. */
  function attachWidget(entry: LibraryEntry) {
    artifact.value = {
      kind: 'widget',
      title: entry.title,
      versions: entry.versions,
      activeVersionId: entry.activeVersionId
    }
  }

  function clearArtifact() {
    artifact.value = null
  }

  function reset() {
    body.value = ''
    files.value = []
    artifact.value = null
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
      const { data: post, error: postErr } = await supabase
        .from('profile_posts')
        .insert({
          profile_id: uid,
          body: text || null,
          kind: attached ? 'widget' : 'text',
          artifact: attached ? (attached as unknown as Json) : null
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

  return { body, files, artifact, posting, canPost, addFiles, removeFile, attachWidget, clearArtifact, reset, submit }
}
