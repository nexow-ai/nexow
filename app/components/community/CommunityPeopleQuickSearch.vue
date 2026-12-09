<script setup lang="ts">
import type { CommunityPerson, ProfileRelation } from '~/composables/community/useCommunityPeople'

const { t } = useI18n({ useScope: 'global' })
const route = useRoute()
const { query, results, loading, searched, search } = useCommunityPeople()

const open = ref(false)
let timer: ReturnType<typeof setTimeout> | null = null

const active = computed(() => query.value.trim().length >= 2)

watch(query, () => {
  if (timer) clearTimeout(timer)
  if (!active.value) {
    open.value = query.value.length > 0
    return
  }
  open.value = true
  timer = setTimeout(() => void search(), 300)
})

watch(() => route.fullPath, () => {
  open.value = false
  query.value = ''
})

onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
})

function personName(person: CommunityPerson): string {
  return person.display_name || person.username || t('community.post.unnamed')
}

function relationLabel(relation: ProfileRelation): string | null {
  if (!relation) return null
  return t(`account.profile.search.relation.${relation}`)
}

function clear() {
  query.value = ''
  open.value = false
}

async function goToProfile(person: CommunityPerson) {
  if (!person.username) return
  open.value = false
  await navigateTo(`/${person.username}`)
}

// The placeholder is set once mounted, not during server render / hydration: the
// server renders in the source language and the reader's own arrives with the
// client. Text nodes follow that switch; an attribute that hydration found already
// present is never patched, so the field stayed in English.
const mounted = ref(false)
onMounted(() => { mounted.value = true })
</script>

<template>
  <UPopover v-model:open="open" class="block w-full" :content="{ side: 'bottom', align: 'center', sideOffset: 8 }">
    <CommunityPublicSearchInput
      v-model="query"
      :placeholder="mounted ? t('community.people.searchPlaceholder') : undefined"
      :clear-label="t('community.search.clear')"
      :loading="loading"
      @focus="open = true"
      @submit="results[0] && goToProfile(results[0])"
      @clear="clear"
    />

    <template #content>
      <div class="w-80 max-w-[calc(100vw-2rem)] p-1">
        <p v-if="!active" class="px-2 py-2 text-xs text-muted">
          {{ t('community.people.hint') }}
        </p>
        <p v-else-if="loading && !results.length" class="flex items-center gap-2 px-2 py-2 text-xs text-muted">
          <UIcon name="i-lucide-loader-circle" class="size-3.5 animate-spin" />
          <span>{{ t('account.profile.search.searching') }}</span>
        </p>
        <p v-else-if="searched && !results.length" class="px-2 py-2 text-xs text-muted">
          {{ t('community.people.empty') }}
        </p>
        <ul v-else class="flex max-h-80 flex-col overflow-y-auto">
          <li v-for="person in results" :key="person.id">
            <button
              type="button"
              class="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left transition-colors hover:bg-elevated focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
              @click="goToProfile(person)"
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
                <span v-if="person.username" class="block truncate text-[11px] text-dimmed">@{{ person.username }}</span>
              </span>
            </button>
          </li>
        </ul>
      </div>
    </template>
  </UPopover>
</template>
