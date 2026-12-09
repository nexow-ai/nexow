// What the two public community pages (/community, /community/feed) share.
//
// They exist for people who are NOT in the app: a visitor from a search result, a
// shared link opened signed out. Someone signed in has the real thing — the
// Community panel on their canvas, maximized — so they are taken there, to the same
// place, rather than left on a page that shows a fraction of it.
import type { RouteLocationRaw } from 'vue-router'
import type { PublicBarSection } from '~/components/shell/PublicBar.vue'
import { FULL_KEY } from '~/deeplink/params'

/** The two pages, as the sibling sections of one. */
export function usePublicCommunitySections() {
  const { t } = useI18n({ useScope: 'global' })
  const sections = computed<PublicBarSection[]>(() => [
    { to: '/community', label: t('community.tabs.explore'), icon: 'i-lucide-compass' },
    { to: '/community/feed', label: t('community.tabs.home'), icon: 'i-lucide-house' }
  ])
  return { sections, label: computed(() => t('community.publicPage.sections')) }
}

/** Where a signed-in visitor of a public community page belongs: the Community
 *  panel, maximized, on the place that page showed. Carries what narrowed the feed. */
export function communityPanelTarget(
  place: 'home' | 'explore',
  query: Record<string, unknown> = {}
): RouteLocationRaw {
  const next: Record<string, string> = { community: place, [FULL_KEY]: 'community' }
  if (place === 'explore') {
    for (const key of ['view', 'category', 'post']) {
      const value = query[key]
      if (typeof value === 'string' && value) next[key] = value
    }
  }
  // `?focus=search` (an empty feed's "find people") is the panel's search.
  if (query.focus === 'search') next.community = 'search'
  return { path: '/', query: next }
}

/**
 * Take a signed-in visitor to the panel. Client only, and only once the session is
 * known: the page is server-rendered for everyone, and the server cannot tell.
 *
 * A real page load, not an in-app navigation: the canvas's URL contract (which
 * panel, which tab, maximized) is bound when the app BOOTS on the canvas
 * (plugins/deeplink.client.ts), so arriving there from a public page without a
 * load would leave the link unread.
 */
export function useSignedInGoesToPanel(target: () => RouteLocationRaw): void {
  if (!import.meta.client) return
  const auth = useAuth()
  const router = useRouter()
  let gone = false
  watch(() => auth.isAuthenticated.value, (authed) => {
    if (!authed || gone) return
    gone = true
    void navigateTo(router.resolve(target()).href, { external: true, replace: true })
  }, { immediate: true })
}
