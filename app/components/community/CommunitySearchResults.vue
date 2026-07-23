<script setup lang="ts">
import type { CommunityPerson, ProfileRelation } from '~/composables/community/useCommunityPeople'
import type { CommunityFeedItem } from '~/types/profileFeed'

const props = defineProps<{
  people: CommunityPerson[]
  posts: CommunityFeedItem[]
  loading: boolean
  emptyText: string
}>()

const emit = defineEmits<{
  (e: 'followPost', post: CommunityFeedItem): void
  (e: 'followPerson', person: CommunityPerson): void
}>()

const { t } = useI18n({ useScope: 'global' })
const { openCommunityProfile } = useCommunity()

const hasResults = computed(() => props.people.length > 0 || props.posts.length > 0)

function personName(person: CommunityPerson): string {
  return person.display_name || person.username || t('community.post.unnamed')
}

function postAuthorName(post: CommunityFeedItem): string {
  return post.author_display_name || post.author_username || t('community.post.unnamed')
}

function relationLabel(relation: ProfileRelation): string | null {
  if (!relation) return null
  return t(`account.profile.search.relation.${relation}`)
}

async function goToProfile(person: CommunityPerson) {
  await openCommunityProfile(person.username)
}
</script>

<template>
  <div class="h-full overflow-y-auto">
    <div v-if="loading && !hasResults" class="flex flex-col gap-3 p-3">
      <USkeleton v-for="n in 3" :key="n" class="h-16 w-full rounded-lg" />
    </div>

    <div v-else-if="!hasResults" class="flex flex-col items-center justify-center gap-2 p-8 text-center">
      <UIcon name="i-lucide-search-x" class="size-8 text-dimmed" />
      <p class="text-sm text-muted">{{ emptyText }}</p>
    </div>

    <template v-else>
      <section v-if="people.length" class="border-b border-default">
        <div class="px-3 pb-1 pt-3">
          <h2 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('community.search.people') }}
          </h2>
        </div>
        <ul class="flex flex-col">
          <li
            v-for="person in people"
            :key="person.id"
            class="flex items-center gap-2 px-3 py-2"
          >
            <button
              v-if="person.username"
              type="button"
              class="group/profile flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
              @click="goToProfile(person)"
            >
              <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="sm" class="shrink-0" />
              <div class="min-w-0 flex-1">
                <div class="flex min-w-0 items-center gap-1.5">
                  <span class="block truncate text-sm font-medium text-highlighted group-hover/profile:underline">
                    {{ personName(person) }}
                  </span>
                  <UBadge
                    v-if="relationLabel(person.relation)"
                    :label="relationLabel(person.relation)!"
                    color="primary"
                    variant="subtle"
                    size="xs"
                    class="shrink-0"
                  />
                </div>
                <span class="block truncate text-[11px] text-dimmed group-hover/profile:text-muted group-hover/profile:underline">
                  @{{ person.username }}
                </span>
              </div>
            </button>
            <div v-else class="flex min-w-0 flex-1 items-center gap-2">
              <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="sm" class="shrink-0" />
              <div class="min-w-0 flex-1">
                <span class="block truncate text-sm font-medium text-highlighted">
                  {{ personName(person) }}
                </span>
              </div>
            </div>
            <UButton
              v-if="person.relation !== 'self'"
              :label="person.following ? t('community.actions.following') : t('community.actions.follow')"
              :icon="person.following ? 'i-lucide-user-check' : 'i-lucide-user-plus'"
              :color="person.following ? 'neutral' : 'primary'"
              :variant="person.following ? 'subtle' : 'soft'"
              size="3xs"
              @click="emit('followPerson', person)"
            />
          </li>
        </ul>
      </section>

      <section v-if="posts.length">
        <div v-if="people.length" class="border-b border-default px-3 pb-1 pt-3">
          <h2 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('community.search.posts') }}
          </h2>
        </div>
        <CommunityPostCard
          v-for="post in posts"
          :key="post.id"
          :post="post"
          :author-name="postAuthorName(post)"
          :author-username="post.author_username"
          :author-avatar="post.author_avatar_url"
          :author-country-code="post.author_country_code"
          :author-accent-color="post.author_accent_color"
          :author-profile-theme="post.author_profile_theme"
          variant="row"
          time-format="relative"
          interactive
          show-follow
          :following="post.following_author"
          @follow="emit('followPost', post)"
        />
      </section>
    </template>
  </div>
</template>
