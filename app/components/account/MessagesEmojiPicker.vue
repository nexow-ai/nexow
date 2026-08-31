<script setup lang="ts">
// Emoji + sticker + GIF picker. One component serves every compose surface
// (DMs, Rooms, comments, posts) and the per-bubble reaction bar
// (`:stickers="false"` — you react with an emoji, not with art or a GIF).
//
// The trigger is the default slot so each caller keeps its own button. The
// panel is a search field, an optional stickers-view toggle after it, then
// either the emoji category rail or four media tabs (animated stickers, GIFs,
// memes, emoji-art stickers). KLIPY terms: "Search KLIPY" + a via-KLIPY line.
import {
  EMOJI_GROUPS,
  STICKER_PACKS,
  type EmojiGroup
} from '~/utils/community/chatEmoji'
import { searchEmojiCatalogue } from '~/utils/community/emojiSearch'
import { PROFILE_STICKERS, type ProfileSticker } from '~/utils/profile/stickers'
import type { EmojiPickKind, EmojiPickMeta } from '~/utils/community/emojiPick'
import { usePersistedJsonState } from '~/composables/ui-chrome/usePersistedState'
import { useChatGifPicker, type ChatGifKind, type ChatGifResult } from '~/composables/community/useChatGifPicker'

const props = withDefaults(defineProps<{
  /** Show the stickers view (composer only — you can't react with a sticker). */
  stickers?: boolean
  /** Include GIFs/memes in that view. Defaults to the same as `stickers`. */
  gifs?: boolean
  side?: 'top' | 'bottom'
  align?: 'start' | 'center' | 'end'
}>(), { stickers: true, gifs: true, side: 'top', align: 'start' })

const emit = defineEmits<{ select: [value: string, kind: EmojiPickKind, meta?: EmojiPickMeta] }>()

const { t } = useI18n({ useScope: 'global' })
const open = defineModel<boolean>('open', { default: false })
const showMedia = computed(() => props.stickers)
const showKlipy = computed(() => props.stickers && props.gifs)

const RECENT_MAX = 24
const recent = usePersistedJsonState<string[]>(
  'nexow-dm-emoji-recent',
  () => [],
  (v): v is string[] => Array.isArray(v) && v.every((e) => typeof e === 'string')
)

type EmojiTabKind = 'recent' | 'emoji'
interface EmojiTab { key: string, kind: EmojiTabKind, icon: string, label: string, group?: EmojiGroup }

type MediaTab = 'animated' | 'gifs' | 'memes' | 'normal'

const emojiTabs = computed<EmojiTab[]>(() => {
  const out: EmojiTab[] = []
  if (recent.value.length) {
    out.push({ key: 'recent', kind: 'recent', icon: 'i-lucide-history', label: t('account.messages.emoji.recent') })
  }
  for (const group of EMOJI_GROUPS) {
    out.push({
      key: group.id,
      kind: 'emoji',
      icon: group.icon,
      label: t(`account.messages.emoji.groups.${group.id}`),
      group
    })
  }
  return out
})

const mediaTabs = computed<{ key: MediaTab, label: string }[]>(() => {
  const out: { key: MediaTab, label: string }[] = [
    { key: 'animated', label: t('account.messages.emoji.animatedStickers') }
  ]
  if (showKlipy.value) {
    out.push({ key: 'gifs', label: t('account.messages.emoji.gifs') })
    out.push({ key: 'memes', label: t('account.messages.emoji.memes') })
  }
  out.push({ key: 'normal', label: t('account.messages.emoji.normalStickers') })
  return out
})

const mediaOpen = ref(false)
const mediaTab = ref<MediaTab>('animated')
const activeKey = ref('')

const activeEmoji = computed<EmojiTab>(() =>
  emojiTabs.value.find((tab) => tab.key === activeKey.value)
  ?? emojiTabs.value.find((tab) => tab.kind === 'emoji')
  ?? emojiTabs.value[0]!
)

const query = ref('')
const searchingCatalogue = computed(() =>
  query.value.trim().length >= 2 && !mediaOpen.value
)
const catalogueLabels = computed(() => ({
  groups: Object.fromEntries(
    EMOJI_GROUPS.map((group) => [group.id, t(`account.messages.emoji.groups.${group.id}`)])
  ),
  packs: Object.fromEntries(
    STICKER_PACKS.map((pack) => [pack.id, t(`account.messages.emoji.packs.${pack.id}`)])
  )
}))

