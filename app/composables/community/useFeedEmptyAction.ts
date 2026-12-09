// What an EMPTY feed should offer: the one action that fills it.
//
//   clear     a filter (widget category, hashtag, friend tag) narrowed it — lift it
//   signup    signed out — join
//   people    Friends / Following run dry because you follow no one (back) yet
//   compose   nothing posted at all — write the first post
//
// Null while the feed has posts. The host owns what each action DOES (its search,
// its composer); this only decides which one, and how its button reads.
import type { Ref } from 'vue'
import { isFeedFilterActive, type FeedFilter } from '~/utils/community/feedFilter'

export type FeedEmptyAction = 'clear' | 'people' | 'compose' | 'signup'

interface FeedLike {
  items: Ref<readonly unknown[]>
  tag: Ref<string | null>
  friendTag: Ref<string | null>
  mode: Ref<string>
}

export function useFeedEmptyAction(feed: FeedLike, filter: Ref<FeedFilter>, authed: Ref<boolean>) {
  const { t } = useI18n({ useScope: 'global' })

  const action = computed<FeedEmptyAction | null>(() => {
    if (feed.items.value.length) return null
    if (feed.tag.value || feed.friendTag.value || isFeedFilterActive(filter.value)) return 'clear'
    if (!authed.value) return 'signup'
    if (feed.mode.value === 'friends' || feed.mode.value === 'following') return 'people'
    return 'compose'
  })

  const label = computed(() => {
    switch (action.value) {
      case 'clear': return t('community.filters.clearAll')
      case 'people': return t('community.feed.findPeople')
      case 'compose': return t('community.create.post')
      case 'signup': return t('account.profile.signUp')
      default: return undefined
    }
  })

  const icon = computed(() => {
    switch (action.value) {
      case 'clear': return 'i-lucide-filter-x'
      case 'compose': return 'i-lucide-pen-line'
      case 'signup': return 'i-lucide-user-plus'
      default: return 'i-lucide-user-search'
    }
  })

  return { action, label, icon }
}
