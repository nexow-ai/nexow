<script setup lang="ts">
// The Community panel's Search tab — a full column, not a popover squeezed under the
// tab row. One field searches people, widgets and posts at once; a scope row narrows
// it (All / People / Widgets / Posts).
//
//  - Before typing, the tab is a place to start: recent searches (this device only),
//    trending #tags, the widget categories (a tap opens Discover filtered to it) and
//    people to follow.
//  - While typing, All shows each kind as a short section with "See all"; a scope
//    shows the whole list. Matches are marked in names, titles and excerpts.
//  - Enter opens the first result; ↓ walks into the list and ↑/↓ move through it;
//    Esc clears the field. A post opens in the panel's post modal (the host listens
//    for `open-post`), a person in the profile peek — the viewer never leaves the app.
import type { CommunityPerson, ProfileRelation } from '~/composables/community/useCommunityPeople'
import type { CommunityFeedItem } from '~/types/profileFeed'
import { WIDGET_CATEGORIES, type WidgetCategory } from '~/codegen/metaContract'
import {
  PROFILE_POST_INTERACTIONS_KEY,
  useProfilePostInteractions
} from '~/composables/account/useProfilePostInteractions'
import { excerptAround, highlightSegments, pushRecentSearch } from '~/utils/community/searchHighlight'
import { compactCount } from '~/marketplace/cardStats'
import { notify } from '~/utils/notify'

const props = withDefaults(defineProps<{
  /** Focus the field and load suggestions while true (the tab is showing). */
  active?: boolean
}>(), { active: true })

const emit = defineEmits<{
  /** Open this post in the host's post modal. */
  'open-post': [postId: string]
  /** Show Discover narrowed to this widget category. */
  'browse-category': [category: WidgetCategory]
  /** Open this live room in Rooms. */
  'open-room': [roomId: string]
}>()

const { t } = useI18n({ useScope: 'global' })
const { openCommunityProfile } = useCommunity()
const { openTag } = useCommunityHashtag()
const auth = useAuth()
const { openAuth } = useAuthModal()
const search = useCommunitySearch()
const trending = useCommunityTrending()

type Scope = 'all' | 'people' | 'widgets' | 'posts'
const scope = ref<Scope>('all')

const query = computed(() => search.query.value.trim())

// ---- Results, split by kind -------------------------------------------------------
const people = computed(() => search.peopleResults.value)
const widgets = computed(() => search.results.value.filter((post) => post.kind === 'widget'))
const posts = computed(() => search.results.value.filter((post) => post.kind !== 'widget'))
const total = computed(() => people.value.length + widgets.value.length + posts.value.length)

// Plain labels — counts live on the section headings. A count in the label makes the
// row too wide for the panel and the `fill` control drops to bare icons.
const scopeItems = computed(() => [
  { value: 'all' as const, label: t('community.search.all'), icon: 'i-lucide-sparkles' },
  { value: 'people' as const, label: t('community.search.people'), icon: 'i-lucide-users' },
  { value: 'widgets' as const, label: t('community.search.widgets'), icon: 'i-lucide-box' },
  { value: 'posts' as const, label: t('community.search.posts'), icon: 'i-lucide-file-text' }
])

/** How many of each kind the All scope previews before "See all". */
const PREVIEW = { people: 3, widgets: 4, posts: 4 } as const

const shownPeople = computed(() => (scope.value === 'all' ? people.value.slice(0, PREVIEW.people) : people.value))
const shownWidgets = computed(() => (scope.value === 'all' ? widgets.value.slice(0, PREVIEW.widgets) : widgets.value))
const shownPosts = computed(() => (scope.value === 'all' ? posts.value.slice(0, PREVIEW.posts) : posts.value))

// The widget cards carry the mosaic's heart. The host's interactions store only knows
// the feed's posts, so search results get their own: the viewer's like state is
// loaded for what is shown, and a heart never claims "not liked" on a liked post.
provide(
  PROFILE_POST_INTERACTIONS_KEY,
  useProfilePostInteractions(() => shownWidgets.value.map((post) => post.id), { active: () => props.active })
)