const searchHits = computed(() => searchingCatalogue.value
  ? searchEmojiCatalogue(query.value, { stickers: props.stickers, labels: catalogueLabels.value })
  : null)

const artStickerHits = computed(() => {
  if (!mediaOpen.value || mediaTab.value !== 'normal' || query.value.trim().length < 2) return null
  // `normalize()` can empty a 2-char query that is all punctuation, and then the
  // search returns null rather than empty hits — same "no results" for this list.
  return searchEmojiCatalogue(query.value, { stickers: true, labels: catalogueLabels.value })?.stickers ?? null
})

const localStickerHits = computed(() => {
  if (!props.stickers) return []
  const q = query.value.trim().toLowerCase()
  if (q.length < 2) return PROFILE_STICKERS
  return PROFILE_STICKERS.filter((sticker) =>
    sticker.label.toLowerCase().includes(q) || sticker.id.includes(q)
  )
})

const media = useChatGifPicker()
const mediaKind = computed<ChatGifKind | null>(() => {
  if (!mediaOpen.value) return null
  if (mediaTab.value === 'animated') return 'sticker'
  if (mediaTab.value === 'gifs') return 'gif'
  if (mediaTab.value === 'memes') return 'meme'
  return null
})

watch([open, mediaKind, query], ([isOpen, kind, q]) => {
  if (!isOpen || !kind) return
  const trimmed = String(q ?? '').trim()
  if (trimmed.length >= 2) media.search(trimmed, kind)
  else if (!trimmed) void media.loadTrending(kind)
})

watch(open, (isOpen) => {
  if (!isOpen) {
    query.value = ''
    mediaOpen.value = false
    mediaTab.value = 'animated'
  }
})

function onEmojiTab(key: string) {
  mediaOpen.value = false
  query.value = ''
  activeKey.value = key
}

function openStickersView() {
  mediaOpen.value = true
  if (!showKlipy.value && mediaTab.value !== 'normal') mediaTab.value = 'normal'
}

function onMediaTab(key: MediaTab) {
  mediaTab.value = key
}

const gridEmojis = computed(() =>
  activeEmoji.value.kind === 'recent' ? recent.value : activeEmoji.value.group?.emojis ?? []
)

const searchPlaceholder = computed(() =>
  mediaOpen.value
    ? t('community.chat.gif.searchPlaceholder')
    : t('account.messages.emoji.searchPlaceholder')
)

function remember(emoji: string) {
  recent.value = [emoji, ...recent.value.filter((e) => e !== emoji)].slice(0, RECENT_MAX)
}

function pickEmoji(emoji: string) {
  remember(emoji)
  emit('select', emoji, 'emoji')
}

function pickSticker(sticker: string) {
  emit('select', sticker, 'sticker')
  open.value = false
}

function localStickerUrl(sticker: ProfileSticker): string {
  return import.meta.client ? `${window.location.origin}${sticker.src}` : sticker.src
}

function pickLocalSticker(sticker: ProfileSticker) {
  emit('select', localStickerUrl(sticker), 'gif', { width: 128, height: 128 })
  open.value = false
}

function pickMedia(result: ChatGifResult) {
  emit('select', result.fullUrl, 'gif', { width: result.width, height: result.height })
  open.value = false
}

function onMediaScroll(event: Event) {
  const el = event.target as HTMLElement
  if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) void media.loadMore()
}

const klipyGrid = computed(() => mediaOpen.value && (mediaTab.value === 'animated' || mediaTab.value === 'gifs' || mediaTab.value === 'memes'))
</script>

