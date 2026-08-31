<script setup lang="ts">
// Shared people/post search body — the popover and the expanded Search tab
// both render this. `compact` is the popover (fixed width, clipped lists);
// the tab is a full-height column.
import type { CommunityPerson, ProfileRelation } from '~/composables/community/useCommunityPeople'
import type { CommunityFeedItem } from '~/types/profileFeed'
import { publicPostPath } from '~/utils/community/postUrl'

const props = withDefaults(
  defineProps<{
    compact?: boolean
    /** Load suggestions and focus the input while true. */
    active?: boolean
  }>(),
  { compact: false, active: true }
)

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n({ useScope: 'global' })
const { openCommunityProfile } = useCommunity()
const search = useCommunitySearch()

type SearchKind = 'people' | 'posts'
const kind = ref<SearchKind>('people')
const kindItems = computed(() => [
  { value: 'people' as const, label: t('community.search.people'), icon: 'i-lucide-user-search' },
  { value: 'posts' as const, label: t('community.search.posts'), icon: 'i-lucide-file-text' }
])

const contentEl = ref<HTMLElement | null>(null)
watch(
  () => props.active,
  (isActive) => {
    if (!isActive) return
    void search.loadPeopleSuggestions()
    void nextTick(() => {
      contentEl.value?.querySelector('input')?.focus()
    })
  },
  { immediate: true }
)

function personName(person: CommunityPerson): string {
  return person.display_name || person.username || t('community.post.unnamed')
}

function relationLabel(relation: ProfileRelation): string | null {
  if (!relation) return null
  return t(`account.profile.search.relation.${relation}`)
}

function postAuthor(post: CommunityFeedItem): string {
  return post.author_display_name || post.author_username || t('community.post.unnamed')
}

function postThumb(post: CommunityFeedItem): { src?: string, icon?: string } {
  const media = post.media[0]
  if (media?.media_type === 'image') return { src: media.url }
  if (media?.media_type === 'video') return { icon: 'i-lucide-play' }
  if (post.artifact) return { icon: 'i-lucide-blocks' }
  return { icon: 'i-lucide-quote' }
}

function openPerson(person: CommunityPerson) {
  if (!person.username) return
  emit('close')
  openCommunityProfile(person.username)
}

function openPost(post: CommunityFeedItem) {
  emit('close')
  void navigateTo(publicPostPath(post.id))
}

function showPeople() {
  kind.value = 'people'
}

defineExpose({ showPeople })

function onSubmit() {
  if (kind.value === 'people') {
    const first = search.peopleResults.value[0]
    if (first) openPerson(first)
    return
  }
  const first = search.results.value[0]
  if (first) openPost(first)
}

const listClass = computed(() =>
  props.compact
    ? 'mt-0.5 flex max-h-80 flex-col overflow-y-auto'
    : 'mt-0.5 flex min-h-0 flex-1 flex-col overflow-y-auto'
)
</script>