const showPeopleSection = computed(() => (scope.value === 'all' || scope.value === 'people') && people.value.length > 0)
const showWidgetsSection = computed(() => (scope.value === 'all' || scope.value === 'widgets') && widgets.value.length > 0)
const showPostsSection = computed(() => (scope.value === 'all' || scope.value === 'posts') && posts.value.length > 0)

const scopeEmpty = computed(() => {
  if (!search.active.value || search.loading.value) return false
  if (scope.value === 'all') return total.value === 0
  if (scope.value === 'people') return people.value.length === 0
  if (scope.value === 'widgets') return widgets.value.length === 0
  return posts.value.length === 0
})

// ---- Recent searches (this device only) ------------------------------------------
const recent = usePersistedJsonState<string[]>(
  'nexow-community-recent-searches',
  () => [],
  (v): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')
)

function remember() {
  if (query.value.length >= 2) recent.value = pushRecentSearch(recent.value, query.value)
}

function applyRecent(text: string) {
  search.query.value = text
  focusInput()
}

function forgetRecent(text: string) {
  recent.value = recent.value.filter((q) => q !== text)
}

// ---- Opening things ---------------------------------------------------------------
function personName(person: CommunityPerson): string {
  return person.display_name || person.username || t('community.post.unnamed')
}

function relationLabel(relation: ProfileRelation): string | null {
  if (!relation) return null
  return t(`account.profile.search.relation.${relation}`)
}

function openPerson(person: CommunityPerson) {
  if (!person.username) return
  remember()
  void openCommunityProfile(person.username)
}

function openPost(post: CommunityFeedItem) {
  remember()
  emit('open-post', post.id)
}

const following = ref(new Set<string>())
async function toggleFollow(person: CommunityPerson) {
  if (!auth.isAuthenticated.value) {
    openAuth('email')
    return
  }
  following.value = new Set(following.value).add(person.id)
  const { error } = await search.togglePersonFollow(person)
  const next = new Set(following.value)
  next.delete(person.id)
  following.value = next
  if (error && error !== 'notSignedIn') notify({ level: 'error', title: t('community.people.followFailed') })
}

function browseTag(tag: string) {
  openTag(tag)
}

function browseCategory(slug: WidgetCategory) {
  emit('browse-category', slug)
}

// ---- Result details -----------------------------------------------------------------
function postAuthor(post: CommunityFeedItem): string {
  return post.author_display_name || post.author_username || t('community.post.unnamed')
}

function postThumb(post: CommunityFeedItem): { src?: string, icon: string } {
  const media = post.media[0]
  if (media?.media_type === 'image') return { src: media.url, icon: 'i-lucide-image' }
  if (media?.media_type === 'video') return { icon: 'i-lucide-play' }
  if (post.kind === 'link') return { icon: 'i-lucide-link' }
  return { icon: 'i-lucide-quote' }
}

function postExcerpt(post: CommunityFeedItem): string {
  return excerptAround(post.body ?? '', query.value, 120) || t('community.artifact.widget')
}

// ---- Keyboard ---------------------------------------------------------------------
const root = ref<HTMLElement | null>(null)

let refocusTimer: ReturnType<typeof setTimeout> | null = null

function focusInput() {
  const focus = () => root.value?.querySelector<HTMLInputElement>('input[type="text"], input:not([type])')?.focus()
  void nextTick(focus)
  // The tab body slides in (out-in Transition); focus again once it has landed.
  if (refocusTimer) clearTimeout(refocusTimer)
  refocusTimer = setTimeout(() => {
    refocusTimer = null
    if (root.value && document.activeElement === document.body) focus()
  }, 320)
}

// A refocus still pending when the panel goes away must not fire against a
// document that is gone (it did, after a test's DOM was torn down).
onBeforeUnmount(() => {
  if (refocusTimer) clearTimeout(refocusTimer)
  refocusTimer = null
})

function results(): HTMLElement[] {
  return [...(root.value?.querySelectorAll<HTMLElement>('[data-search-result]') ?? [])]
}

