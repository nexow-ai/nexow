<script setup lang="ts">
// The row of quick reactions — the 8 PROFILE_REACTION_EMOJIS that grow under the
// cursor, then "+" for the whole catalogue (the DM picker: grouped, per-device
// recents). Shared by the hover/long-press tray on the heart and the click popover
// on the React button, so both say the same thing.
import { PROFILE_POST_INTERACTIONS_KEY, PROFILE_REACTION_EMOJIS } from '~/composables/account/useProfilePostInteractions'

const props = withDefaults(defineProps<{
  postId: string
  /** Dark glass for overlays (tiles, reels). */
  tone?: 'default' | 'dark'
}>(), { tone: 'default' })

const emit = defineEmits<{
  select: [emoji: string]
  /** The full picker opened/closed — the host keeps the tray up meanwhile. */
  picker: [open: boolean]
}>()

const { t } = useI18n({ useScope: 'global' })
const interactions = inject(PROFILE_POST_INTERACTIONS_KEY, null)
const fullPickerOpen = ref(false)

watch(fullPickerOpen, (open) => emit('picker', open))

function pick(emoji: string) {
  fullPickerOpen.value = false
  emit('select', emoji)
}
</script>

<template>
  <div
    class="reaction-tray flex items-center gap-0.5 p-1"
    :class="tone === 'dark' ? 'is-dark' : ''"
    role="toolbar"
    :aria-label="t('community.react.trayLabel')"
  >
    <button
      v-for="(emoji, index) in PROFILE_REACTION_EMOJIS"
      :key="emoji"
      type="button"
      class="reaction-tray__emoji"
      :class="interactions?.hasViewerReaction(props.postId, emoji) ? 'is-active' : ''"
      :style="{ '--i': index }"
      :aria-label="t('account.profile.reactWith', { emoji })"
      @click.stop="pick(emoji)"
    >
      <span>{{ emoji }}</span>
    </button>
    <span class="mx-0.5 h-6 w-px bg-default/70" aria-hidden="true" />
    <AccountMessagesEmojiPicker
      v-model:open="fullPickerOpen"
      :stickers="false"
      side="top"
      align="end"
      @select="(value: string) => pick(value)"
    >
      <button
        type="button"
        class="reaction-tray__more"
        :aria-label="t('account.profile.reactMore')"
        @click.stop
      >
        <UIcon name="i-lucide-plus" class="size-4" />
      </button>
    </AccountMessagesEmojiPicker>
  </div>
</template>

<style scoped>
.reaction-tray__emoji,
.reaction-tray__more {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 2.1rem;
  height: 2.1rem;
  border-radius: 9999px;
  font-size: 1.35rem;
  line-height: 1;
  transition:
    transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1),
    background-color 150ms ease;
}

.reaction-tray__emoji span {
  display: inline-block;
  animation: tray-in 320ms cubic-bezier(0.34, 1.56, 0.64, 1) both;
  animation-delay: calc(var(--i) * 22ms);
}

.reaction-tray__emoji:hover,
.reaction-tray__emoji:focus-visible {
  transform: translateY(-5px) scale(1.38);
  outline: none;
}

/* Neighbours lean in a little — the "magnifier" feel. */
.reaction-tray__emoji:hover + .reaction-tray__emoji,
.reaction-tray__emoji:has(+ .reaction-tray__emoji:hover) {
  transform: translateY(-2px) scale(1.12);
}

.reaction-tray__emoji.is-active {
  background: color-mix(in oklch, var(--ui-primary) 16%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 35%, transparent);
}

.reaction-tray__more {
  color: var(--ui-text-muted);
  font-size: 1rem;
}

.reaction-tray__more:hover {
  color: var(--ui-text-highlighted);
  background: var(--ui-bg-elevated);
}

.is-dark .reaction-tray__more {
  color: rgb(255 255 255 / 0.8);
}

.is-dark .reaction-tray__more:hover {
  background: rgb(255 255 255 / 0.12);
  color: white;
}

@keyframes tray-in {
  0% {
    opacity: 0;
    transform: translateY(8px) scale(0.4);
  }
  100% {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .reaction-tray__emoji span {
    animation: none;
  }

  .reaction-tray__emoji,
  .reaction-tray__more {
    transition: background-color 150ms ease;
  }

  .reaction-tray__emoji:hover,
  .reaction-tray__emoji:focus-visible,
  .reaction-tray__emoji:hover + .reaction-tray__emoji,
  .reaction-tray__emoji:has(+ .reaction-tray__emoji:hover) {
    transform: none;
  }
}
</style>
