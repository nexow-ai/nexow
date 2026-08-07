<script setup lang="ts">
// "Who reacted with this emoji" hover popover. Wraps a reaction chip (the
// default slot): hovering reveals the reactors, clicking keeps the chip's
// toggle role untouched. Same lazy two-step fetch as PostLikers.
import type { Database } from '~/types/database.types'

const props = defineProps<{ postId: string, emoji: string, count: number }>()

const { t } = useI18n({ useScope: 'global' })
const supabase = useSupabaseClient<Database>()

interface Reactor {
  id: string
  username: string | null
  display_name: string | null
  avatar_url: string | null
}

const LIMIT = 12

const open = ref(false)
const loading = ref(false)
const reactors = ref<Reactor[]>([])

async function load() {
  if (loading.value) return
  loading.value = true
  try {
    const { data: rows } = await supabase
      .from('profile_post_reactions')
      .select('profile_id, created_at')
      .eq('post_id', props.postId)
      .eq('emoji', props.emoji)
      .order('created_at', { ascending: false })
      .limit(LIMIT)
    const ids = (rows ?? []).map((row) => row.profile_id)
    if (!ids.length) {
      reactors.value = []
      return
    }
    const { data: profiles } = await supabase
      .from('profiles')
      .select('id, username, display_name, avatar_url')
      .in('id', ids)
    const byId = new Map((profiles ?? []).map((p) => [p.id, p]))
    reactors.value = ids
      .map((id) => byId.get(id))
      .filter((p): p is Reactor => !!p)
  } finally {
    loading.value = false
  }
}

// Refetch on each open so the list tracks live toggles.
watch(open, (next) => {
  if (next) void load()
})

function name(reactor: Reactor): string {
  return reactor.display_name || reactor.username || t('community.post.unnamed')
}

const { openCommunityProfile } = useCommunity()
function onReactorClick(event: MouseEvent, reactor: Reactor) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  open.value = false
  openCommunityProfile(reactor.username)
}
</script>

<template>
  <UPopover v-model:open="open" mode="hover" :open-delay="300" :content="{ side: 'top', align: 'start' }">
    <slot />
    <template #content>
      <div class="max-h-64 w-52 overflow-y-auto p-1">
        <p class="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
          {{ t('community.reactions.who', { emoji }) }}
        </p>
        <div v-if="loading && !reactors.length" class="flex justify-center py-3">
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-dimmed" />
        </div>
        <template v-else>
          <component
            :is="reactor.username ? 'a' : 'div'"
            v-for="reactor in reactors"
            :key="reactor.id"
            :href="reactor.username ? `/${reactor.username}` : undefined"
            class="flex items-center gap-2 rounded-md px-2 py-1.5"
            :class="reactor.username ? 'hover:bg-elevated' : ''"
            @click="reactor.username && onReactorClick($event, reactor)"
          >
            <UAvatar :src="reactor.avatar_url ?? undefined" :alt="name(reactor)" size="2xs" />
            <span class="min-w-0 flex-1 truncate text-xs text-default">{{ name(reactor) }}</span>
            <span v-if="reactor.username" class="shrink-0 text-[10px] text-dimmed">@{{ reactor.username }}</span>
          </component>
          <p v-if="count > reactors.length" class="px-2 py-1 text-[10px] text-dimmed">
            {{ t('community.likers.more', { n: count - reactors.length }) }}
          </p>
        </template>
      </div>
    </template>
  </UPopover>
</template>