<template>
  <div
    ref="contentEl"
    class="flex min-h-0 flex-col"
    :class="compact ? '' : 'h-full p-3'"
  >
    <CommunityPublicSearchInput
      v-model="search.query.value"
      :placeholder="t('community.search.placeholder')"
      :clear-label="t('community.search.clear')"
      :loading="search.loading.value"
      @submit="onSubmit"
      @clear="search.clear()"
    />

    <div class="mt-1.5 flex justify-center">
      <UiSegmentedControl
        :model-value="kind"
        :items="kindItems"
        size="xs"
        @update:model-value="kind = ($event as SearchKind) ?? 'people'"
      />
    </div>

    <template v-if="!search.active.value">
      <template v-if="kind === 'people'">
        <p
          v-if="search.peopleSuggestionsLoading.value && !search.peopleSuggestions.value.length"
          class="flex items-center gap-2 px-2 py-2 text-xs text-muted"
        >
          <UIcon name="i-lucide-loader-circle" class="size-3.5 animate-spin" />
          <span>{{ t('account.profile.search.searching') }}</span>
        </p>
        <template v-else-if="search.peopleSuggestions.value.length">
          <p class="px-2 pb-0.5 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('community.people.suggested') }}
          </p>
          <ul :class="listClass">
            <li v-for="person in search.peopleSuggestions.value" :key="person.id">
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left transition-colors hover:bg-elevated focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                @click="openPerson(person)"
              >
                <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="sm" class="shrink-0" />
                <span class="min-w-0 flex-1">
                  <span class="flex min-w-0 items-center gap-1.5">
                    <span class="truncate text-sm font-medium text-highlighted">{{ personName(person) }}</span>
                    <UBadge
                      v-if="relationLabel(person.relation)"
                      :label="relationLabel(person.relation)!"
                      color="primary"
                      variant="subtle"
                      size="xs"
                      class="shrink-0"
                    />
                  </span>
                  <span v-if="person.username" class="block truncate text-[11px] text-dimmed">{{ '@' + person.username }}</span>
                </span>
              </button>
            </li>
          </ul>
        </template>
        <p v-else class="px-2 py-2 text-xs text-muted">
          {{ t('community.people.hint') }}
        </p>
      </template>
      <p v-else class="px-2 py-2 text-xs text-muted">
        {{ t('community.people.hint') }}
      </p>
    </template>
    <p
      v-else-if="search.loading.value && !(kind === 'people' ? search.peopleResults.value.length : search.results.value.length)"
      class="flex items-center gap-2 px-2 py-2 text-xs text-muted"
    >
      <UIcon name="i-lucide-loader-circle" class="size-3.5 animate-spin" />
      <span>{{ t('account.profile.search.searching') }}</span>
    </p>

    <template v-else-if="kind === 'people'">
      <p v-if="!search.peopleResults.value.length" class="px-2 py-2 text-xs text-muted">
        {{ t('community.people.empty') }}
      </p>
      <ul v-else :class="listClass">
        <li v-for="person in search.peopleResults.value" :key="person.id">
          <button
            type="button"
            class="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left transition-colors hover:bg-elevated focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            @click="openPerson(person)"
          >
            <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="sm" class="shrink-0" />
            <span class="min-w-0 flex-1">
              <span class="flex min-w-0 items-center gap-1.5">
                <span class="truncate text-sm font-medium text-highlighted">{{ personName(person) }}</span>
                <UBadge
                  v-if="relationLabel(person.relation)"
                  :label="relationLabel(person.relation)!"
                  color="primary"
                  variant="subtle"
                  size="xs"
                  class="shrink-0"
                />
              </span>
              <span v-if="person.username" class="block truncate text-[11px] text-dimmed">{{ '@' + person.username }}</span>
            </span>
          </button>
        </li>
      </ul>
    </template>

    <template v-else>
      <p v-if="!search.results.value.length" class="px-2 py-2 text-xs text-muted">
        {{ t('community.search.emptyPosts') }}
      </p>
      <ul v-else :class="listClass">
        <li v-for="post in search.results.value" :key="post.id">
          <button
            type="button"
            class="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left transition-colors hover:bg-elevated focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            @click="openPost(post)"
          >
            <span class="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-elevated">
              <img
                v-if="postThumb(post).src"
                :src="postThumb(post).src"
                :alt="postAuthor(post)"
                class="size-full object-cover"
                loading="lazy"
              >
              <UIcon v-else :name="postThumb(post).icon!" class="size-4 text-muted" />
            </span>
            <span class="min-w-0 flex-1">
              <span class="line-clamp-2 text-xs text-highlighted">{{ post.body || t('community.artifact.widget') }}</span>
              <span class="block truncate text-[11px] text-dimmed">{{ postAuthor(post) }}</span>
            </span>
          </button>
        </li>
      </ul>
    </template>
  </div>
</template>
