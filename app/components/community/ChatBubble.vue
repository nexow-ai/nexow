<script setup lang="ts">
// One chat-room message bubble. A new sibling to AccountMessagesBubble, not an
// edit of it: that component's parseBody() pipeline sniffs image URLs out of a
// DM's plain-text body, which a chat-room message never needs — it already
// carries a structured `kind`/`mediaUrl`. Switches on kind instead. Reuses the
// exact CRT bubble CSS classes (app/assets/css/main.css) unmodified.
import type { ChatRoomMessage } from '~/composables/community/useChatRoomChat'

const props = defineProps<{
  message: ChatRoomMessage
  mine: boolean
  tail: boolean
  mid: boolean
  animate?: boolean
  authorName?: string | null
}>()

const emit = defineEmits<{ 'media-load': [] }>()

const { t } = useI18n({ useScope: 'global' })

const URL_RE = /(https?:\/\/[^\s]+)/g

interface Segment { type: 'text' | 'link', value: string }

const segments = computed<Segment[]>(() => {
  const body = props.message.body ?? ''
  const out: Segment[] = []
  let last = 0
  for (const match of body.matchAll(URL_RE)) {
    const url = match[0]
    const start = match.index ?? 0
    if (start > last) out.push({ type: 'text', value: body.slice(last, start) })
    out.push({ type: 'link', value: url })
    last = start + url.length
  }
  if (last < body.length) out.push({ type: 'text', value: body.slice(last) })
  return out
})

const mediaMeta = computed(() => {
  const meta = props.message.mediaMeta
  return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta as Record<string, unknown> : null
})

const posterUrl = computed(() => {
  const url = mediaMeta.value?.thumbnailUrl
  return typeof url === 'string' ? url : undefined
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
      <p v-if="message.kind === 'text' && segments.length" class="whitespace-pre-wrap">
        <template v-for="(seg, i) in segments" :key="i">
          <a
            v-if="seg.type === 'link'"
            :href="seg.value"
            target="_blank"
            rel="noopener noreferrer"
            class="underline decoration-current/40 underline-offset-2 hover:decoration-current"
          >{{ seg.value }}</a>
          <template v-else>{{ seg.value }}</template>
        </template>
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
    </template>
  </div>
</template>
