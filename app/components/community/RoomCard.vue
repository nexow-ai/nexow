<script setup lang="ts">
// One room in the Rooms tab: a PHONE-SHAPED card (9:16, the Discover mosaic's shape) that the
// room's picture or video fills edge to edge — a room is a place, and the card should look
// like one. A video cover plays, muted and looping, while the card is on screen (never under
// reduced motion). A room with no cover yet (Main, rooms from before covers were required)
// gets its own generated art: a gradient keyed on the room and its kind's mark.
//
// What the room is — its name, what is being said in it, who is there — sits on a frosted
// glass panel at the bottom, always visible (unlike the mosaic's hover glass: a room's
// liveliness IS its picture). Under a mouse the card answers the pointer: a hand cursor,
// a lifted ring and the picture easing in a touch.
//
// A room whose owner is LIVE (useRoomLive) says so first: a red LIVE badge in place of the
// kind badge and a red ring — the list also sorts live rooms to the top (compareRooms).
import { textTileBackground } from '~/utils/community/postVisual'
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'
import { compactCount } from '~/marketplace/cardStats'
import { roomPreviewKey } from '~/utils/community/roomPreview'
import { isRoomCategory, ROOM_CATEGORY_ICONS } from '~/community/roomCategories'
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
  /** A live session is open in the room (chat_rooms.live_started_at). */
  liveStartedAt?: string | null
  /** What the room is about (0210). */
  category?: string | null
  /** The next announced live (0211). */
  nextLiveAt?: string | null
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

