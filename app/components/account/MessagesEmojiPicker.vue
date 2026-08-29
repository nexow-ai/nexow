<script setup lang="ts">
// Emoji + sticker + GIF picker. One component serves every compose surface
// (DMs, Rooms, comments, posts) and the per-bubble reaction bar
// (`:stickers="false"` — you react with an emoji, not with art or a GIF).
//
// The trigger is the default slot so each caller keeps its own button; the panel
// is a search field over a category rail over a scrolling grid. Recently used
// emoji come first and persist per device. GIFs and Tenor stickers come from
// /api/community/chat/gifs — the same proxy Rooms used to call from a second
// picker, which is why those GIFs never loaded (mp4-as-<img> + dropped sticker
// formats). Attribution stays on the media tabs (Tenor terms).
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
  /** Show the sticker tab (composer only — you can't react with a sticker). */
  stickers?: boolean
  /** Show the GIF tab. Defaults to the same as `stickers`. */
  gifs?: boolean
  side?: 'top' | 'bottom'
  align?: 'start' | 'center' | 'end'
}>(), { stickers: true, gifs: true, side: 'top', align: 'start' })

const emit = defineEmits<{ select: [value: string, kind: EmojiPickKind, meta?: EmojiPickMeta] }>()

const { t } = useI18n({ useScope: 'global' })
const open = defineModel<boolean>('open', { default: false })
const showGifs = computed(() => props.stickers && props.gifs)

const RECENT_MAX = 24
const recent = usePersistedJsonState<string[]>(
  'nexow-dm-emoji-recent',
  () => [],
  (v): v is string[] => Array.isArray(v) && v.every((e) => typeof e === 'string')
)

type TabKind = 'recent' | 'emoji' | 'stickers' | 'gifs'
interface Tab { key: string, kind: TabKind, icon: string, label: string, group?: EmojiGroup }

const tabs = computed<Tab[]>(() => {
  const out: Tab[] = []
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
  if (props.stickers) {
    out.push({ key: 'stickers', kind: 'stickers', icon: 'i-lucide-sticker', label: t('account.messages.emoji.stickers') })
  }
  if (showGifs.value) {
    out.push({ key: 'gifs', kind: 'gifs', icon: 'i-lucide-image-play', label: t('account.messages.emoji.gifs') })
  }
  return out
})

const activeKey = ref('')
// Prefer a catalogue group over Recent when nothing is selected yet — otherwise
// the first pick inserts Recent at the front of `tabs` and the empty-key
// fallback would yank the grid off the category the user is browsing.
const active = computed<Tab>(() =>
  tabs.value.find((tab) => tab.key === activeKey.value)
  ?? tabs.value.find((tab) => tab.kind === 'emoji')
  ?? tabs.value[0]!
)

const query = ref('')
const searchingCatalogue = computed(() =>
  query.value.trim().length >= 2
  && active.value.kind !== 'gifs'
  && active.value.kind !== 'stickers'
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
  if (active.value.kind !== 'stickers' || query.value.trim().length < 2) return null
  return searchEmojiCatalogue(query.value, { stickers: true, labels: catalogueLabels.value }).stickers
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
  if (active.value.kind === 'gifs') return 'gif'
  if (active.value.kind === 'stickers') return 'sticker'
  return null
})

watch([open, mediaKind, query], ([isOpen, kind, q]) => {
  if (!isOpen || !kind) return
  const trimmed = String(q ?? '').trim()
  if (trimmed.length >= 2) media.search(trimmed, kind)
  else if (!trimmed) void media.loadTrending(kind)
})

watch(open, (isOpen) => {
  if (!isOpen) query.value = ''
})

function onTab(key: string) {
  const next = tabs.value.find((tab) => tab.key === key)
  if (next && next.kind !== 'gifs' && next.kind !== 'stickers') query.value = ''
  activeKey.value = key
}

const gridEmojis = computed(() =>
  active.value.kind === 'recent' ? recent.value : active.value.group?.emojis ?? []
)

const searchPlaceholder = computed(() => {
  if (active.value.kind === 'gifs') return t('community.chat.gif.searchPlaceholder')
  if (active.value.kind === 'stickers') return t('account.messages.emoji.searchStickers')
  return t('account.messages.emoji.searchPlaceholder')
})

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

function pickTenor(result: ChatGifResult) {
  emit('select', result.fullUrl, 'gif', { width: result.width, height: result.height })
  open.value = false
}

