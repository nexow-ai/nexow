<script setup lang="ts">
// Emoji + sticker picker for the DM chat. One component serves both callers:
// the composer (full catalogue, stickers included) and the per-bubble reaction
// bar (`:stickers="false"` — you react with an emoji, not with art).
//
// The trigger is the default slot so each caller keeps its own button; the panel
// is a search field over a category rail over a scrolling grid. Recently used
// emoji come first and persist per device, which is what makes the picker fast
// on the second use. Search is the same field in chat and on the rail icon.
import {
  EMOJI_GROUPS,
  STICKER_PACKS,
  type EmojiGroup
} from '~/utils/community/chatEmoji'
import { searchEmojiCatalogue } from '~/utils/community/emojiSearch'
import { usePersistedJsonState } from '~/composables/ui-chrome/usePersistedState'

const props = withDefaults(defineProps<{
  /** Show the sticker tab (composer only — you can't react with a sticker). */
  stickers?: boolean
  side?: 'top' | 'bottom'
  align?: 'start' | 'center' | 'end'
}>(), { stickers: true, side: 'top', align: 'start' })

const emit = defineEmits<{ select: [value: string, kind: 'emoji' | 'sticker'] }>()

const { t } = useI18n({ useScope: 'global' })
const open = defineModel<boolean>('open', { default: false })

const RECENT_MAX = 24
const recent = usePersistedJsonState<string[]>(
  'nexow-dm-emoji-recent',
  () => [],
  (v): v is string[] => Array.isArray(v) && v.every((e) => typeof e === 'string')
)

type TabKind = 'recent' | 'emoji' | 'stickers'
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
const searchHits = computed(() => searchEmojiCatalogue(query.value, {
  stickers: props.stickers,
  labels: {
    groups: Object.fromEntries(
      EMOJI_GROUPS.map((group) => [group.id, t(`account.messages.emoji.groups.${group.id}`)])
    ),
    packs: Object.fromEntries(
      STICKER_PACKS.map((pack) => [pack.id, t(`account.messages.emoji.packs.${pack.id}`)])
    )
  }
}))

watch(open, (isOpen) => {
  if (!isOpen) query.value = ''
})

function onTab(key: string) {
  query.value = ''
  activeKey.value = key
}

const gridEmojis = computed(() =>
  active.value.kind === 'recent' ? recent.value : active.value.group?.emojis ?? []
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
            :placeholder="t('account.messages.emoji.searchPlaceholder')"
            :aria-label="t('account.messages.emoji.searchPlaceholder')"
          />
        </div>

        <!-- Category rail — picking a tab clears the query so browsing and
             search don't fight over the same grid. -->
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

        <!-- Grid -->
        <div class="min-h-0 flex-1 overflow-y-auto p-1.5">
          <template v-if="searchHits">
            <p
              v-if="!searchHits.emojis.length && !searchHits.stickers.length"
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
                  {{ t('account.messages.emoji.stickers') }}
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
      </div>
    </template>
  </UPopover>
</template>