const live = computed(() => !!props.room.liveStartedAt)
const category = computed(() => (isRoomCategory(props.room.category) ? props.room.category : null))
/** "Live in 3 h" / "Live Fri 20:00" — when the room's next announced live is (0211). */
const nextLive = computed(() => {
  const at = props.room.nextLiveAt ? Date.parse(props.room.nextLiveAt) : NaN
  if (live.value || !Number.isFinite(at) || at < Date.now() - 30 * 60_000) return null
  const minutes = Math.round((at - Date.now()) / 60_000)
  if (minutes <= 0) return t('community.chat.schedule.startingNow')
  if (minutes < 60) return t('community.chat.schedule.inMinutes', { n: minutes })
  if (minutes < 24 * 60) return t('community.chat.schedule.inHours', { n: Math.round(minutes / 60) })
  return t('community.chat.schedule.onDay', { when: new Intl.DateTimeFormat(locale.value, { weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(at)) })
})

/** What the glass says under the name: the last message, else what the room is about. */
const subtitle = computed(() => {
  if (live.value) return t('community.chat.live.card')
  const tokenKey = roomPreviewKey(props.room.lastMessagePreview)
  const raw = tokenKey ? t(tokenKey) : props.room.lastMessagePreview
  const body = (raw ?? '').replace(/\s+/g, ' ').trim()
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
    class="room-card phone-card group/room relative aspect-[9/16] w-full overflow-hidden rounded-2xl bg-elevated ring-1 ring-default"
    :class="{ 'room-card--unread': room.unread && !live, 'room-card--live': live }"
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
      class="room-card-media absolute inset-0 size-full object-cover"
    />
    <img
      v-else-if="room.coverUrl"
      :src="room.coverUrl"
      alt=""
      class="room-card-media absolute inset-0 size-full object-cover"
      loading="lazy"
      draggable="false"
    >
    <div v-else class="room-card-media absolute inset-0 flex items-center justify-center" :style="{ background: generated }" data-testid="room-card-art">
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
      class="absolute inset-0 z-[1] cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
      :aria-label="t('community.chat.card.open', { room: room.title })"
      @click="emit('open')"
    />

    <!-- Badges: what kind of room, who is in it right now, unread. -->
    <div class="pointer-events-none absolute inset-x-2 top-2 z-[2] flex items-start justify-between gap-1.5">
      <span v-if="live" class="room-live-badge" data-testid="room-card-live">
        <span class="room-live-badge-dot" />
        {{ t('community.chat.live.badge') }}
      </span>
      <span v-else-if="nextLive" class="phone-badge text-sky-200" data-testid="room-card-next-live">
        <UIcon name="i-lucide-calendar-clock" class="size-3" />
        {{ nextLive }}
      </span>
      <span v-else class="phone-badge">
        <UIcon :name="kindIcon" class="size-3" />
        {{ t(`community.chat.card.kind.${kind}`) }}
      </span>
      <div class="flex items-center gap-1">
        <span v-if="room.onlineCount > 0" class="phone-badge text-emerald-300">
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
        :class="uploading ? '' : 'room-cover-btn--hover'"
        :aria-label="t('community.chat.card.changeCover')"
        :title="t('community.chat.card.changeCover')"
        data-testid="room-card-cover"
        @click="fileInput?.click()"
      />
    </template>

    <!-- The glass: the room's name, what's being said, how lively it is. -->
    <div class="phone-glass room-card-glass pointer-events-none absolute inset-x-2 bottom-2 z-[2] flex flex-col gap-1 rounded-xl p-2.5 text-white">
      <p class="line-clamp-2 text-[13px] font-semibold leading-4 drop-shadow-sm" :class="{ 'text-white': room.unread }">{{ room.title }}</p>
      <p v-if="subtitle" class="line-clamp-2 text-[11px] leading-4 text-white/80">{{ subtitle }}</p>
      <div class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] font-medium text-white/75">
        <span v-if="category" class="flex items-center gap-0.5" data-testid="room-card-category">
          <UIcon :name="ROOM_CATEGORY_ICONS[category]" class="size-3" />{{ t(`community.chat.categories.${category}`) }}
        </span>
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
/* The card, its glass and badges are the shared phone card (main.css → "Phone cards"). */
.room-card-media {
  transition: transform 420ms cubic-bezier(0.22, 1, 0.36, 1);
}
@media (hover: hover) {
  .room-card:hover {
    box-shadow:
      0 0 0 2px color-mix(in oklch, var(--ui-primary) 55%, transparent),
      0 14px 30px -14px rgb(0 0 0 / 0.55);
  }
  .room-card:hover .room-card-media {
    transform: scale(1.04);
  }
  /* The owner's cover button only shows when the card is pointed at: always on,
     it sat on top of whatever the cover showed. */
  .room-cover-btn--hover {
    opacity: 0;
    transition: opacity 150ms ease;
  }
  .room-card:hover .room-cover-btn--hover,
  .room-cover-btn--hover:focus-visible {
    opacity: 1;
  }
}
/* A cover full of text (a screenshot) showed straight through the glass and read
   as the card's own text spilling over. A denser glass keeps the card's words alone. */
.room-card-glass {
  background: rgb(10 10 16 / 0.72);
  backdrop-filter: blur(24px) saturate(1.4);
  -webkit-backdrop-filter: blur(24px) saturate(1.4);
}
.room-card--unread {
  box-shadow: 0 0 0 2px color-mix(in oklch, var(--ui-primary) 60%, transparent);
}
.room-card--live {
  box-shadow: 0 0 0 2px rgb(239 68 68 / 0.85);
}
.room-live-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.125rem 0.5rem;
  border-radius: 9999px;
  background: rgb(220 38 38);
  color: white;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  line-height: 1rem;
  box-shadow: 0 2px 8px rgb(220 38 38 / 0.45);
}
.room-live-badge-dot {
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 9999px;
  background: white;
  animation: room-live-blink 1.4s ease-in-out infinite;
}
@keyframes room-live-blink {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.25; }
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
@media (prefers-reduced-motion: reduce) {
  .room-card-media {
    transition: none;
  }
  .room-card:hover .room-card-media {
    transform: none;
  }
  .room-live-dot,
  .room-live-badge-dot {
    animation: none;
  }
}
</style>
