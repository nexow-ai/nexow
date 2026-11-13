<script setup lang="ts">
// The community, happening: a slim line that narrates the latest thing someone did
// — "Ana reacted 🔥 to BTC desk" — sliding in as it happens. Tap it to open the
// post. Collapses after a quiet spell so it isn't chrome when nothing is going on.
// Fed by useCommunityLive().recent (the broadcast stream) — no queries of its own
// beyond resolving faces.
import type { CommunityFeedItem } from '~/types/profileFeed'
import { useCommunityLive } from '~/composables/community/useCommunityLive'
import { useAuthorDirectory } from '~/composables/community/useAuthorDirectory'
import { parseWidgetArtifact } from '~/utils/community/widgetArtifact'
import type { LiveEvent } from '~/utils/community/liveActivity'

const props = defineProps<{
  /** Loaded posts, to name the post an event is about. */
  posts: CommunityFeedItem[]
}>()

const emit = defineEmits<{ open: [postId: string] }>()

const QUIET_MS = 20_000

const { t } = useI18n({ useScope: 'global' })
const live = useCommunityLive()
const auth = useAuth()
const directory = useAuthorDirectory()

const current = shallowRef<LiveEvent | null>(null)
let quietTimer: ReturnType<typeof setTimeout> | null = null

watch(() => live.recent.value[0], (event) => {
  if (!event || event.actorId === auth.userId.value) return
  current.value = event
  void directory.resolve([event.actorId])
  if (quietTimer) clearTimeout(quietTimer)
  quietTimer = setTimeout(() => {
    current.value = null
    quietTimer = null
  }, QUIET_MS)
})

onBeforeUnmount(() => {
  if (quietTimer) clearTimeout(quietTimer)
})

const actor = computed(() => current.value ? directory.profile(current.value.actorId) : null)
const actorName = computed(() => actor.value?.display_name || actor.value?.username || t('community.pulse.someone'))

function postLabel(postId: string): string {
  const post = props.posts.find((p) => p.id === postId)
  if (!post) return t('community.pulse.aPost')
  if (post.kind === 'widget') {
    const title = parseWidgetArtifact(post.artifact)?.title
    if (title) return title
  }
  const body = post.body?.trim()
  if (body) return body.length > 42 ? `${body.slice(0, 40)}…` : body
  return t('community.pulse.aPost')
}

const sentence = computed(() => {
  const event = current.value
  if (!event) return ''
  const name = actorName.value
  const post = postLabel(event.postId)
  if (event.type === 'react') return t('community.pulse.reacted', { name, emoji: event.emoji ?? '', post })
  if (event.type === 'like') return t('community.pulse.liked', { name, post })
  if (event.type === 'comment') return t('community.pulse.commented', { name, post })
  return t('community.pulse.posted', { name })
})
</script>

<template>
  <Transition name="live-strip">
    <button
      v-if="current"
      type="button"
      class="live-strip mx-3 mb-2 flex h-8 shrink-0 items-center gap-2 overflow-hidden rounded-full bg-elevated/50 px-2.5 text-left ring-1 ring-inset ring-default transition-colors hover:bg-elevated"
      :aria-label="sentence"
      @click="emit('open', current.postId)"
    >
      <span class="relative flex size-2 shrink-0" aria-hidden="true">
        <span class="live-strip__ping absolute inline-flex size-full rounded-full bg-success/70" />
        <span class="relative inline-flex size-2 rounded-full bg-success" />
      </span>
      <span class="shrink-0 text-[10px] font-bold uppercase tracking-wider text-success">{{ t('community.pulse.label') }}</span>
      <span class="relative min-w-0 flex-1 overflow-hidden">
        <Transition name="live-line" mode="out-in">
          <span :key="`${current.postId}:${current.at}:${current.type}`" class="flex min-w-0 items-center gap-1.5">
            <UAvatar
              :src="actor?.avatar_url ?? undefined"
              :alt="actorName"
              size="3xs"
              class="shrink-0"
            />
            <span class="truncate text-xs text-muted">{{ sentence }}</span>
          </span>
        </Transition>
      </span>
    </button>
  </Transition>
</template>

<style scoped>
.live-strip__ping {
  animation: live-ping 1.6s cubic-bezier(0, 0, 0.2, 1) infinite;
}

@keyframes live-ping {
  75%,
  100% {
    transform: scale(2.2);
    opacity: 0;
  }
}

.live-strip-enter-active,
.live-strip-leave-active {
  transition: opacity 200ms ease, transform 240ms cubic-bezier(0.22, 1, 0.36, 1), margin 240ms ease, height 240ms ease;
}

.live-strip-enter-from,
.live-strip-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

.live-line-enter-active,
.live-line-leave-active {
  transition: opacity 180ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
}

.live-line-enter-from {
  opacity: 0;
  transform: translateY(100%);
}

.live-line-leave-to {
  opacity: 0;
  transform: translateY(-100%);
}

@media (prefers-reduced-motion: reduce) {
  .live-strip__ping {
    animation: none;
  }

  .live-line-enter-from,
  .live-line-leave-to,
  .live-strip-enter-from,
  .live-strip-leave-to {
    transform: none;
  }
}
</style>
