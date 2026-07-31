import type { Database, Json } from '~/types/database.types'
import { isPostEditable } from '~/utils/postEditWindow'
import { extractFirstLink } from '~/utils/community/textTokens'
import { parsePostLinkArtifact, type PostLinkArtifact } from '~/utils/community/postLink'

export function usePostEdit() {
  const supabase = useSupabaseClient<Database>()

  /**
   * Save an edited body — and keep the post's link card honest about it. When the
   * caller passes the post's current kind/artifact (text/link posts only; widget &
   * co own their artifact), the card follows the text: a new first URL re-unfurls
   * into a new card, and a removed URL drops the card back to a plain text post —
   * a preview of a link the post no longer contains would lie.
   *
   * Returns the kind/artifact actually written (absent = unchanged) so the caller
   * can patch its local post object without a refetch.
   */
  async function updatePostBody(opts: {
    id: string
    createdAt: string
    body: string
    kind?: string
    artifact?: unknown
  }): Promise<{ error?: 'expired' | 'failed'; kind?: string; artifact?: unknown }> {
    if (!isPostEditable(opts.createdAt)) return { error: 'expired' }
    const text = opts.body.trim()

    let patch: { kind?: string; artifact?: Json | null } = {}
    if (opts.kind === 'text' || opts.kind === 'link') {
      const current = opts.kind === 'link' ? parsePostLinkArtifact(opts.artifact) : null
      const url = extractFirstLink(text)
      if (!url && current) {
        patch = { kind: 'text', artifact: null }
      } else if (url && url !== current?.url) {
        try {
          const preview = await $fetch<Omit<PostLinkArtifact, 'kind'>>('/api/boards/resolve-link', {
            method: 'POST',
            body: { url }
          })
          patch = { kind: 'link', artifact: { kind: 'link', ...preview, url } as unknown as Json }
        } catch {
          // The new URL wouldn't unfurl. A card for a URL the text no longer
          // contains would lie — degrade to plain text (the body link stays
          // clickable either way).
          if (current) patch = { kind: 'text', artifact: null }
        }
      }
    }

    const { error } = await supabase
      .from('profile_posts')
      .update({ body: text || null, updated_at: new Date().toISOString(), ...patch })
      .eq('id', opts.id)
    if (error) return { error: 'failed' }
    return patch
  }

  return { updatePostBody }
}
