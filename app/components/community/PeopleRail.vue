<script setup lang="ts">
// "People to follow": a row of creators the viewer doesn't follow yet (the
// suggested_profiles RPC — active public posters), each one tap from followed.
// The button settles into "Following ✓" rather than the card vanishing under your
// thumb; the next visit simply won't suggest them. Hidden signed-out or when empty.
import type { CommunityPerson } from '~/composables/community/useCommunityPeople'
import { notify } from '~/utils/notify'

const props = withDefaults(defineProps<{
  /** 'rail': a swipeable row of cards, for a feed's width. 'list': one person a
   *  line, for a narrow column — where a row of cards is cut off mid-card. */
  layout?: 'rail' | 'list'
  /** How many people the list shows. */
  limit?: number
}>(), { layout: 'rail', limit: 5 })

const emit = defineEmits<{ openProfile: [username: string] }>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const people = useCommunityPeople()

// Keep the people we've shown even after following removes them from the
// store's list, so the card can say "Following" instead of disappearing.
const shown = shallowRef<CommunityPerson[]>([])
const followed = ref(new Set<string>())
const busy = ref(new Set<string>())

watch(() => people.suggestions.value, (next) => {
  const known = new Set(shown.value.map((p) => p.id))
  const merged = [...shown.value]
  for (const person of next) if (!known.has(person.id)) merged.push(person)
  shown.value = merged.slice(0, 12)
}, { immediate: true })

onMounted(() => {
  if (auth.isAuthenticated.value) void people.loadSuggestions()
})

watch(() => auth.isAuthenticated.value, (authed) => {
  if (authed) void people.loadSuggestions(true)
})

async function follow(person: CommunityPerson) {
  if (busy.value.has(person.id)) return
  busy.value = new Set(busy.value).add(person.id)
  const wasFollowing = followed.value.has(person.id)
  const snapshot = { ...person, following: wasFollowing }
  const { error } = await people.toggleFollow(snapshot)
  const nextBusy = new Set(busy.value)
  nextBusy.delete(person.id)
  busy.value = nextBusy
  if (error) {
    notify({ level: 'error', title: t('community.actions.followFailed') })
    return
  }
  const next = new Set(followed.value)
  if (wasFollowing) next.delete(person.id)
  else next.add(person.id)
  followed.value = next
}
</script>

<template>
  <section
    v-if="auth.isAuthenticated.value && shown.length"
    class="people-rail py-1"
    :aria-label="t('community.trending.people')"
  >
    <header class="flex items-center gap-1.5 px-3 pb-2">
      <UIcon name="i-lucide-sparkles" class="size-4 text-primary" />
      <h3 class="text-xs font-semibold text-highlighted">{{ t('community.trending.people') }}</h3>
    </header>
    <ul v-if="props.layout === 'list'" class="flex flex-col px-1.5" data-testid="people-list">
      <li
        v-for="person in shown.slice(0, props.limit)"
        :key="person.id"
        class="flex items-center gap-2.5 rounded-xl px-1.5 py-1.5 transition-colors hover:bg-elevated/50"
      >
        <button
          type="button"
          class="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-primary"
          @click="person.username && emit('openProfile', person.username)"
        >
          <UAvatar
            :src="person.avatar_url ?? undefined"
            :alt="person.display_name || person.username || ''"
            size="md"
            class="shrink-0 ring-2 ring-primary/20"
          />
          <span class="flex min-w-0 flex-col">
            <span class="truncate text-xs font-semibold text-highlighted">{{ person.display_name || person.username }}</span>
            <span v-if="person.username" class="truncate text-[11px] text-dimmed">@{{ person.username }}</span>
          </span>
        </button>
        <UButton
          :label="followed.has(person.id) ? t('community.actions.following') : t('community.actions.follow')"
          :color="followed.has(person.id) ? 'neutral' : 'primary'"
          :variant="followed.has(person.id) ? 'subtle' : 'soft'"
          size="xs"
          class="shrink-0 rounded-full"
          :loading="busy.has(person.id)"
          @click="follow(person)"
        />
      </li>
    </ul>
    <div v-else class="rail-x flex snap-x gap-2 overflow-x-auto scroll-px-3 px-3 pb-1">
      <div
        v-for="person in shown"
        :key="person.id"
        class="flex w-28 shrink-0 snap-start flex-col items-center gap-1.5 rounded-2xl border border-default bg-elevated/30 px-2 pb-2.5 pt-3 text-center"
      >
        <button
          type="button"
          class="flex flex-col items-center gap-1 focus:outline-none"
          @click="person.username && emit('openProfile', person.username)"
        >
          <UAvatar
            :src="person.avatar_url ?? undefined"
            :alt="person.display_name || person.username || ''"
            size="lg"
            class="ring-2 ring-primary/20"
          />
          <span class="w-full truncate text-xs font-semibold text-highlighted">{{ person.display_name || person.username }}</span>
          <span v-if="person.username" class="w-full truncate text-[10px] text-dimmed">@{{ person.username }}</span>
        </button>
        <UButton
          :label="followed.has(person.id) ? t('community.actions.following') : t('community.actions.follow')"
          :icon="followed.has(person.id) ? 'i-lucide-check' : 'i-lucide-user-plus'"
          :color="followed.has(person.id) ? 'neutral' : 'primary'"
          :variant="followed.has(person.id) ? 'subtle' : 'solid'"
          size="xs"
          block
          class="rounded-full"
          :loading="busy.has(person.id)"
          @click="follow(person)"
        />
      </div>
    </div>
  </section>
</template>
