<script setup lang="ts">
// Find in the PDF: a query box, "3 of 17", previous / next.
defineProps<{
  count: number
  /** 0-based index of the current hit, -1 when none. */
  index: number
  busy: boolean
}>()

const query = defineModel<string>({ required: true })

const emit = defineEmits<{
  step: [dir: 1 | -1]
  close: []
}>()

const { t } = useI18n({ useScope: 'global' })
function onKey(e: KeyboardEvent) {
  if (e.key === 'Enter') {
    e.preventDefault()
    emit('step', e.shiftKey ? -1 : 1)
  } else if (e.key === 'Escape') {
    e.stopPropagation()
    emit('close')
  }
}
</script>

<template>
  <div class="flex h-9 shrink-0 items-center gap-1 border-b border-default bg-default px-2">
    <UInput
      v-model="query" autofocus size="xs" class="min-w-0 flex-1 sm:max-w-64" icon="i-lucide-search"
      :loading="busy" :placeholder="t('files.pdf.search.placeholder')" :aria-label="t('files.pdf.search.placeholder')"
      @keydown="onKey"
    />
    <span class="shrink-0 px-1 text-[11px] tabular-nums text-muted" aria-live="polite">
      <template v-if="query.trim() && !busy">{{ count ? t('files.pdf.search.count', { n: index + 1, total: count }) : t('files.pdf.search.none') }}</template>
    </span>
    <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-chevron-up" :disabled="!count" :aria-label="t('files.pdf.search.prev')" @click="emit('step', -1)" />
    <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-chevron-down" :disabled="!count" :aria-label="t('files.pdf.search.next')" @click="emit('step', 1)" />
    <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-x" :aria-label="t('files.pdf.search.close')" @click="emit('close')" />
  </div>
</template>
