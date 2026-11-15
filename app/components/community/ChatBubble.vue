<script setup lang="ts">
// One chat-room message bubble. A new sibling to AccountMessagesBubble, not an
// edit of it: that component's parseBody() pipeline sniffs image URLs out of a
// DM's plain-text body, which a chat-room message never needs — it already
// carries a structured `kind`/`mediaUrl`. Switches on kind instead. Reuses the
// exact CRT bubble CSS classes (app/assets/css/main.css) unmodified.
//
// Text renders through RichText: links, @mentions (to the profile) and #tags. A reply shows
// the message it answers as a quote on top (tap to jump to it); an edited message says so.
import type { ChatRoomMessage } from '~/composables/community/useChatRoomChat'
import { extractFirstLink } from '~/utils/community/textTokens'

const props = defineProps<{
  message: ChatRoomMessage
  mine: boolean
  tail: boolean
  mid: boolean
  animate?: boolean
  authorName?: string | null
  /** The message this one replies to, when it's known. */
  replyTo?: { author: string, snippet: string, deleted: boolean } | null
}>()

const emit = defineEmits<{ 'media-load': [], 'jump-reply': [] }>()

const { t } = useI18n({ useScope: 'global' })

const mediaMeta = computed(() => {
  const meta = props.message.mediaMeta
  return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta as Record<string, unknown> : null
})

const posterUrl = computed(() => {
  const url = mediaMeta.value?.thumbnailUrl
  return typeof url === 'string' ? url : undefined
})

// First https link in a text message: previewed as a card under the text.
const cardUrl = computed(() => {
  if (props.message.kind !== 'text' || !props.message.body) return null
  const url = extractFirstLink(props.message.body)
  return url && /^https:\/\//i.test(url) ? url : null
})

const bubbleClass = computed(() => [
  props.mine ? 'dm-bubble-me' : 'dm-bubble-them',
  props.tail ? 'dm-bubble-tail' : '',
  props.mid ? 'dm-bubble-mid' : '',
  props.animate ? 'dm-bubble-in' : ''
])
</script>

<template>
  <!-- Sticker art: the glyphs are the message, so no slab around them -->
  <div v-if="message.kind === 'sticker' && !message.deletedAt" class="dm-sticker" :class="animate ? 'dm-bubble-in' : ''">
    {{ message.body }}
  </div>

  <div v-else class="dm-bubble" :class="bubbleClass">
    <p v-if="authorName" class="mb-0.5 text-[10px] font-semibold text-primary">
      {{ authorName }}
    </p>

    <p v-if="message.deletedAt" class="italic text-dimmed">
      {{ t('community.chat.thread.deleted') }}
    </p>

    <template v-else>
      <button
        v-if="replyTo"
        type="button"
        class="mb-1 flex w-full min-w-0 flex-col rounded-md border-l-2 border-current/40 bg-current/5 px-2 py-1 text-left text-[11px] leading-4 opacity-80 hover:opacity-100"
        data-testid="room-reply-quote"
        @click="emit('jump-reply')"
      >
        <span class="font-semibold">{{ replyTo.author }}</span>
        <span class="truncate" :class="{ italic: replyTo.deleted }">{{ replyTo.deleted ? t('community.chat.thread.deleted') : replyTo.snippet }}</span>
      </button>
      <p v-if="message.kind === 'text' && message.body" class="whitespace-pre-wrap break-words">
        <CommunityRichText :body="message.body" />
        <span v-if="message.editedAt" class="dm-edited ml-1 text-[10px] opacity-60">{{ t('account.messages.edited') }}</span>
      </p>

      <a
        v-else-if="message.kind === 'image' || message.kind === 'gif'"
        :href="message.mediaUrl ?? undefined"
        target="_blank"
        rel="noopener noreferrer"
        class="block overflow-hidden rounded-lg border border-current/10"
      >
        <img
          :src="message.mediaUrl ?? undefined"
          alt=""
          class="max-h-52 w-full bg-elevated/40 object-contain"
          loading="lazy"
          decoding="async"
          @load="emit('media-load')"
        >
      </a>

      <video
        v-else-if="message.kind === 'video'"
        :src="message.mediaUrl ?? undefined"
        :poster="posterUrl"
        controls
        preload="metadata"
        class="max-h-64 w-full rounded-lg border border-current/10 bg-elevated/40"
        @loadedmetadata="emit('media-load')"
      />
      <CommunityChatLinkCard v-if="cardUrl" :url="cardUrl" @media-load="emit('media-load')" />
    </template>
  </div>
</template>