<template>
  <UPopover v-model:open="open" :content="{ side, align }">
    <slot />

    <template #content>
      <div class="flex h-[19rem] w-[19rem] max-w-[90vw] flex-col">
        <div class="flex shrink-0 items-center gap-1 border-b border-default p-1.5">
          <UInput
            v-model="query"
            icon="i-lucide-search"
            size="sm"
            autofocus
            class="min-w-0 flex-1"
            :placeholder="searchPlaceholder"
            :aria-label="searchPlaceholder"
          />
          <UTooltip v-if="showMedia" :text="t('account.messages.emoji.mediaOpen')">
            <button
              type="button"
              class="emoji-media-toggle flex size-8 shrink-0 items-center justify-center rounded-md transition-colors"
              :class="mediaOpen ? 'bg-primary/15 text-primary' : 'text-dimmed hover:bg-elevated hover:text-default'"
              :aria-label="t('account.messages.emoji.mediaOpen')"
              :aria-pressed="mediaOpen"
              @click="mediaOpen ? (mediaOpen = false) : openStickersView()"
            >
              <UIcon name="i-lucide-sticker" class="emoji-media-toggle__icon size-4" />
            </button>
          </UTooltip>
        </div>

        <div
          v-if="mediaOpen"
          class="grid shrink-0 grid-cols-2 gap-0.5 border-b border-default px-1 py-1"
        >
          <button
            v-for="tab in mediaTabs"
            :key="tab.key"
            type="button"
            class="rounded-md px-1 py-1 text-[10px] font-medium leading-tight transition-colors"
            :class="mediaTab === tab.key ? 'bg-primary/15 text-primary' : 'text-dimmed hover:bg-elevated hover:text-default'"
            :aria-label="tab.label"
            :aria-pressed="mediaTab === tab.key"
            @click="onMediaTab(tab.key)"
          >{{ tab.label }}</button>
        </div>
        <div
          v-else
          class="flex shrink-0 flex-wrap items-center justify-center gap-0.5 border-b border-default px-1 py-1"
        >
          <UTooltip
            v-for="tab in emojiTabs"
            :key="tab.key"
            :text="tab.label"
          >
            <button
              type="button"
              class="flex size-7 shrink-0 items-center justify-center rounded-md transition-colors"
              :class="!searchHits && activeEmoji.key === tab.key ? 'bg-primary/15 text-primary' : 'text-dimmed hover:bg-elevated hover:text-default'"
              :aria-label="tab.label"
              :aria-pressed="!searchHits && activeEmoji.key === tab.key"
              @click="onEmojiTab(tab.key)"
            >
              <UIcon :name="tab.icon" class="size-4" />
            </button>
          </UTooltip>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto p-1.5" @scroll.passive="onMediaScroll">
          <template v-if="klipyGrid">
            <div v-if="media.loading.value && !media.results.value.length" class="flex h-full items-center justify-center">
              <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
            </div>
            <p v-else-if="media.error.value" class="p-3 text-center text-xs text-dimmed">
              {{ t('community.chat.gif.error') }}
            </p>
            <p v-else-if="!media.results.value.length" class="p-3 text-center text-xs text-dimmed">
              {{ t('community.chat.gif.empty') }}
            </p>
            <div
              v-else
              class="grid gap-1.5"
              :class="mediaTab === 'animated' ? 'grid-cols-3' : 'grid-cols-2'"
            >
              <button
                v-for="result in media.results.value"
                :key="result.id"
                type="button"
                class="overflow-hidden rounded-lg border border-default bg-elevated/40 transition hover:opacity-80"
                :aria-label="mediaTab === 'memes'
                  ? t('account.messages.emoji.sendMeme')
                  : mediaTab === 'gifs'
                    ? t('account.messages.emoji.sendGif')
                    : t('account.messages.emoji.sendSticker', { sticker: t('account.messages.emoji.animatedStickers') })"
                @click="pickMedia(result)"
              >
                <img
                  :src="result.previewUrl"
                  alt=""
                  class="w-full"
                  :class="mediaTab === 'animated' ? 'h-16 object-contain' : 'h-20 object-cover'"
                  loading="lazy"
                >
              </button>
            </div>
            <div v-if="media.loadingMore.value" class="flex justify-center py-2">
              <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-dimmed" />
            </div>
          </template>

          <template v-else-if="searchHits">
            <p
              v-if="!searchHits.emojis.length && !searchHits.stickers.length && !localStickerHits.length"
              class="p-3 text-center text-xs text-dimmed"
            >
              {{ t('account.messages.emoji.searchEmpty') }}
            </p>
            <template v-else>
              <div v-if="searchHits.emojis.length" class="grid grid-cols-8 gap-0.5">
                <button
                  v-for="emoji in searchHits.emojis"
                  :key="emoji"
                  type="button"
                  class="flex size-8 items-center justify-center rounded-md text-lg leading-none transition hover:scale-110 hover:bg-elevated"
                  :aria-label="emoji"
                  @click="pickEmoji(emoji)"
                >{{ emoji }}</button>
              </div>
              <div v-if="searchHits.stickers.length" class="mt-2">
                <p class="dm-divider mb-1 px-1">
                  {{ t('account.messages.emoji.emojiArt') }}
                </p>
                <div class="grid grid-cols-4 gap-1">
                  <button
                    v-for="sticker in searchHits.stickers"
                    :key="sticker"
                    type="button"
                    class="flex h-12 items-center justify-center rounded-lg text-2xl leading-none transition hover:scale-105 hover:bg-elevated"
                    :aria-label="t('account.messages.emoji.sendSticker', { sticker })"
                    @click="pickSticker(sticker)"
                  >{{ sticker }}</button>
                </div>
              </div>
            </template>
          </template>

          <template v-else-if="mediaOpen && mediaTab === 'normal'">
            <div class="mb-2">
              <p class="dm-divider mb-1 px-1">
                {{ t('account.messages.emoji.nexow') }}
              </p>
              <div class="grid grid-cols-4 gap-1">
                <button
                  v-for="sticker in localStickerHits"
                  :key="sticker.id"
                  type="button"
                  class="flex h-12 items-center justify-center rounded-lg transition hover:scale-105 hover:bg-elevated"
                  :aria-label="t('account.messages.emoji.sendSticker', { sticker: sticker.label })"
                  @click="pickLocalSticker(sticker)"
                >
                  <img :src="sticker.src" :alt="sticker.label" class="size-8 object-contain">
                </button>
              </div>
            </div>
            <template v-if="artStickerHits">
              <div v-if="artStickerHits.length" class="mb-2 last:mb-0">
                <p class="dm-divider mb-1 px-1">
                  {{ t('account.messages.emoji.emojiArt') }}
                </p>
                <div class="grid grid-cols-4 gap-1">
                  <button
                    v-for="sticker in artStickerHits"
                    :key="sticker"
                    type="button"
                    class="flex h-12 items-center justify-center rounded-lg text-2xl leading-none transition hover:scale-105 hover:bg-elevated"
                    :aria-label="t('account.messages.emoji.sendSticker', { sticker })"
                    @click="pickSticker(sticker)"
                  >{{ sticker }}</button>
                </div>
              </div>
            </template>
            <template v-else>
              <div v-for="pack in STICKER_PACKS" :key="pack.id" class="mb-2 last:mb-0">
                <p class="dm-divider mb-1 px-1">
                  {{ t(`account.messages.emoji.packs.${pack.id}`) }}
                </p>
                <div class="grid grid-cols-4 gap-1">
                  <button
                    v-for="sticker in pack.stickers"
                    :key="sticker"
                    type="button"
                    class="flex h-12 items-center justify-center rounded-lg text-2xl leading-none transition hover:scale-105 hover:bg-elevated"
                    :aria-label="t('account.messages.emoji.sendSticker', { sticker })"
                    @click="pickSticker(sticker)"
                  >{{ sticker }}</button>
                </div>
              </div>
            </template>
          </template>

          <div v-else class="grid grid-cols-8 gap-0.5">
            <button
              v-for="emoji in gridEmojis"
              :key="emoji"
              type="button"
              class="flex size-8 items-center justify-center rounded-md text-lg leading-none transition hover:scale-110 hover:bg-elevated"
              :aria-label="emoji"
              @click="pickEmoji(emoji)"
            >{{ emoji }}</button>
          </div>
        </div>

        <p
          v-if="klipyGrid"
          class="shrink-0 border-t border-default px-2 py-1 text-center text-[10px] text-dimmed"
        >
          {{ t('community.chat.gif.attribution') }}
        </p>
      </div>
    </template>
  </UPopover>
</template>

<style scoped>
.emoji-media-toggle__icon {
  animation: emoji-media-wiggle 1.4s ease-in-out infinite;
  transform-origin: 50% 70%;
}

@keyframes emoji-media-wiggle {
  0%, 100% { transform: rotate(-10deg) scale(1); }
  50% { transform: rotate(10deg) scale(1.12); }
}

@media (prefers-reduced-motion: reduce) {
  .emoji-media-toggle__icon { animation: none; }
}
</style>
