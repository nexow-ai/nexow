import type { Database } from '~/types/database.types'

export type ReportReason = Database['public']['Tables']['community_reports']['Row']['reason']

export type ReportTarget =
  | { kind: 'post', postId: string }
  | { kind: 'comment', commentId: string }
  | { kind: 'profile', profileId: string }

/** Content reports feed the community_reports triage queue. One report per
 *  (reporter, target) — the unique index turns repeats into 'duplicate'. */
export function useCommunityReport() {
  const supabase = useSupabaseClient<Database>()
  const { userId } = useAuth()

  async function submitReport(
    target: ReportTarget,
    reason: ReportReason,
    detail?: string
  ): Promise<{ error?: 'notSignedIn' | 'duplicate' | 'failed' }> {
    const uid = userId.value
    if (!uid) return { error: 'notSignedIn' }
    const { error } = await supabase.from('community_reports').insert({
      reporter_id: uid,
      target_kind: target.kind,
      post_id: target.kind === 'post' ? target.postId : null,
      comment_id: target.kind === 'comment' ? target.commentId : null,
      profile_id: target.kind === 'profile' ? target.profileId : null,
      reason,
      detail: detail?.trim() || null
    })
    if (error) {
      if (error.code === '23505') return { error: 'duplicate' }
      return { error: 'failed' }
    }
    return {}
  }

  return { submitReport }
}
