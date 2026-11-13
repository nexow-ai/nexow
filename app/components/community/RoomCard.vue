<script setup lang="ts">
// One room in the Rooms tab: a PHONE-SHAPED card (9:16, the Discover mosaic's shape) that the
// room's picture or video fills edge to edge — a room is a place, and the card should look
// like one. A video cover plays, muted and looping, while the card is on screen (never under
// reduced motion). A room with no cover yet (Main, rooms from before covers were required)
// gets its own generated art: a gradient keyed on the room and its kind's mark.
//
// What the room is — its name, what is being said in it, who is there — sits on a frosted
// glass panel at the bottom, always visible (unlike the mosaic's hover glass: a room's
// liveliness IS its picture). No hover motion: a stronger ring, nothing moves.
import { textTileBackground } from '~/utils/community/postVisual'
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'
import { compactCount } from '~/marketplace/cardStats'
import type { ChatRoomKind } from '~/composables/community/useChatRooms'

export interface RoomCardData {
  id: string
  kind?: ChatRoomKind
  title: string
  description: string | null
  coverUrl: string | null
  coverKind: 'image' | 'video' | null
  memberCount: number
  onlineCount: number
  assetCount: number
  messageCount: number
  lastMessageAt?: string
  lastMessagePreview?: string | null
  lastMessageMine?: boolean
  unread?: boolean
}

const props = withDefaults(defineProps<{
  room: RoomCardData
  /** The viewer owns it: offer to change its cover. */
  editable?: boolean
  /** A new cover is uploading. */
  uploading?: boolean
  /** Position in the grid, for the staggered first entrance. */
  index?: number
}>(), { editable: false, uploading: false, index: 0 })

const emit = defineEmits<{ open: []; changeCover: [file: File] }>()

const { t, locale } = useI18n({ useScope: 'global' })
const { relativeTime } = useRelativeTime(() => t('account.messages.now'), { locale })

const kind = computed<ChatRoomKind>(() => props.room.kind ?? 'public')
const kindIcon = computed(() => (kind.value === 'main' ? 'i-lucide-flame' : kind.value === 'private' ? 'i-lucide-lock' : 'i-lucide-globe'))
const generated = computed(() => textTileBackground(props.room.id))

/** What the glass says under the name: the last message, else what the room is about. */
const subtitle = computed(() => {
  const body = (props.room.lastMessagePreview ?? '').replace(/\s+/g, ' ').trim()
  if (body) return props.room.lastMessageMine ? t('account.messages.youPrefix', { text: body }) : body
  return props.room.description ?? ''
})

// ---- A video cover plays only while the card is on screen. ------------------------------
const root = ref<HTMLElement | null>(null)
const video = ref<HTMLVideoElement | null>(null)
const reducedMotion = import.meta.client && typeof matchMedia === 'function'
  && matchMedia('(prefers-reduced-motion: reduce)').matches
let observer: IntersectionObserver | null = null
onMounted(() => {
  if (reducedMotion || typeof IntersectionObserver === 'undefined' || !root.value) return
  observer = new IntersectionObserver(([entry]) => {
    const v = video.value
    if (!v) return
    if (entry?.isIntersecting) void v.play().catch(() => {})
    else v.pause()
  }, { threshold: 0.35 })
  observer.observe(root.value)
})
onBeforeUnmount(() => observer?.disconnect())

// ---- Owner: a new cover. -------------------------------------------------------------------
const fileInput = ref<HTMLInputElement | null>(null)
function onFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) emit('changeCover', file)
}
</script>

