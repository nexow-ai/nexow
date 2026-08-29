<script setup lang="ts">
// THE ROOM: who is looking at this listing with you, what they are saying, and the
// emoji going past.
//
// Everything here is broadcast — nothing is stored, nothing is moderated, nothing
// outlives the tab. That is the point. A question worth keeping belongs in the
// listing's comments, which are a persisted post; this is for the three seconds where
// two people are looking at the same thing at the same time and one of them says
// "does this do 4h candles?".
//
// Reactions are open to everyone, including signed-out readers: an emoji attributes
// nothing to anybody. Speaking requires an account, because a room whose whole value
// is knowing who is talking gains nothing from anonymous voices.
import { useAssetSocial, ROOM_MESSAGE_MAX } from '~/composables/marketplace/useAssetSocial'
import { QUICK_REACTIONS } from '~/utils/community/chatEmoji'
import { appendEmojiPick } from '~/utils/community/emojiPick'

const props = defineProps<{ assetId: string | null }>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const { otherViewers, messages, floating, say, react } = useAssetSocial(() => props.assetId)

const draft = ref('')
const listEl = ref<HTMLElement | null>(null)

function onSend() {
  if (!auth.isAuthenticated.value) {
    openAuth()
    return
  }
  if (say(draft.value)) draft.value = ''
}

// Follow the conversation. Scrolls the LIST, never the page — the room lives inside a
// listing that the reader may be halfway down.
watch(() => messages.value.length, async () => {
  await nextTick()
  const el = listEl.value
  if (el) el.scrollTop = el.scrollHeight
})
</script>

<template>
  <section class="live-room">
    <header class="live-room-head">
      <span class="live-room-dot" aria-hidden="true" />
      <span class="live-room-title">{{ t('marketplace.room.title') }}</span>
      <span v-if="otherViewers.length" class="live-room-count">
        {{ t('marketplace.social.viewingNow', { count: otherViewers.length }) }}
      </span>
      <span v-else class="live-room-count live-room-count--alone">{{ t('marketplace.room.alone') }}</span>
    </header>

    <!-- Emoji in flight. Absolutely positioned over the room so they read as thrown
         AT the listing rather than as another list of things. -->
    <div class="live-room-floats" aria-hidden="true">
      <span
        v-for="item in floating"
        :key="item.id"
        class="live-room-float"
        :style="{ left: `${item.x * 100}%` }"
      >{{ item.emoji }}</span>
    </div>

    <ol v-if="messages.length" ref="listEl" class="live-room-list">
      <li v-for="message in messages" :key="message.id" class="live-room-line">
        <UAvatar :src="message.avatar ?? undefined" :alt="message.username ?? ''" size="3xs" class="shrink-0" />
        <span class="live-room-who">@{{ message.username ?? t('widget.chat.versionRail.unknownAuthor') }}</span>
        <span class="live-room-said">{{ message.body }}</span>
      </li>
    </ol>
    <p v-else class="live-room-empty">{{ t('marketplace.room.empty') }}</p>

    <div class="live-room-compose">
      <!-- Quick reactions first: the cheapest thing to say, and the only thing a
           signed-out reader can say at all. -->
      <div class="live-room-quick">
        <button
          v-for="emoji in QUICK_REACTIONS"
          :key="emoji"
          type="button"
          class="live-room-emoji"
          :aria-label="t('account.profile.reactWith', { emoji })"
          @click="react(emoji)"
        >{{ emoji }}</button>
      </div>

      <form class="live-room-form" @submit.prevent="onSend">
        <AccountMessagesEmojiTrigger
          side="top"
          align="start"
          @select="(value, kind) => { draft = appendEmojiPick(draft, value, kind) }"
        />
        <UInput
          v-model="draft"
          :maxlength="ROOM_MESSAGE_MAX"
          :placeholder="auth.isAuthenticated.value ? t('marketplace.room.placeholder') : t('marketplace.room.signIn')"
          size="xs"
          class="flex-1"
        />
        <UButton
          type="submit"
          icon="i-lucide-send"
          size="xs"
          color="primary"
          variant="soft"
          :disabled="!draft.trim()"
          :aria-label="t('marketplace.room.send')"
        />
      </form>
    </div>
  </section>
</template>

<style scoped>
.live-room {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  overflow: hidden;
  border-radius: calc(var(--ui-radius) * 2);
  border: 1px solid color-mix(in oklch, var(--ui-primary) 20%, var(--ui-border));
  background: color-mix(in oklch, var(--ui-primary) 4%, transparent);
  padding: 0.5rem;
}

.live-room-head {
  display: flex;
  align-items: center;
  gap: 0.35rem;
}

.live-room-dot {
  height: 5px;
  width: 5px;
  border-radius: 9999px;
  background: var(--ui-primary);
  animation: live-room-pulse 2s ease-in-out infinite;
}

@keyframes live-room-pulse {
  0%, 100% { opacity: 0.45; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1); }
}

.live-room-title {
  font-size: 11px;
  font-weight: 650;
  color: var(--ui-text-highlighted);
}

.live-room-count {
  margin-left: auto;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--ui-primary);
}

.live-room-count--alone {
  color: var(--ui-text-dimmed);
}

.live-room-list {
  display: flex;
  max-height: 8rem;
  flex-direction: column;
  gap: 0.2rem;
  overflow-y: auto;
  scrollbar-width: thin;
}

.live-room-line {
  display: flex;
  align-items: baseline;
  gap: 0.3rem;
  font-size: 11.5px;
  line-height: 1.4;
}

.live-room-who {
  flex-shrink: 0;
  font-weight: 650;
  color: var(--ui-primary);
}

.live-room-said {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--ui-text-highlighted);
}

.live-room-empty {
  font-size: 11px;
  color: var(--ui-text-dimmed);
}

.live-room-compose {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.live-room-quick {
  display: flex;
  flex-wrap: wrap;
  gap: 0.15rem;
}

.live-room-emoji {
  display: inline-flex;
  height: 1.5rem;
  width: 1.5rem;
  align-items: center;
  justify-content: center;
  border-radius: 0.375rem;
  font-size: 13px;
  cursor: pointer;
  transition: background 0.12s, transform 0.12s;
}

.live-room-emoji:hover {
  background: color-mix(in oklch, var(--ui-primary) 14%, transparent);
  transform: translateY(-1px);
}

.live-room-form {
  display: flex;
  align-items: center;
  gap: 0.3rem;
}

/* The floats live above everything and catch no clicks. */
.live-room-floats {
  pointer-events: none;
  position: absolute;
  inset: 0;
  overflow: hidden;
}

.live-room-float {
  position: absolute;
  bottom: 2.5rem;
  font-size: 18px;
  animation: live-room-rise 2.6s ease-out forwards;
}

@keyframes live-room-rise {
  0% { opacity: 0; transform: translateY(10px) scale(0.7); }
  15% { opacity: 1; transform: translateY(0) scale(1.1); }
  100% { opacity: 0; transform: translateY(-70px) scale(0.9); }
}

@media (prefers-reduced-motion: reduce) {
  .live-room-dot { animation: none; opacity: 0.9; }
  .live-room-emoji:hover { transform: none; }
  /* The emoji still appears and still goes away — it just doesn't fly. */
  .live-room-float { animation: live-room-fade 2.6s ease-out forwards; }
  @keyframes live-room-fade {
    0%, 80% { opacity: 1; }
    100% { opacity: 0; }
  }
}
</style>
