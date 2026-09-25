<script setup lang="ts">
// One message bubble, shared by the 1:1 and group threads so both read as the
// same chat. Handles the four shapes a body can take: emoji-art stickers
// (painted large, no chrome), picked stickers (the picture alone, no chrome),
// linkified text, and inline image previews.
//
// Corner shaping is driven by the caller's run flags rather than baked into the
// colour classes — `tail` is the last line of a run, `mid` continues one — so a
// burst of messages reads as one column instead of four identical slabs.
import type { BubbleContent } from '~/utils/community/chatRows'

defineProps<{
  content: BubbleContent
  mine: boolean
  tail: boolean
  mid: boolean
  animate?: boolean
  /** Group threads label the first message of another member's run. */
  authorName?: string | null
}>()

// Images arrive with unknown dimensions, so the list grows after layout has
// already settled — the thread re-runs its follow() on this.
const emit = defineEmits<{ 'media-load': [] }>()

const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <!-- Taken back for everyone: the line stays, so the thread keeps its shape -->
  <div
    v-if="content.deleted"
    class="dm-bubble dm-bubble-deleted flex items-center gap-1.5"
    :class="[tail ? 'dm-bubble-tail' : '', mid ? 'dm-bubble-mid' : '']"
  >
    <UIcon name="i-lucide-ban" class="size-3.5 shrink-0" />
    <span>{{ mine ? t('account.messages.deletedMine') : t('account.messages.deleted') }}</span>
  </div>

  <!-- Sticker art: the glyphs are the message, so no slab around them -->
  <div
    v-else-if="content.jumbo"
    class="dm-sticker"
    :class="animate ? 'dm-bubble-in' : ''"
  >{{ content.jumbo }}</div>

  <!-- A picked sticker: transparent art, so a bubble behind it would only box it in -->
  <img
    v-else-if="content.sticker"
    :src="content.sticker"
    :alt="t('account.messages.emoji.sticker')"
    class="dm-sticker-img"
    :class="animate ? 'dm-bubble-in' : ''"
    loading="lazy"
    decoding="async"
    @load="emit('media-load')"
  >

  <div
    v-else
    class="dm-bubble"
    :class="[
      mine ? 'dm-bubble-me' : 'dm-bubble-them',
      tail ? 'dm-bubble-tail' : '',
      mid ? 'dm-bubble-mid' : '',
      animate ? 'dm-bubble-in' : ''
    ]"
  >
    <p v-if="authorName" class="mb-0.5 text-[10px] font-semibold text-primary">
      {{ authorName }}
    </p>
    <p v-if="content.segments.length" class="whitespace-pre-wrap">
      <template v-for="(seg, i) in content.segments" :key="i">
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
    <div
      v-if="content.attachments?.length"
      class="grid gap-1"
      :class="[
        content.attachments.length > 1 ? 'grid-cols-2' : 'grid-cols-1',
        content.segments.length || authorName ? 'mt-1.5' : ''
      ]"
    >
      <AccountMessagesAttachment
        v-for="file in content.attachments"
        :key="file.path"
        :attachment="file"
        @media-load="emit('media-load')"
      />
    </div>
    <a
      v-for="img in content.images"
      :key="img"
      :href="img"
      target="_blank"
      rel="noopener noreferrer"
      class="block overflow-hidden rounded-lg border border-current/10"
      :class="content.segments.length || authorName ? 'mt-1.5' : ''"
    >
      <img
        :src="img"
        alt=""
        class="max-h-52 w-full bg-elevated/40 object-cover"
        loading="lazy"
        decoding="async"
        @load="emit('media-load')"
      >
    </a>
    <span v-if="content.edited" class="dm-edited">{{ t('account.messages.edited') }}</span>
  </div>
</template>