function onSubmit() {
  results()[0]?.click()
}

function onInputKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowDown') {
    const first = results()[0]
    if (!first) return
    event.preventDefault()
    first.focus()
  } else if (event.key === 'Escape' && search.query.value) {
    event.preventDefault()
    event.stopPropagation()
    search.clear()
  }
}

function onListKeydown(event: KeyboardEvent) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const list = results()
  const at = list.indexOf(document.activeElement as HTMLElement)
  if (at < 0) return
  event.preventDefault()
  if (event.key === 'ArrowUp' && at === 0) {
    focusInput()
    return
  }
  list[Math.min(list.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus()
}

watch(
  () => props.active,
  (isActive) => {
    if (!isActive) return
    void search.loadPeopleSuggestions()
    if (!trending.tags.value.length) void trending.load()
    focusInput()
  },
  { immediate: true }
)

/** The empty state of Discover's friends/following feed sends people here. */
function showPeople() {
  scope.value = 'people'
  focusInput()
}

defineExpose({ showPeople, focus: focusInput })
</script>

<template>
  <div ref="root" class="community-search flex h-full min-h-0 flex-col" data-testid="community-search">
    <!-- The field and the scope row stay put while results scroll under them. -->
    <div class="shrink-0 border-b border-default/70 px-3 pb-2 pt-3">
      <div class="relative" @keydown="onInputKeydown">
        <UInput
          v-model="search.query.value"
          icon="i-lucide-search"
          size="md"
          class="w-full"
          :ui="{ base: 'rounded-full pe-9' }"
          :placeholder="t('community.search.placeholder')"
          :loading="search.loading.value"
          :aria-label="t('community.search.placeholder')"
          autocomplete="off"
          data-testid="community-search-input"
          @keydown.enter.prevent="onSubmit"
        />
        <UButton
          v-if="search.query.value"
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          class="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-full"
          :aria-label="t('community.search.clear')"
          @click="search.clear(); focusInput()"
        />
      </div>
      <div class="mt-2">
        <UiSegmentedControl
          :model-value="scope"
          :items="scopeItems"
          size="xs"
          fill
          @update:model-value="scope = (($event as Scope) ?? 'all')"
        />
      </div>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain" @keydown="onListKeydown">
      <!-- ── Before typing: places to start ─────────────────────────────────── -->
      <div v-if="!search.active.value" class="flex flex-col gap-5 px-3 py-3" data-testid="community-search-start">
        <section v-if="recent.length && scope !== 'people'">
          <div class="mb-1.5 flex items-center justify-between">
            <h3 class="search-heading">{{ t('community.search.recent') }}</h3>
            <UButton
              :label="t('community.search.clearRecent')"
              color="neutral"
              variant="link"
              size="xs"
              @click="recent = []"
            />
          </div>
          <div class="flex flex-wrap gap-1.5">
            <span
              v-for="text in recent"
              :key="text"
              class="group flex h-7 items-center gap-1 rounded-full bg-elevated/70 pl-2.5 pr-1 text-xs text-default ring-1 ring-inset ring-default"
            >
              <button type="button" class="flex min-w-0 items-center gap-1" data-testid="community-search-recent" @click="applyRecent(text)">
                <UIcon name="i-lucide-history" class="size-3 shrink-0 text-dimmed" />
                <span class="max-w-40 truncate">{{ text }}</span>
              </button>
              <button
                type="button"
                class="flex size-5 items-center justify-center rounded-full text-dimmed hover:bg-accented hover:text-highlighted"
                :aria-label="t('community.search.removeRecent', { q: text })"
                @click="forgetRecent(text)"
              >
                <UIcon name="i-lucide-x" class="size-3" />
              </button>
            </span>
          </div>
        </section>

        <!-- Rails that fill the start page the way Discover's top does. Each hides
             itself when there is nothing to show. -->
        <CommunityLiveRoomsRail v-if="scope === 'all'" @open="emit('open-room', $event)" />
        <CommunityTrendingRail
          v-if="scope === 'all' || scope === 'widgets' || scope === 'posts'"
          @open="emit('open-post', $event.id)"
        />

        <section v-if="trending.loading.value && !trending.tags.value.length && (scope === 'all' || scope === 'posts')" aria-busy="true">
          <USkeleton class="mb-2 h-3 w-24 rounded-full" />
          <div class="flex flex-wrap gap-1.5">
            <USkeleton v-for="n in 6" :key="n" class="h-7 w-16 rounded-full" />
          </div>
        </section>
        <section v-else-if="trending.tags.value.length && (scope === 'all' || scope === 'posts')">
          <h3 class="search-heading mb-1.5 flex items-center gap-1">
            <UIcon name="i-lucide-flame" class="size-3.5 text-orange-500" />
            {{ t('community.search.trending') }}
          </h3>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="tag in trending.tags.value.slice(0, 12)"
              :key="tag.tag"
              type="button"
              class="flex h-7 items-center gap-1 rounded-full bg-elevated/70 px-2.5 text-xs font-medium text-highlighted ring-1 ring-inset ring-default transition-colors hover:bg-elevated"
              data-testid="community-search-tag"
              @click="browseTag(tag.tag)"
            >
              <span class="text-primary">#</span>{{ tag.tag }}
              <span class="text-[10px] tabular-nums text-dimmed">{{ compactCount(tag.postCount) }}</span>
            </button>
          </div>
        </section>

        <section v-if="scope === 'all' || scope === 'widgets'">
          <h3 class="search-heading mb-1.5">{{ t('community.search.browseWidgets') }}</h3>
          <div class="flex flex-wrap gap-1.5">
            <WidgetsCategoryChip
              v-for="slug in WIDGET_CATEGORIES"
              :key="slug"
              :category="slug"
              :data-testid="`community-search-category-${slug}`"
              @click="browseCategory(slug)"
            />
          </div>
        </section>

        <section v-if="scope === 'all' || scope === 'people'">
          <h3 class="search-heading mb-1">{{ t('community.people.suggested') }}</h3>
          <div
            v-if="search.peopleSuggestionsLoading.value && !search.peopleSuggestions.value.length"
            class="flex flex-col gap-2 py-1"
            aria-busy="true"
          >
            <div v-for="n in 4" :key="n" class="flex items-center gap-2.5">
              <USkeleton class="size-9 shrink-0 rounded-full" />
              <div class="flex flex-1 flex-col gap-1.5">
                <USkeleton class="h-3 w-28 rounded-full" />
                <USkeleton class="h-2.5 w-20 rounded-full" />
              </div>
              <USkeleton class="h-6 w-14 rounded-full" />
            </div>
          </div>
          <ul v-else-if="search.peopleSuggestions.value.length" class="-mx-1 flex flex-col">
            <li v-for="person in search.peopleSuggestions.value" :key="person.id" class="search-row group">
              <button type="button" class="search-row-main" data-search-result @click="openPerson(person)">
                <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="md" class="shrink-0" />
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-sm font-medium text-highlighted">{{ personName(person) }}</span>
                  <span v-if="person.username" class="block truncate text-[11px] text-dimmed">{{ '@' + person.username }}</span>
                </span>
              </button>
              <UButton
                v-if="person.relation !== 'self'"
                :label="person.following ? t('community.actions.following') : t('community.actions.follow')"
                :color="person.following ? 'neutral' : 'primary'"
                :variant="person.following ? 'soft' : 'solid'"
                size="xs"
                class="shrink-0 rounded-full"
                :loading="following.has(person.id)"
                @click="toggleFollow(person)"
              />
            </li>
          </ul>
          <p v-else class="py-2 text-xs text-muted">{{ t('community.people.hint') }}</p>
        </section>
      </div>

      <!-- ── Searching ───────────────────────────────────────────────────────── -->
      <template v-else>
        <div
          v-if="search.loading.value && !total"
          class="flex flex-col gap-2 px-4 py-4"
          aria-busy="true"
        >
          <div v-for="n in 4" :key="n" class="flex items-center gap-2.5">
            <USkeleton class="size-9 shrink-0 rounded-full" />
            <div class="flex flex-1 flex-col gap-1.5">
              <USkeleton class="h-3 w-32 rounded-full" />
              <USkeleton class="h-2.5 w-20 rounded-full" />
            </div>
          </div>
        </div>

        <div
          v-else-if="scopeEmpty"
          class="flex flex-col items-center gap-2 px-8 py-12 text-center"
          data-testid="community-search-empty"
        >
          <span class="flex size-12 items-center justify-center rounded-2xl bg-elevated text-dimmed">
            <UIcon name="i-lucide-search-x" class="size-6" />
          </span>
          <p class="text-sm font-medium text-highlighted">{{ t('community.search.noMatch', { q: query }) }}</p>
          <p class="max-w-64 text-xs text-muted">{{ t('community.search.noMatchHint') }}</p>
        </div>

        <div v-else class="flex flex-col gap-4 px-2 py-3">
          <!-- People -->
          <section v-if="showPeopleSection" data-testid="community-search-people">
            <div class="mb-1 flex items-center justify-between px-1">
              <h3 class="search-heading">{{ t('community.search.people') }} · {{ people.length }}</h3>
              <UButton
                v-if="scope === 'all' && people.length > PREVIEW.people"
                :label="t('community.search.seeAll')"
                trailing-icon="i-lucide-chevron-right"
                color="neutral"
                variant="link"
                size="xs"
                @click="scope = 'people'"
              />
            </div>
            <ul class="flex flex-col">
              <li v-for="person in shownPeople" :key="person.id" class="search-row group">
                <button type="button" class="search-row-main" data-search-result @click="openPerson(person)">
                  <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="md" class="shrink-0" />
                  <span class="min-w-0 flex-1">
                    <span class="flex min-w-0 items-center gap-1.5">
                      <span class="truncate text-sm font-medium text-highlighted">
                        <template v-for="(seg, i) in highlightSegments(personName(person), query)" :key="i">
                          <mark v-if="seg.hit" class="search-hit">{{ seg.text }}</mark><template v-else>{{ seg.text }}</template>
                        </template>
                      </span>
                      <UBadge
                        v-if="relationLabel(person.relation)"
                        :label="relationLabel(person.relation)!"
                        color="primary"
                        variant="subtle"
                        size="xs"
                        class="shrink-0"
                      />
                    </span>
                    <span v-if="person.username" class="block truncate text-[11px] text-dimmed">
                      @<template v-for="(seg, i) in highlightSegments(person.username, query)" :key="i">
                        <mark v-if="seg.hit" class="search-hit">{{ seg.text }}</mark><template v-else>{{ seg.text }}</template>
                      </template>
                    </span>
                  </span>
                </button>
                <UButton
                  v-if="person.relation !== 'self'"
                  :label="person.following ? t('community.actions.following') : t('community.actions.follow')"
                  :color="person.following ? 'neutral' : 'primary'"
                  :variant="person.following ? 'soft' : 'solid'"
                  size="xs"
                  class="shrink-0 rounded-full"
                  :loading="following.has(person.id)"
                  @click="toggleFollow(person)"
                />
              </li>
            </ul>
          </section>

          <!-- Widgets -->
          <section v-if="showWidgetsSection" data-testid="community-search-widgets">
            <div class="mb-1.5 flex items-center justify-between px-1">
              <h3 class="search-heading">{{ t('community.search.widgets') }} · {{ widgets.length }}</h3>
              <UButton
                v-if="scope === 'all' && widgets.length > PREVIEW.widgets"
                :label="t('community.search.seeAll')"
                trailing-icon="i-lucide-chevron-right"
                color="neutral"
                variant="link"
                size="xs"
                @click="scope = 'widgets'"
              />
            </div>
            <!-- Widgets wear the Discover mosaic's phone card. All previews them as a
                 swipeable row; the Widgets scope lays the whole list out as a grid. -->
            <ul
              v-if="scope === 'all'"
              class="rail-x flex snap-x snap-mandatory gap-2 overflow-x-auto px-1 pb-1"
              data-testid="community-search-widgets-rail"
            >
              <li v-for="(post, i) in shownWidgets" :key="post.id" class="w-32 shrink-0 snap-start">
                <CommunityMosaicCard
                  :item="post"
                  :index="i"
                  data-search-result
                  @open="openPost(post)"
                  @comment="openPost(post)"
                />
              </li>
            </ul>
            <ul v-else class="search-widget-grid grid gap-2 px-1">
              <li v-for="(post, i) in shownWidgets" :key="post.id" class="min-w-0">
                <CommunityMosaicCard
                  :item="post"
                  :index="i"
                  data-search-result
                  @open="openPost(post)"
                  @comment="openPost(post)"
                />
              </li>
            </ul>
          </section>

          <!-- Posts -->
          <section v-if="showPostsSection" data-testid="community-search-posts">
            <div class="mb-1 flex items-center justify-between px-1">
              <h3 class="search-heading">{{ t('community.search.posts') }} · {{ posts.length }}</h3>
              <UButton
                v-if="scope === 'all' && posts.length > PREVIEW.posts"
                :label="t('community.search.seeAll')"
                trailing-icon="i-lucide-chevron-right"
                color="neutral"
                variant="link"
                size="xs"
                @click="scope = 'posts'"
              />
            </div>
            <ul class="flex flex-col">
              <li v-for="post in shownPosts" :key="post.id">
                <button type="button" class="search-row-main w-full" data-search-result @click="openPost(post)">
                  <span class="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-elevated">
                    <img
                      v-if="postThumb(post).src"
                      :src="postThumb(post).src"
                      :alt="postAuthor(post)"
                      class="size-full object-cover"
                      loading="lazy"
                    >
                    <UIcon v-else :name="postThumb(post).icon" class="size-4 text-muted" />
                  </span>
                  <span class="min-w-0 flex-1">
                    <span class="line-clamp-2 text-xs leading-4 text-highlighted">
                      <template v-for="(seg, i) in highlightSegments(postExcerpt(post), query)" :key="i">
                        <mark v-if="seg.hit" class="search-hit">{{ seg.text }}</mark><template v-else>{{ seg.text }}</template>
                      </template>
                    </span>
                    <span class="mt-0.5 flex items-center gap-2 text-[11px] text-dimmed">
                      <span class="truncate">{{ postAuthor(post) }}</span>
                      <span v-if="post.like_count" class="flex shrink-0 items-center gap-0.5">
                        <UIcon name="i-lucide-heart" class="size-3" />{{ compactCount(post.like_count) }}
                      </span>
                      <span v-if="post.comment_count" class="flex shrink-0 items-center gap-0.5">
                        <UIcon name="i-lucide-message-circle" class="size-3" />{{ compactCount(post.comment_count) }}
                      </span>
                    </span>
                  </span>
                </button>
              </li>
            </ul>
          </section>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.search-heading {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--ui-text-dimmed);
}

.search-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding-right: 0.5rem;
  border-radius: 0.75rem;
  transition: background-color 0.15s ease;
}

.search-row:hover,
.search-row:focus-within {
  background: var(--ui-bg-elevated);
}

.search-row-main {
  display: flex;
  min-width: 0;
  flex: 1;
  align-items: center;
  gap: 0.625rem;
  padding: 0.5rem;
  border-radius: 0.75rem;
  text-align: left;
  transition: background-color 0.15s ease;
}

li > .search-row-main:hover {
  background: var(--ui-bg-elevated);
}

.search-row-main:focus-visible {
  outline: 2px solid color-mix(in oklch, var(--ui-primary) 60%, transparent);
  outline-offset: -2px;
}

.search-hit {
  border-radius: 0.2rem;
  padding: 0 0.1rem;
  color: inherit;
  background: color-mix(in oklch, var(--ui-primary) 22%, transparent);
}

/* Phone cards (CommunityMosaicCard) as narrow as the side panel allows, wider sheets
   take more columns. */
.search-widget-grid {
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
}
</style>
