<script setup lang="ts">
// Followers / Following list modal, opened from the clickable counts in the
// profile hero. Loads fresh on every open, infinite-scrolls inside its own
// body, and lets the signed-in viewer follow/unfollow rows in place (signed-out
// clicks route to the auth modal). Rows navigate to the person's profile and
// close the modal on the way out.
import { notify } from '~/utils/notify'
import { publicProfilePath } from '~/utils/profile/publicUrl'
import {
  useProfileRelations,
  type ProfileRelationKind,
  type ProfileRelationPerson
} from '~/composables/account/useProfileRelations'

const props = defineProps<{
  profileId: string | null
  kind: ProfileRelationKind
}>()

const open = defineModel<boolean>('open', { default: false })

const emit = defineEmits<{
  (e: 'follow-changed', payload: { personId: string, following: boolean }): void
}>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()

const { people, loading, loadingMore, hasMore, failed, load, loadMore, toggleFollow } =
  useProfileRelations(computed(() => props.profileId), computed(() => props.kind))

watch(open, (isOpen) => {
  if (isOpen) void load()
})

const title = computed(() => t(`account.profile.relations.${props.kind}.title`))
const emptyLabel = computed(() => t(`account.profile.relations.${props.kind}.empty`))

function personName(person: ProfileRelationPerson): string {
  return person.display_name || person.username || t('community.post.unnamed')
}

async function onFollow(person: ProfileRelationPerson) {
  if (!auth.userId.value) {
    // Claims can lag the live session by a beat — only prompt when truly signed out.
    if (!auth.isAuthenticated.value) openAuth('email')
    return
  }
  const { error } = await toggleFollow(person)
  if (error) return notify({ level: 'error', title: t('community.actions.followFailed') })
  emit('follow-changed', { personId: person.id, following: person.followedByViewer })
}

// Infinite scroll: sentinel observed against the modal's own scroll container.
// Both refs live inside the (teleported, conditionally mounted) body slot, so
// the observer is rebuilt whenever they appear/disappear.
const scrollEl = ref<HTMLElement | null>(null)
const sentinel = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null
watch([scrollEl, sentinel], ([rootEl, el]) => {
  observer?.disconnect()
  observer = null
  if (!rootEl || !el) return
  observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) void loadMore()
  }, { root: rootEl, rootMargin: '200px' })
  observer.observe(el)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <UiModal v-model:open="open" :title="title" :ui="{ body: 'p-0 sm:p-0' }">
    <template #body>
      <div ref="scrollEl" class="max-h-[60vh] overflow-y-auto p-2">
        <div v-if="loading" class="flex justify-center py-10">
          <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
        </div>

        <p v-else-if="failed" class="py-10 text-center text-sm text-dimmed">
          {{ t('account.profile.relations.loadFailed') }}
        </p>

        <p v-else-if="!people.length" class="py-10 text-center text-sm text-dimmed">
          {{ emptyLabel }}
        </p>

        <ul v-else class="flex flex-col">
          <li
            v-for="person in people"
            :key="person.id"
            class="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-elevated/60"
          >
            <NuxtLink
              v-if="person.username"
              :to="publicProfilePath(person.username)"
              class="group/row flex min-w-0 flex-1 items-center gap-2.5"
              @click="open = false"
            >
              <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="sm" class="shrink-0" />
              <div class="min-w-0 flex-1">
                <span class="block truncate text-sm font-medium text-highlighted group-hover/row:underline">
                  {{ personName(person) }}
                </span>
                <span class="block truncate text-[11px] text-dimmed group-hover/row:text-muted">
                  @{{ person.username }}
                </span>
              </div>
            </NuxtLink>
            <div v-else class="flex min-w-0 flex-1 items-center gap-2.5">
              <UAvatar :src="person.avatar_url ?? undefined" :alt="personName(person)" size="sm" class="shrink-0" />
              <span class="min-w-0 flex-1 truncate text-sm font-medium text-highlighted">
                {{ personName(person) }}
              </span>
            </div>

            <UButton
              v-if="person.id !== auth.userId.value"
              :label="person.followedByViewer ? t('community.actions.following') : t('community.actions.follow')"
              :icon="person.followedByViewer ? 'i-lucide-user-check' : 'i-lucide-user-plus'"
              :color="person.followedByViewer ? 'neutral' : 'primary'"
              :variant="person.followedByViewer ? 'subtle' : 'soft'"
              size="3xs"
              class="shrink-0"
              @click="onFollow(person)"
            />
          </li>
        </ul>

        <div ref="sentinel" class="h-px" />
        <div v-if="loadingMore" class="flex justify-center py-3">
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-dimmed" />
        </div>
      </div>
    </template>
  </UiModal>
</template>
