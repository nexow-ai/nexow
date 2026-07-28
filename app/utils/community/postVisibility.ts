// Post visibility tiers (mirrors the profile_posts_visibility_check constraint
// and can_view_post() in 0078). Icons/labels are shared by the composer picker,
// the post-card badge + owner menu, and Account → Privacy's default selector.

export const POST_VISIBILITIES = ['public', 'followers', 'contacts', 'private'] as const
export type PostVisibility = (typeof POST_VISIBILITIES)[number]

export const POST_VISIBILITY_ICONS: Record<PostVisibility, string> = {
  public: 'i-lucide-globe',
  followers: 'i-lucide-users',
  contacts: 'i-lucide-user-check',
  private: 'i-lucide-lock'
}

export function asPostVisibility(value: unknown): PostVisibility {
  return POST_VISIBILITIES.includes(value as PostVisibility) ? value as PostVisibility : 'public'
}
