import type { Database } from '~/types/database.types'
import { isPostEditable } from '~/utils/postEditWindow'

export function usePostEdit() {
  const supabase = useSupabaseClient<Database>()

  async function updatePostBody(opts: {
    id: string
    createdAt: string
    body: string
  }): Promise<{ error?: 'expired' | 'failed' }> {
    if (!isPostEditable(opts.createdAt)) return { error: 'expired' }
    const text = opts.body.trim()
    const { error } = await supabase
      .from('profile_posts')
      .update({ body: text || null, updated_at: new Date().toISOString() })
      .eq('id', opts.id)
    if (error) return { error: 'failed' }
    return {}
  }

  return { updatePostBody }
}