<template>
  <article
    ref="root"
    class="room-card relative aspect-[9/16] w-full overflow-hidden rounded-2xl bg-elevated ring-1 ring-default"
    :class="{ 'room-card--unread': room.unread }"
    :style="{ '--d': `${Math.min(index, 12) * 40}ms` }"
    data-testid="room-card"
  >
    <!-- The picture: the room's cover, or its generated art. -->
    <video
      v-if="room.coverKind === 'video' && room.coverUrl"
      ref="video"
      :src="room.coverUrl"
      muted
      loop
      playsinline
      preload="metadata"
      class="absolute inset-0 size-full object-cover"
    />
    <img
      v-else-if="room.coverUrl"
      :src="room.coverUrl"
      alt=""
      class="absolute inset-0 size-full object-cover"
      loading="lazy"
      draggable="false"
    >
    <div v-else class="absolute inset-0 flex items-center justify-center" :style="{ background: generated }" data-testid="room-card-art">
      <span class="room-card-art-light" aria-hidden="true" />
      <span class="relative flex size-16 items-center justify-center rounded-full bg-white/18 shadow-xl ring-1 ring-white/35 backdrop-blur-sm">
        <UIcon :name="kindIcon" class="size-8 text-white" />
      </span>
    </div>
    <!-- Legibility for the glass and badges over any picture. -->
    <span class="room-card-shade pointer-events-none absolute inset-0" aria-hidden="true" />

    <!-- The whole card opens the room. -->
    <button
      type="button"
      class="absolute inset-0 z-[1] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
      :aria-label="t('community.chat.card.open', { room: room.title })"
      @click="emit('open')"
    />

    <!-- Badges: what kind of room, who is in it right now, unread. -->
    <div class="pointer-events-none absolute inset-x-2 top-2 z-[2] flex items-start justify-between gap-1.5">
      <span class="room-badge">
        <UIcon :name="kindIcon" class="size-3" />
        {{ t(`community.chat.card.kind.${kind}`) }}
      </span>
      <div class="flex items-center gap-1">
        <span v-if="room.onlineCount > 0" class="room-badge text-emerald-300">
          <span class="room-live-dot" />
          {{ compactCount(room.onlineCount) }}
        </span>
        <span v-if="room.unread" class="size-2.5 rounded-full bg-primary ring-2 ring-white/70" :aria-label="t('community.chat.card.unread')" />
      </div>
    </div>

    <!-- Owner: change the cover. -->
    <template v-if="editable">
      <input ref="fileInput" type="file" accept="image/*,video/*" class="hidden" @change="onFile">
      <UButton
        size="xs"
        color="neutral"
        variant="soft"
        :icon="uploading ? undefined : 'i-lucide-image-up'"
        :loading="uploading"
        class="room-cover-btn absolute right-2 top-9 z-[2] rounded-full"
        :aria-label="t('community.chat.card.changeCover')"
        :title="t('community.chat.card.changeCover')"
        data-testid="room-card-cover"
        @click="fileInput?.click()"
      />
    </template>

    <!-- The glass: the room's name, what's being said, how lively it is. -->
    <div class="room-glass pointer-events-none absolute inset-x-2 bottom-2 z-[2] flex flex-col gap-1 rounded-xl p-2.5 text-white">
      <p class="line-clamp-2 text-[13px] font-semibold leading-4 drop-shadow-sm" :class="{ 'text-white': room.unread }">{{ room.title }}</p>
      <p v-if="subtitle" class="line-clamp-2 text-[11px] leading-4 text-white/80">{{ subtitle }}</p>
      <div class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] font-medium text-white/75">
        <span v-if="kind !== 'main'" class="flex items-center gap-0.5">
          <UIcon name="i-lucide-users" class="size-3" />{{ compactCount(room.memberCount) }}
        </span>
        <span v-if="room.messageCount > 0" class="flex items-center gap-0.5">
          <UIcon name="i-lucide-message-circle" class="size-3" />{{ compactCount(room.messageCount) }}
        </span>
        <span v-if="room.assetCount > 0" class="flex items-center gap-0.5">
          <UIcon name="i-lucide-image" class="size-3" />{{ compactCount(room.assetCount) }}
        </span>
        <span v-if="room.lastMessageAt" class="ml-auto tabular-nums text-white/60">{{ relativeTime(room.lastMessageAt) }}</span>
      </div>
      <!-- Directory: Join / Open. -->
      <div v-if="$slots.action" class="pointer-events-auto mt-1">
        <slot name="action" />
      </div>
    </div>
  </article>
</template>

<style scoped>
.room-card {
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.06);
  transition:
    box-shadow 200ms ease,
    opacity 380ms ease var(--d, 0ms),
    translate 480ms cubic-bezier(0.22, 1, 0.36, 1) var(--d, 0ms);
}
/* Static hover: a stronger ring and shadow, no movement. */
.room-card:hover {
  box-shadow:
    0 0 0 1px var(--ui-border-accented),
    0 10px 24px -12px rgb(0 0 0 / 0.45);
}
.room-card--unread {
  box-shadow: 0 0 0 2px color-mix(in oklch, var(--ui-primary) 60%, transparent);
}
@starting-style {
  .room-card {
    opacity: 0;
    translate: 0 10px;
  }
}
.room-card-art-light {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(70% 55% at 22% 12%, rgb(255 255 255 / 0.28), transparent 70%),
    radial-gradient(60% 50% at 88% 100%, rgb(0 0 0 / 0.22), transparent 70%);
}
.room-card-shade {
  background: linear-gradient(to bottom, rgb(0 0 0 / 0.28), transparent 22%, transparent 55%, rgb(0 0 0 / 0.45));
}
.room-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  height: 1.25rem;
  padding: 0 0.45rem;
  border-radius: 9999px;
  font-size: 10px;
  font-weight: 600;
  color: white;
  background: rgb(0 0 0 / 0.45);
  backdrop-filter: blur(6px);
}
.room-live-dot {
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 9999px;
  background: rgb(52 211 153);
  box-shadow: 0 0 0 0 rgb(52 211 153 / 0.7);
  animation: room-live 1.8s ease-out infinite;
}
@keyframes room-live {
  0% { box-shadow: 0 0 0 0 rgb(52 211 153 / 0.7); }
  80%, 100% { box-shadow: 0 0 0 6px rgb(52 211 153 / 0); }
}
/* The Discover mosaic's glass, always shown. */
.room-glass {
  background: rgb(10 10 16 / 0.56);
  backdrop-filter: blur(18px) saturate(1.5);
  -webkit-backdrop-filter: blur(18px) saturate(1.5);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 0.18),
    0 0 0 1px rgb(255 255 255 / 0.1),
    0 8px 24px -12px rgb(0 0 0 / 0.5);
}
@media (prefers-reduced-motion: reduce) {
  .room-live-dot {
    animation: none;
  }
}
</style>
