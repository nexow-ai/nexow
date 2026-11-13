<script setup lang="ts">
// The reactions on a post at a glance: the top three emoji stacked like faces in a
// crowd, then the total — rolling when it changes. Tap it to see every reaction as a
// chip (hover a chip for WHO reacted, tap it to add/remove your own). When someone
// else reacts live, the stack gives a little glow so the eye finds it.
import { PROFILE_POST_INTERACTIONS_KEY } from '~/composables/account/useProfilePostInteractions'
import { useCommunityLive } from '~/composables/community/useCommunityLive'
import { useInViewport } from '~/composables/ui-chrome/useInViewport'
import { notify } from '~/utils/notify'

const props = withDefaults(defineProps<{
  postId: string
  tone?: 'default' | 'dark'
  size?: 'xs' | 'sm'
  /** Also render when there are no reactions yet (an empty stack). */
  showEmpty?: boolean
}>(), {
  tone: 'default',
  size: 'xs',
  showEmpty: false
})

const emit = defineEmits<{ reacted: [emoji: string] }>()

const { t } = useI18n({ useScope: 'global' })
const interactions = inject(PROFILE_POST_INTERACTIONS_KEY, null)
const live = useCommunityLive()
const auth = useAuth()

const open = ref(false)
const pulsing = ref(false)
let pulseTimer: ReturnType<typeof setTimeout> | null = null

const chips = computed(() => interactions?.topReactions(props.postId) ?? [])
const top = computed(() => chips.value.slice(0, 3))
const total = computed(() => typeof interactions?.reactionTotal === 'function'
  ? interactions.reactionTotal(props.postId)
  : chips.value.reduce((sum, chip) => sum + chip.count, 0))

const root = ref<HTMLElement | null>(null)
const visible = useInViewport(root)
let off: (() => void) | null = null

watch(
  () => [visible.value, props.postId] as const,
  ([isVisible, postId]) => {
    off?.()
    off = null
    if (!isVisible) return
    off = live.onActivity(postId, (event) => {
      if (event.type !== 'react' || event.muted || event.actorId === auth.userId.value) return
      pulsing.value = false
      void nextTick(() => {
        pulsing.value = true
        if (pulseTimer) clearTimeout(pulseTimer)
        pulseTimer = setTimeout(() => {
          pulsing.value = false
        }, 900)
      })
    })
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  off?.()
  if (pulseTimer) clearTimeout(pulseTimer)
})

async function toggle(emoji: string) {
  if (!interactions) return
  const had = interactions.hasViewerReaction(props.postId, emoji)
  const { error } = await interactions.toggleReaction(props.postId, emoji)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('account.profile.reactFailed') })
    return
  }
  if (!error && !had) {
    live.burst(props.postId, 'react', emoji)
    emit('reacted', emoji)
  }
}
</script>

<template>
  <span ref="root" class="inline-flex">
    <UPopover
      v-if="total > 0 || showEmpty"
      v-model:open="open"
      :content="{ side: 'top', align: 'start', sideOffset: 6 }"
    >
      <button
        type="button"
        class="reaction-summary inline-flex items-center gap-1 rounded-full px-1.5 transition-colors"
        :class="[
          tone === 'dark' ? 'text-white/90 hover:bg-white/10' : 'text-muted hover:bg-elevated hover:text-highlighted',
          size === 'xs' ? 'h-7 text-xs' : 'h-6 text-[11px]',
          pulsing ? 'is-pulsing' : ''
        ]"
        :aria-label="t('community.react.summary', { n: total }, total)"
      >
        <span class="reaction-stack flex items-center">
          <span
            v-for="(chip, index) in top"
            :key="chip.emoji"
            class="reaction-stack__face"
            :class="[
              tone === 'dark' ? 'is-dark' : '',
              size === 'xs' ? 'size-5 text-[12px]' : 'size-[1.125rem] text-[11px]'
            ]"
            :style="{ zIndex: 3 - index }"
          >{{ chip.emoji }}</span>
        </span>
        <CommunityAnimatedCount :value="total" class="font-medium" />
      </button>
      <template #content>
        <div class="flex max-w-72 flex-wrap items-center gap-1 p-1.5">
          <CommunityReactionPeople
            v-for="chip in chips"
            :key="chip.emoji"
            :post-id="postId"
            :emoji="chip.emoji"
            :count="chip.count"
          >
            <button
              type="button"
              class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors"
              :class="interactions?.hasViewerReaction(postId, chip.emoji)
                ? 'border-primary/40 bg-primary/10 text-highlighted'
                : 'border-default bg-elevated/40 hover:bg-elevated'"
              :aria-pressed="interactions?.hasViewerReaction(postId, chip.emoji) ?? false"
              :aria-label="t('account.profile.reactWith', { emoji: chip.emoji })"
              @click="toggle(chip.emoji)"
            >
              <span>{{ chip.emoji }}</span>
              <span class="tabular-nums text-dimmed">{{ chip.count }}</span>
            </button>
          </CommunityReactionPeople>
        </div>
      </template>
    </UPopover>
  </span>
</template>

<style scoped>
/* Each emoji sits on its own little coin, ringed in the surface colour, so the
   overlap reads as a stack instead of glyphs colliding. */
.reaction-stack__face {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  line-height: 1;
  background: var(--ui-bg-elevated);
  box-shadow: 0 0 0 1.5px var(--ui-bg);
}

.reaction-stack__face.is-dark {
  background: rgb(23 23 23 / 0.75);
  box-shadow: 0 0 0 1.5px rgb(0 0 0 / 0.45);
}

.reaction-stack__face + .reaction-stack__face {
  margin-left: -0.25rem;
}

.reaction-summary.is-pulsing .reaction-stack {
  animation: stack-pulse 900ms cubic-bezier(0.2, 1.4, 0.4, 1);
}

.reaction-summary.is-pulsing {
  animation: summary-glow 900ms ease-out;
}

@keyframes stack-pulse {
  0% {
    transform: scale(1);
  }
  30% {
    transform: scale(1.18);
  }
  100% {
    transform: scale(1);
  }
}

@keyframes summary-glow {
  0% {
    box-shadow: 0 0 0 0 color-mix(in oklch, var(--ui-primary) 45%, transparent);
  }
  100% {
    box-shadow: 0 0 0 8px color-mix(in oklch, var(--ui-primary) 0%, transparent);
  }
}

@media (prefers-reduced-motion: reduce) {
  .reaction-summary.is-pulsing .reaction-stack,
  .reaction-summary.is-pulsing {
    animation: none;
  }
}
</style>
