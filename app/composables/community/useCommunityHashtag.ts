// Cross-surface hashtag intent: clicking a #tag anywhere (post body, comment
// thread) opens the Community feed filtered to that tag. State is app-level so
// deeply nested nodes don't have to thread an emit chain up to the panel — the
// panel watches activeTag and drives its feed instance.
export function useCommunityHashtag() {
  const activeTag = useState<string | null>('nexow-community-tag', () => null)
  const { communityOpen } = useCommunity()
  const route = useRoute()

  function openTag(tag: string) {
    const clean = tag.replace(/^#/, '').trim()
    if (!clean) return
    activeTag.value = clean
    communityOpen.value = true
    // Clicked outside the workspace (public profile / permalink pages): go home
    // — the panel there consumes activeTag on arrival (SPA nav keeps useState).
    if (route.path !== '/') void navigateTo('/')
  }

  function clearTag() {
    activeTag.value = null
  }

  return { activeTag, openTag, clearTag }
}
