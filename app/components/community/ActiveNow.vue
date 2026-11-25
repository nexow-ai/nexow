<script setup lang="ts">
// "Active now": the faces of people who liked, reacted, commented or posted in the
// last few minutes, with a soft pulse. Derived from the live stream itself — no
// presence channel (that would cost every viewer a message per join/leave).
import { useCommunityLive } from '~/composables/community/useCommunityLive'
import { useAuthorDirectory } from '~/composables/community/useAuthorDirectory'
import { isBlockedProfile } from '~/composables/community/useBlockedProfiles'
import { activeActors } from '~/utils/community/liveActivity'
import { useInViewport } from '~/composables/ui-chrome/useInViewport'

const { t } = useI18n({ useScope: 'global' })
const live = useCommunityLive()
const auth = useAuth()
const directory = useAuthorDirectory()

// Re-evaluated as time passes so faces age out without a new event.
const now = ref(Date.now())
let tick: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  tick = setInterval(() => {
    now.value = Date.now()
  }, 30_000)
})
onBeforeUnmount(() => {
  if (tick) clearInterval(tick)
})

// Someone blocked after they showed up here leaves at once, not when they age out.
const ids = computed(() => activeActors(
  live.recent.value.filter((event) => !isBlockedProfile(event.actorId)),
  now.value,
  5 * 60_000,
  3,
  auth.userId.value
))
watch(ids, (next) => {
  if (next.length) void directory.resolve(next)
}, { immediate: true })

// Only people the directory knows: an id it can't resolve (a deleted account) would
// leave an empty capsule that reads like a toggle switch.
const faces = computed(() => ids.value.filter((id) => !!directory.profile(id)))

// The ping loops, so it rests while the panel is closed or scrolled away.
const root = ref<HTMLElement | null>(null)
const onScreen = useInViewport(root)
</script>

<template>
  <!-- Always rendered, so the viewport observer has something to watch from mount. -->
  <span ref="root" class="inline-flex">
    <Transition name="active-now">
      <span v-if="faces.length" class="inline-flex">
        <UTooltip :text="t('community.pulse.activeNow')">
        <span
          class="flex items-center gap-1.5 rounded-full bg-success/10 py-0.5 pl-1.5 pr-1 ring-1 ring-inset ring-success/25"
          :class="{ 'is-resting': !onScreen }"
        >
          <span class="relative flex size-1.5" aria-hidden="true">
            <span class="active-now__ping absolute inline-flex size-full rounded-full bg-success/70" />
            <span class="relative inline-flex size-1.5 rounded-full bg-success" />
          </span>
          <span class="flex -space-x-1">
            <UAvatar
              v-for="id in faces"
              :key="id"
              :src="directory.profile(id)?.avatar_url ?? undefined"
              :alt="directory.profile(id)?.display_name || directory.profile(id)?.username || ''"
              size="3xs"
              class="ring-1 ring-[var(--ui-bg)]"
            />
          </span>
        </span>
        </UTooltip>
      </span>
    </Transition>
  </span>
</template>

<style scoped>
.active-now__ping {
  animation: active-ping 2s cubic-bezier(0, 0, 0.2, 1) infinite;
}

.is-resting .active-now__ping {
  animation-play-state: paused;
}

@keyframes active-ping {
  75%,
  100% {
    transform: scale(2.4);
    opacity: 0;
  }
}

.active-now-enter-active,
.active-now-leave-active {
  transition: opacity 200ms ease, transform 200ms ease;
}

.active-now-enter-from,
.active-now-leave-to {
  opacity: 0;
  transform: scale(0.9);
}

@media (prefers-reduced-motion: reduce) {
  .active-now__ping {
    animation: none;
  }
}
</style>
