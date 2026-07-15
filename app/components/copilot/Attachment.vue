<script setup lang="ts">
// One attachment, rendered two ways: a compact removable `chip` in the composer
// (staged attachments) and a `card` inside a sent message (image thumbnail or a
// collapsible JSON/CSV preview). Shared by CopilotPanel so both surfaces stay
// visually in sync.
import type { CopilotAttachment } from '~/composables/copilot/useCopilot'
import { guessCodeLanguage } from '~/components/code/codeLang'

const props = withDefaults(defineProps<{
  attachment: CopilotAttachment
  variant?: 'card' | 'chip'
  removable?: boolean
}>(), { variant: 'card' })

const emit = defineEmits<{ remove: [] }>()

const isImage = computed(() => props.attachment.kind === 'image')
const icon = computed(() => (isImage.value ? 'i-lucide-image' : 'i-lucide-braces'))

function formatBytes(n?: number): string {
  if (!n || n <= 0) return ''
  const units = ['B', 'KB', 'MB']
  let v = n
  let u = 0
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024
    u++
  }
  return `${v < 10 && u > 0 ? v.toFixed(1) : Math.round(v)} ${units[u]}`
}
const sizeLabel = computed(() => formatBytes(props.attachment.size))

// Card-only: collapsible raw preview for data attachments.
const showData = ref(false)
const dataLang = computed(() => guessCodeLanguage(props.attachment.text ?? ''))
</script>

<template>
  <!-- CHIP: staged in the composer -->
  <div
    v-if="variant === 'chip'"
    class="flex items-center gap-1.5 rounded-md border border-default bg-elevated/60 py-1 pe-1 ps-1 text-xs"
  >
    <img v-if="isImage" :src="attachment.url" :alt="attachment.name" class="size-6 rounded object-cover">
    <span v-else class="flex size-6 items-center justify-center rounded bg-primary/10">
      <UIcon :name="icon" class="size-3.5 text-primary" />
    </span>
    <span class="max-w-28 truncate text-highlighted">{{ attachment.name }}</span>
    <UButton
      v-if="removable"
      icon="i-lucide-x"
      color="neutral"
      variant="ghost"
      size="3xs"
      square
      :aria-label="$t('copilot.removeAttachment')"
      @click="emit('remove')"
    />
  </div>

  <!-- CARD: shown inside a message bubble -->
  <div v-else class="overflow-hidden rounded-lg border border-default bg-default/40">
    <img v-if="isImage" :src="attachment.url" :alt="attachment.name" class="max-h-60 w-full object-contain">
    <div class="flex items-center gap-2 px-2 py-1.5">
      <UIcon :name="icon" class="size-4 shrink-0 text-muted" />
      <span class="min-w-0 flex-1 truncate text-xs font-medium text-highlighted">{{ attachment.name }}</span>
      <span v-if="sizeLabel" class="shrink-0 text-[10px] text-dimmed">{{ sizeLabel }}</span>
      <UButton
        v-if="!isImage && attachment.text"
        :icon="showData ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
        color="neutral"
        variant="ghost"
        size="3xs"
        square
        :aria-label="$t('copilot.togglePreview')"
        @click="showData = !showData"
      />
    </div>
    <div v-if="!isImage && attachment.text && showData" class="border-t border-default">
      <CodeBlock :code="attachment.text" :language="dataLang" />
    </div>
  </div>
</template>
