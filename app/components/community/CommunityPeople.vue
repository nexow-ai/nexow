<script setup lang="ts">
// People tab: search public profiles and follow them. Search is public; the
// follow button opens the auth modal when signed out.
import { notify } from '~/utils/notify'
import type { CommunityPerson, ProfileRelation } from '~/composables/community/useCommunityPeople'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const { openCommunityProfile } = useCommunity()
const { query, results, loading, searched, search, toggleFollow } = useCommunityPeople()

// Debounce keystrokes so we don't fire a query per character.
let timer: ReturnType<typeof setTimeout> | null = null
watch(query, () => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => void search(), 300)
})
onBeforeUnmount(() => { if (timer) clearTimeout(timer) })

function personName(person: CommunityPerson): string {
  return person.display_name || person.username || t('community.post.unnamed')
}

function relationLabel(relation: ProfileRelation): string | null {
  if (!relation) return null
  return t(`account.profile.search.relation.${relation}`)
}

async function goToProfile(person: CommunityPerson) {
  await openCommunityProfile(person.username)
}

async function onFollow(person: CommunityPerson) {
  if (!auth.userId.value) return openAuth('email')
  const { error } = await toggleFollow(person)
  if (error && error !== 'notSignedIn') notify({ level: 'error', title: t('community.people.followFailed') })
}
</script>

<template>
  <div class="flex h-full flex-col">
    <div class="shrink-0 border-b border-default p-2.5">
      <UInput
        v-model="query"
        icon="i-lucide-search"
        size="sm"
        class="w-full"
        :placeholder="$t('community.people.searchPlaceholder')"
        :loading="loading"
        @keydown.enter="search"
      />
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto">
      <div v-if="!searched" class="flex flex-col items-center justify-center gap-2 p-8 text-center">
        <UIcon name="i-lucide-user-search" class="size-8 text-dimmed" />
        <p class="text-sm text-muted">{{ $t('community.people.hint') }}</p>
      </div>

      <p v-else-if="!results.length && !loading" class="p-6 text-center text-sm text-dimmed">
        {{ $t('community.people.empty') }}
      </p>

      <ul v-else class="flex flex-col">
        <li
          v-for="person in results"
          :key="person.id"
          class="flex items-center gap-2 border-b border-default px-3 py-2.5"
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
              <div class="flex min-w-0 items-center gap-1.5">
                <span class="block truncate text-sm font-medium text-highlighted">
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
            </div>
          </div>
          <UButton
            v-if="person.relation !== 'self'"
            :label="person.following ? $t('community.actions.following') : $t('community.actions.follow')"
            :icon="person.following ? 'i-lucide-user-check' : 'i-lucide-user-plus'"
            :color="person.following ? 'neutral' : 'primary'"
            :variant="person.following ? 'subtle' : 'soft'"
            size="3xs"
            @click="onFollow(person)"
          />
        </li>
      </ul>
    </div>
  </div>
</template>
