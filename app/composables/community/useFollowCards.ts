// What a "profile to follow" CARD shows beyond the suggestion itself (useCommunityPeople's
// suggested_profiles: id, handle, name, avatar, follow state): the person's banner and accent,
// their one-line description, whether they are an official account, how many people follow
// them, and the last few widgets they shared — the reason to follow a builder is what they
// build.
//
// Three reads for the whole row, not per card: the profile columns in one `in()` query, the
// latest public widget posts of everyone shown in another (only title + icon out of the
// artifact — never its code or its 200k thumbnail), and grouped follower counts in one RPC.
// Cached per session (useState), so reopening Discover doesn't refetch the same people.

import type { Database } from '~/types/database.types'

export interface FollowCardWidget {
  postId: string
  title: string
  icon: string | null
}

export interface FollowCardExtras {
  description: string
  bannerUrl: string | null
  accentColor: string | null
  isOfficial: boolean
  followers: number | null
  widgets: FollowCardWidget[]
}

/** Widgets shown on a card. */
export const CARD_WIDGETS = 3

function httpsUrl(value: unknown): string | null {
  return typeof value === 'string' && value.startsWith('https://') ? value : null
}

/** The icon URL inside a widget artifact's `icon` (a WidgetIconSpec), when it is a real one. */
function iconUrl(icon: unknown): string | null {
  return icon && typeof icon === 'object' ? httpsUrl((icon as { url?: unknown }).url) : null
}

/** Group the newest-first widget posts by author, CARD_WIDGETS each. Pure. */
export function widgetsByAuthor(
  rows: ReadonlyArray<{ id: string; profile_id: string; title: unknown; icon: unknown }>
): Record<string, FollowCardWidget[]> {
  const out: Record<string, FollowCardWidget[]> = {}
  for (const row of rows) {
    const list = (out[row.profile_id] ??= [])
    if (list.length >= CARD_WIDGETS) continue
    const title = typeof row.title === 'string' ? row.title.trim() : ''
    list.push({ postId: row.id, title, icon: iconUrl(row.icon) })
  }
  return out
}

export function useFollowCards() {
  const supabase = useSupabaseClient<Database>()
  const extras = useState<Record<string, FollowCardExtras>>('nexow-follow-card-extras', () => ({}))
  const pending = new Set<string>()

  async function enrich(ids: readonly string[]): Promise<void> {
    const missing = ids.filter((id) => !extras.value[id] && !pending.has(id))
    if (!missing.length) return
    for (const id of missing) pending.add(id)
    try {
      const [profiles, posts, counts] = await Promise.all([
        supabase
          .from('profiles')
          .select('id, description, banner_url, accent_color, is_official')
          .in('id', missing),
        supabase
          .from('profile_posts')
          .select('id, profile_id, title:artifact->>title, icon:artifact->icon')
          .in('profile_id', missing)
          .eq('kind', 'widget')
          .eq('visibility', 'public')
          .order('created_at', { ascending: false })
          .limit(missing.length * 6),
        supabase.rpc('profile_follow_counts', { p_profiles: missing.slice(0, 24) })
      ])
      const byId = new Map((profiles.data ?? []).map((p) => [p.id, p]))
      // JSON-path columns (`artifact->>title`) type loosely; the rows are read defensively.
      const widgets = widgetsByAuthor(
        (posts.data ?? []) as unknown as Array<{ id: string; profile_id: string; title: unknown; icon: unknown }>
      )
      const followerCounts = new Map((counts.data ?? []).map(row => [row.profile_id, row.followers_count]))
      const next = { ...extras.value }
      missing.forEach((id) => {
        const p = byId.get(id)
        next[id] = {
          description: (p?.description ?? '').trim(),
          bannerUrl: httpsUrl(p?.banner_url),
          accentColor: typeof p?.accent_color === 'string' ? p.accent_color : null,
          isOfficial: p?.is_official === true,
          followers: counts.error ? null : (followerCounts.get(id) ?? null),
          widgets: widgets[id] ?? []
        }
      })
      extras.value = next
    } catch {
      // A card without extras still works: avatar, name, Follow.
    } finally {
      for (const id of missing) pending.delete(id)
    }
  }

  function extrasFor(id: string): FollowCardExtras | null {
    return extras.value[id] ?? null
  }

  return { enrich, extrasFor }
}
