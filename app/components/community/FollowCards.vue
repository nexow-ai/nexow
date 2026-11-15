<script setup lang="ts">
// "Profiles to follow": a row of CARDS for creators the viewer doesn't follow yet — the
// suggested_profiles RPC (active public posters, via useCommunityPeople), dressed with what
// makes someone worth following (useFollowCards): their banner and accent, a line about
// them, follower count, and the last widgets they shared.
//
// Replaces the compact people rail in Discover's mosaic band. Shown signed-out too —
// discovering builders is half of what Discover is for — where Follow opens sign-in.
// Following settles the button into "Following ✓" rather than pulling the card out from
// under the pointer; the next visit simply won't suggest them.
import type { CommunityPerson } from '~/composables/community/useCommunityPeople'
import { useFollowCards } from '~/composables/community/useFollowCards'
import { notify } from '~/utils/notify'

const emit = defineEmits<{ openProfile: [username: string] }>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const people = useCommunityPeople()
const cards = useFollowCards()
const mutual = useMutualConnections()
const hidden = ref(false)
function preferenceKey() { return `nexow:follow-cards:hidden:${auth.userId?.value ?? 'guest'}` }
function restoreVisibility() {
  if (!import.meta.client) return
  try { hidden.value = localStorage.getItem(preferenceKey()) === 'true' } catch { hidden.value = false }
}
function toggleVisibility() {
  hidden.value = !hidden.value
  try { localStorage.setItem(preferenceKey(), String(hidden.value)) } catch { /* Storage may be disabled. */ }
}
onMounted(restoreVisibility)
watch(() => auth.userId?.value, () => {
  shown.value = []; followed.value = new Set(); busy.value = new Set(); restoreVisibility()
})

const MAX_CARDS = 12

// Keep the people already shown even after following drops them from the store's list,
// so the card can say "Following" instead of disappearing.
const shown = shallowRef<CommunityPerson[]>([])
const followed = ref(new Set<string>())
const busy = ref(new Set<string>())

watch(() => people.suggestions.value, (next) => {
  const known = new Set(shown.value.map((p) => p.id))
  const merged = [...shown.value]
  for (const person of next) if (!known.has(person.id) && person.relation !== 'self') merged.push(person)
  shown.value = merged.slice(0, MAX_CARDS)
  void cards.enrich(shown.value.map((p) => p.id))
  void mutual.load(shown.value.map((p) => p.id))
}, { immediate: true })

onMounted(() => { void people.loadSuggestions() })
watch(() => auth.isAuthenticated.value, () => { void people.loadSuggestions(true) })

