<script setup lang="ts">
// Profile tab search: discover public profiles with contacts, followers and
// following ranked ahead of everyone else. Debounced query + dropdown results.
import { notify } from '~/utils/notify'
import type { CommunityPerson, ProfileRelation } from '~/composables/community/useCommunityPeople'

const { t } = useI18n({ useScope: 'global' })
const router = useRouter()
const auth = useAuth()
const { openAuth } = useAuthModal()
const { query, results, loading, searched, search, toggleFollow } = useCommunityPeople()
const { loadAll } = useCommunityContacts()

onMounted(() => {
  if (auth.userId.value) void loadAll()
})

const root = useTemplateRef<HTMLElement>('root')
const open = ref(false)
const activeIndex = ref(-1)

let timer: ReturnType<typeof setTimeout> | null = null
watch(query, () => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => void search(), 200)
  activeIndex.value = -1
})
onBeforeUnmount(() => { if (timer) clearTimeout(timer) })

const showDropdown = computed(() => open.value)

watch(results, () => {
  activeIndex.value = results.value.length ? 0 : -1
})

function personName(person: CommunityPerson): string {
  return person.display_name || person.username || t('account.profile.unnamed')
}

function relationLabel(relation: ProfileRelation): string | null {
  if (!relation) return null
  return t(`account.profile.search.relation.${relation}`)
}

function onFocus() {
  open.value = true
}

function close() {
  open.value = false
  activeIndex.value = -1
}

function clear() {
  query.value = ''
  results.value = []
  searched.value = false
  close()
}

function onDocumentPointerDown(event: PointerEvent) {
  const el = root.value
  if (!el || el.contains(event.target as Node)) return
  close()
}

onMounted(() => document.addEventListener('pointerdown', onDocumentPointerDown, true))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocumentPointerDown, true))

function goToProfile(person: CommunityPerson) {
  if (!person.username) return
  close()
  void router.push(`/${person.username}`)
}

function onKeydown(event: KeyboardEvent) {
  if (!showDropdown.value) {
    if (event.key === 'Escape') close()
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
    return
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    if (!results.value.length) return
    activeIndex.value = (activeIndex.value + 1) % results.value.length
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    if (!results.value.length) return
    activeIndex.value = activeIndex.value <= 0 ? results.value.length - 1 : activeIndex.value - 1
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    const person = activeIndex.value >= 0 ? results.value[activeIndex.value] : undefined
    if (person) {
      goToProfile(person)
    } else {
      void search()
    }
  }
}

async function onFollow(person: CommunityPerson, event: Event) {
  event.preventDefault()
  event.stopPropagation()
  if (!auth.userId.value) return openAuth('email')
  const { error } = await toggleFollow(person)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('account.profile.search.followFailed') })
  }
}
</script>

<template>
  <div ref="root" class="relative z-20 -mx-1 mb-2 px-1">
    <UInput
      v-model="query"
      icon="i-lucide-search"
      size="sm"
      class="w-full"
      :placeholder="$t('account.profile.search.placeholder')"
      :loading="loading"
      :ui="{ trailing: 'pe-1' }"
      @focus="onFocus"
      @keydown="onKeydown"
    >
      <template v-if="query" #trailing>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="3xs"
          square
          :aria-label="$t('account.profile.search.clear')"
          @click="clear"
        />
      </template>
    </UInput>

    <Transition
      enter-active-class="transition duration-150 ease-out"
      enter-from-class="opacity-0 -translate-y-1"
      enter-to-class="opacity-100 translate-y-0"
      leave-active-class="transition duration-100 ease-in"
      leave-from-class="opacity-100 translate-y-0"
      leave-to-class="opacity-0 -translate-y-1"
    >
      <div
        v-if="showDropdown"
        class="absolute inset-x-1 top-[calc(100%+4px)] overflow-hidden rounded-lg border border-default bg-elevated shadow-lg"
      >
        <div v-if="query.trim().length < 2" class="p-4 text-center text-sm text-muted">
          {{ $t('account.profile.search.hint') }}
        </div>

        <div v-else-if="loading && !results.length" class="flex items-center justify-center gap-2 p-4 text-sm text-muted">
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
          {{ $t('account.profile.search.searching') }}
        </div>

        <p v-else-if="searched && !results.length && !loading" class="p-4 text-center text-sm text-dimmed">
          {{ $t('account.profile.search.empty') }}
        </p>

        <ul v-else class="max-h-64 overflow-y-auto py-1">
          <li
            v-for="(person, index) in results"
            :key="person.id"
            class="flex cursor-pointer items-center gap-2 px-2.5 py-2 transition-colors"
            :class="index === activeIndex ? 'bg-elevated/80' : 'hover:bg-elevated/60'"
            @mouseenter="activeIndex = index"
            @click="goToProfile(person)"
          >
            <UAvatar
              :src="person.avatar_url ?? undefined"
              :alt="personName(person)"
              size="sm"
              class="shrink-0"
            />
            <div class="min-w-0 flex-1">
              <div class="flex min-w-0 items-center gap-1.5">
                <span class="truncate text-sm font-medium text-highlighted">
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
              <p v-if="person.username" class="truncate text-[11px] text-dimmed">@{{ person.username }}</p>
            </div>
            <UButton
              v-if="person.relation !== 'self'"
              :label="person.following ? $t('community.actions.following') : $t('community.actions.follow')"
              :icon="person.following ? 'i-lucide-user-check' : 'i-lucide-user-plus'"
              :color="person.following ? 'neutral' : 'primary'"
              :variant="person.following ? 'subtle' : 'soft'"
              size="3xs"
              class="shrink-0"
              @click="onFollow(person, $event)"
            />
          </li>
        </ul>
      </div>
    </Transition>
  </div>
</template>