function onMediaScroll(event: Event) {
  const el = event.target as HTMLElement
  if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) void media.loadMore()
}
</script>

<template>
  <UPopover v-model:open="open" :content="{ side, align }">
    <slot />

    <template #content>
      <div class="flex h-[19rem] w-[19rem] max-w-[90vw] flex-col">
        <div class="shrink-0 border-b border-default p-1.5">
          <UInput
            v-model="query"
            icon="i-lucide-search"
            size="sm"
            autofocus
            :placeholder="searchPlaceholder"
            :aria-label="searchPlaceholder"
          />
        </div>

        <!-- Category rail — picking an emoji group clears the query so browsing
             and search don't fight. GIF/sticker tabs keep it so "fire" still
             searches Tenor after the user switches. -->
        <div class="flex shrink-0 flex-wrap items-center justify-center gap-0.5 border-b border-default px-1 py-1">
          <UTooltip
            v-for="tab in tabs"
            :key="tab.key"
            :text="tab.label"
          >
            <button
              type="button"
              class="flex size-7 shrink-0 items-center justify-center rounded-md transition-colors"
              :class="!searchHits && active.key === tab.key ? 'bg-primary/15 text-primary' : 'text-dimmed hover:bg-elevated hover:text-default'"
              :aria-label="tab.label"
              :aria-pressed="!searchHits && active.key === tab.key"
              @click="onTab(tab.key)"
            >
              <UIcon :name="tab.icon" class="size-4" />
            </button>
          </UTooltip>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto p-1.5" @scroll.passive="onMediaScroll">
          <!-- GIFs: Tenor only -->
          <template v-if="active.kind === 'gifs'">
            <div v-if="media.loading.value && !media.results.value.length" class="flex h-full items-center justify-center">
              <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
            </div>
            <p v-else-if="media.error.value" class="p-3 text-center text-xs text-dimmed">
              {{ t('community.chat.gif.error') }}
            </p>
            <p v-else-if="!media.results.value.length" class="p-3 text-center text-xs text-dimmed">
              {{ t('community.chat.gif.empty') }}
            </p>
            <div v-else class="grid grid-cols-2 gap-1.5">
              <button
                v-for="result in media.results.value"
                :key="result.id"
                type="button"
                class="overflow-hidden rounded-lg border border-default transition hover:opacity-80"
                :aria-label="t('account.messages.emoji.sendGif')"
                @click="pickTenor(result)"
              >
                <img :src="result.previewUrl" alt="" class="h-20 w-full object-cover" loading="lazy">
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
              <div v-if="localStickerHits.length" class="mt-2">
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

          <template v-else-if="active.kind === 'stickers'">
            <div class="mb-2">
              <p class="dm-divider mb-1 px-1">
                {{ t('account.messages.emoji.nexow') }}
              </p>
              <div class="grid grid-cols-4 gap-1">
                <button
                  v-for="sticker in PROFILE_STICKERS"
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

            <div class="mb-2">
              <p class="dm-divider mb-1 px-1">
                {{ t('account.messages.emoji.stickers') }}
              </p>
              <div v-if="media.loading.value && !media.results.value.length" class="flex justify-center py-4">
                <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
              </div>
              <p v-else-if="media.error.value" class="px-1 py-2 text-center text-xs text-dimmed">
                {{ t('community.chat.gif.error') }}
              </p>
              <div v-else class="grid grid-cols-3 gap-1.5">
                <button
                  v-for="result in media.results.value"
                  :key="result.id"
                  type="button"
                  class="overflow-hidden rounded-lg border border-default bg-elevated/40 transition hover:opacity-80"
                  :aria-label="t('account.messages.emoji.sendSticker', { sticker: t('account.messages.emoji.stickers') })"
                  @click="pickTenor(result)"
                >
                  <img :src="result.previewUrl" alt="" class="h-16 w-full object-contain" loading="lazy">
                </button>
              </div>
              <div v-if="media.loadingMore.value" class="flex justify-center py-2">
                <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-dimmed" />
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
          v-if="active.kind === 'gifs' || active.kind === 'stickers'"
          class="shrink-0 border-t border-default px-2 py-1 text-center text-[10px] text-dimmed"
        >
          {{ t('community.chat.gif.attribution') }}
        </p>
      </div>
    </template>
  </UPopover>
</template>
