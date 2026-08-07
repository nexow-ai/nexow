<script setup lang="ts">
// "Who liked this" popover: the like COUNT becomes a button that lazily loads
// the most recent likers and lists them with profile links. The heart button
// next to it keeps its toggle role untouched.
//
// Serves posts and comments alike — the two like tables are the same shape one
// level apart, and RLS makes both readable exactly when their post is.
import type { Database } from '~/types/database.types'

const props = defineProps<{ kind: 'post' | 'comment', id: string, count: number }>()

const { t } = useI18n({ useScope: 'global' })
const supabase = useSupabaseClient<Database>()

interface Liker {
  id: string
  username: string | null
  display_name: string | null
  avatar_url: string | null
}

const LIMIT = 12

const open = ref(false)
const loading = ref(false)
const likers = ref<Liker[]>([])

/** Newest likers first. Branched rather than parameterized: the two tables key
 *  on different columns, and one query each keeps both ends fully typed. */
async function likerIds(): Promise<string[]> {
  if (props.kind === 'comment') {
    const { data } = await supabase
      .from('profile_post_comment_likes')
      .select('profile_id, created_at')
      .eq('comment_id', props.id)
      .order('created_at', { ascending: false })
      .limit(LIMIT)
    return (data ?? []).map((row) => row.profile_id)
  }
  const { data } = await supabase
    .from('profile_post_likes')
    .select('profile_id, created_at')
    .eq('post_id', props.id)
    .order('created_at', { ascending: false })
    .limit(LIMIT)
  return (data ?? []).map((row) => row.profile_id)
}

async function load() {
  if (loading.value) return
  loading.value = true
  try {
    const ids = await likerIds()
    if (!ids.length) {
      likers.value = []
      return
    }
    const { data: profiles } = await supabase
      .from('profiles')
      .select('id, username, display_name, avatar_url')
      .in('id', ids)
    const byId = new Map((profiles ?? []).map((p) => [p.id, p]))
    likers.value = ids
      .map((id) => byId.get(id))
      .filter((p): p is Liker => !!p)
  } finally {
    loading.value = false
  }
}

// Refetch on each open so the list tracks the live count.
watch(open, (next) => {
  if (next) void load()
})

function name(liker: Liker): string {
  return liker.display_name || liker.username || t('community.post.unnamed')
}

// Plain <a> + guard (not NuxtLink): plain clicks route through
// openCommunityProfile (in-panel peek on the dashboard, page elsewhere);
// modified clicks keep native link behavior (new tab, etc.).
const { openCommunityProfile } = useCommunity()
function onLikerClick(event: MouseEvent, liker: Liker) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  open.value = false
  openCommunityProfile(liker.username)
}
</script>

<template>
  <UPopover v-if="count > 0" v-model:open="open" :content="{ side: 'top', align: 'start' }">
    <button
      type="button"
      class="text-xs tabular-nums hover:underline"
      :aria-label="t('community.likers.title')"
      @click.stop
    >
      {{ count }}
    </button>
    <template #content>
      <div class="max-h-64 w-52 overflow-y-auto p-1">
        <p class="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
          {{ t('community.likers.title') }}
        </p>
        <div v-if="loading && !likers.length" class="flex justify-center py-3">
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-dimmed" />
        </div>
        <template v-else>
          <component
            :is="liker.username ? 'a' : 'div'"
            v-for="liker in likers"
            :key="liker.id"
            :href="liker.username ? `/${liker.username}` : undefined"
            class="flex items-center gap-2 rounded-md px-2 py-1.5"
            :class="liker.username ? 'hover:bg-elevated' : ''"
            @click="liker.username && onLikerClick($event, liker)"
          >
            <UAvatar :src="liker.avatar_url ?? undefined" :alt="name(liker)" size="2xs" />
            <span class="min-w-0 flex-1 truncate text-xs text-default">{{ name(liker) }}</span>
            <span v-if="liker.username" class="shrink-0 text-[10px] text-dimmed">@{{ liker.username }}</span>
          </component>
          <p v-if="count > likers.length" class="px-2 py-1 text-[10px] text-dimmed">
            {{ t('community.likers.more', { n: count - likers.length }) }}
          </p>
        </template>
      </div>
    </template>
  </UPopover>
  <span v-else class="text-xs tabular-nums">{{ count }}</span>
</template>
