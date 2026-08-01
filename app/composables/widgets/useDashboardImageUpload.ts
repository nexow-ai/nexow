// Uploads a user-picked/dropped image to the Supabase `profile-posts` bucket and
// hands back its public URL, for turning it into an image widget. Extracted out
// of DashboardCanvas (drag&drop + paste) so the empty-hero "Add a photo" tile
// (EmptyHero.vue) can reuse the exact same upload path instead of duplicating it.
import type { Database } from '~/types/database.types'
import { dashboardImageFileExtension } from '~/utils/dashboard/mediaInput'

function randomPathId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export function useDashboardImageUpload() {
  const supabase = useSupabaseClient<Database>()

  /** Upload one image file under this user's folder and return its public URL.
   *  `index` only disambiguates several files uploaded in the same tick. */
  async function uploadDashboardImage(file: File, userId: string, index = 0): Promise<string> {
    const ext = dashboardImageFileExtension(file)
    const path = `${userId}/dashboard-media/${Date.now()}-${index}-${randomPathId()}.${ext}`
    const { error } = await supabase.storage
      .from('profile-posts')
      .upload(path, file, { cacheControl: '3600', contentType: file.type || undefined })
    if (error) throw error
    const { data } = supabase.storage.from('profile-posts').getPublicUrl(path)
    if (!data.publicUrl) throw new Error('Missing public URL for uploaded dashboard image')
    return data.publicUrl
  }

  return { uploadDashboardImage }
}
