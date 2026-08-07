<script setup lang="ts">
// GIF/sticker search popover for the Chat composer, mirroring
// AccountMessagesEmojiPicker's trigger-slot + UPopover shape so both pickers
// sit side by side in the composer. Backed by useChatGifPicker, which proxies
// through /api/community/chat/gifs (Tenor, platform-held key — see
// server/utils/tenorAccess for why the attribution line below stays put).
import { useChatGifPicker, type ChatGifResult } from '~/composables/community/useChatGifPicker'

withDefaults(defineProps<{
  side?: 'top' | 'bottom'
  align?: 'start' | 'center' | 'end'
}>(), { side: 'top', align: 'start' })

const emit = defineEmits<{ select: [url: string, meta: { width: number, height: number }] }>()

const { t } = useI18n({ useScope: 'global' })
const open = defineModel<boolean>('open', { default: false })
const { results, loading, loadingMore, error, query, search, loadTrending, loadMore } = useChatGifPicker()

let loaded = false
watch(open, (isOpen) => {
  if (isOpen && !loaded) {
    loaded = true
    void loadTrending()
  }
})

function pick(result: ChatGifResult) {
  emit('select', result.fullUrl, { width: result.width, height: result.height })
  open.value = false
}

function onScroll(event: Event) {
  const el = event.target as HTMLElement
  if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) void loadMore()
}
</script>

<template>
  <UPopover v-model:open="open" :content="{ side, align }">
    <slot />

    <template #content>
      <div class="flex h-[19rem] w-[19rem] max-w-[90vw] flex-col">
        <div class="shrink-0 border-b border-default p-1.5">
          <UInput
            :model-value="query"
            icon="i-lucide-search"
            size="sm"
            :placeholder="t('community.chat.gif.searchPlaceholder')"
            @update:model-value="search(String($event ?? ''))"
          />
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto p-1.5" @scroll.passive="onScroll">
          <div v-if="loading && !results.length" class="flex h-full items-center justify-center">
            <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
          </div>
          <p v-else-if="error" class="p-3 text-center text-xs text-dimmed">
            {{ t('community.chat.gif.error') }}
          </p>
          <p v-else-if="!results.length" class="p-3 text-center text-xs text-dimmed">
            {{ t('community.chat.gif.empty') }}
          </p>
          <div v-else class="grid grid-cols-2 gap-1.5">
            <button
              v-for="result in results"
              :key="result.id"
              type="button"
              class="overflow-hidden rounded-lg border border-default transition hover:opacity-80"
              @click="pick(result)"
            >
              <img :src="result.previewUrl" alt="" class="h-20 w-full object-cover" loading="lazy">
            </button>
          </div>
          <div v-if="loadingMore" class="flex justify-center py-2">
            <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-dimmed" />
          </div>
        </div>

        <p class="shrink-0 border-t border-default px-2 py-1 text-center text-[10px] text-dimmed">
          {{ t('community.chat.gif.attribution') }}
        </p>
      </div>
    </template>
  </UPopover>
</template>