async function follow(person: CommunityPerson) {
  if (!auth.isAuthenticated.value) {
    openAuth()
    return
  }
  if (busy.value.has(person.id)) return
  const owner = auth.userId?.value
  busy.value = new Set(busy.value).add(person.id)
  const wasFollowing = followed.value.has(person.id)
  const { error } = await people.toggleFollow({ ...person, following: wasFollowing })
  if (owner !== auth.userId?.value) return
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

function open(person: CommunityPerson) {
  if (person.username) emit('openProfile', person.username)
}

/** The banner: the person's own picture, else a wash of their accent (or the theme's). */
function bannerStyle(person: CommunityPerson): Record<string, string> {
  const extra = cards.extrasFor(person.id)
  if (extra?.bannerUrl) return { backgroundImage: `url("${extra.bannerUrl}")` }
  const accent = extra?.accentColor || 'var(--ui-primary)'
  return {
    backgroundImage: `linear-gradient(135deg, color-mix(in oklch, ${accent} 70%, transparent), color-mix(in oklch, ${accent} 25%, var(--ui-bg)))`
  }
}

function name(person: CommunityPerson): string {
  return person.display_name || person.username || ''
}
</script>

<template>
  <section v-if="shown.length" class="follow-cards py-1" :aria-label="t('community.followCards.title')" data-testid="follow-cards">
    <header class="flex items-center gap-1.5 px-3 pb-2">
      <UIcon name="i-lucide-users-round" class="size-4 text-primary" />
      <h3 class="min-w-0 flex-1 text-xs font-semibold text-highlighted">{{ t('community.followCards.title') }}</h3>
      <UButton size="xs" color="neutral" variant="ghost" :icon="hidden ? 'i-lucide-chevron-down' : 'i-lucide-x'" :label="t(hidden ? 'community.followCards.show' : 'community.followCards.hide')" :aria-expanded="!hidden" data-testid="follow-cards-toggle" @click="toggleVisibility" />
    </header>

    <div v-if="!hidden" class="cards-x flex snap-x gap-2.5 overflow-x-auto scroll-px-3 px-3 pb-1">
      <article
        v-for="person in shown"
        :key="person.id"
        class="follow-card flex w-56 shrink-0 snap-start flex-col overflow-hidden rounded-2xl border border-default bg-elevated/40"
        data-testid="follow-card"
      >
        <button
          type="button"
          class="flex flex-col text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          :aria-label="t('community.followCards.open', { name: name(person) })"
          @click="open(person)"
        >
          <span class="block h-16 w-full bg-cover bg-center" :style="bannerStyle(person)" aria-hidden="true" />
          <span class="-mt-7 flex items-end gap-2 px-3">
            <UAvatar
              :src="person.avatar_url ?? undefined"
              :alt="name(person)"
              size="xl"
              class="shrink-0 ring-4 ring-[var(--ui-bg)]"
            />
          </span>
          <span class="mt-1.5 flex min-w-0 items-center gap-1 px-3">
            <span class="truncate text-sm font-semibold text-highlighted">{{ name(person) }}</span>
            <UIcon
              v-if="cards.extrasFor(person.id)?.isOfficial"
              name="i-lucide-badge-check"
              class="size-3.5 shrink-0 text-primary"
              :aria-label="t('community.followCards.official')"
            />
          </span>
          <span v-if="person.username" class="truncate px-3 text-[11px] text-dimmed">@{{ person.username }}</span>
          <span
            v-if="cards.extrasFor(person.id)?.description"
            class="line-clamp-2 min-h-8 px-3 pt-1 text-[11px] leading-4 text-muted"
          >{{ cards.extrasFor(person.id)!.description }}</span>
          <span v-else class="min-h-8 px-3 pt-1 text-[11px] leading-4 text-dimmed">
            {{ t('community.followCards.builder') }}
          </span>
        </button>

        <div class="flex items-center justify-between gap-2 px-3 pb-1 pt-2">
          <span v-if="cards.extrasFor(person.id)?.followers !== null && cards.extrasFor(person.id)?.followers !== undefined" class="text-[11px] text-muted">
            <span class="font-semibold text-highlighted">{{ cards.extrasFor(person.id)!.followers }}</span>
            {{ t('community.followCards.followers', cards.extrasFor(person.id)!.followers ?? 0) }}
          </span>
          <span v-else />
          <div v-if="cards.extrasFor(person.id)?.widgets.length" class="flex -space-x-1.5" :aria-label="t('community.followCards.recentWidgets')">
            <span
              v-for="w in cards.extrasFor(person.id)!.widgets"
              :key="w.postId"
              class="flex size-6 items-center justify-center overflow-hidden rounded-[22%] border border-default bg-elevated ring-2 ring-[var(--ui-bg)]"
              :title="w.title"
            >
              <img v-if="w.icon" :src="w.icon" alt="" class="size-full object-cover" loading="lazy" draggable="false">
              <UIcon v-else name="i-lucide-box" class="size-3 text-muted" />
            </span>
          </div>
        </div>

        <CommunityMutualConnections :connections="mutual.connections.value[person.id]" class="px-3 pt-1" />
        <div class="px-3 pb-3 pt-1.5">
          <UButton
            :label="followed.has(person.id) ? t('community.actions.following') : t('community.actions.follow')"
            :icon="followed.has(person.id) ? 'i-lucide-check' : 'i-lucide-user-plus'"
            :color="followed.has(person.id) ? 'neutral' : 'primary'"
            :variant="followed.has(person.id) ? 'subtle' : 'solid'"
            size="xs"
            block
            class="rounded-full"
            :loading="busy.has(person.id)"
            data-testid="follow-card-follow"
            @click="follow(person)"
          />
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.cards-x {
  scrollbar-width: none;
}
.cards-x::-webkit-scrollbar {
  display: none;
}
</style>
