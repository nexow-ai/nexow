<script setup lang="ts">
// What the version being published looks like, shown before the author confirms.
// Both publish doors use it: the community post preview and the Sell dialog's review.
//
// The picture can arrive late. A canvas widget opens its door on the preview it already
// has stored, and a fresh capture of the running version replaces it a second or two
// later, so `pending` covers both "nothing yet" (a skeleton) and "about to be replaced"
// (a small spinner in the corner). The frame keeps one height either way, so the swap
// never moves the buttons under the author's pointer.
const props = defineProps<{
  /** A data URL or an image URL; absent while there is nothing to show yet. */
  src?: string | null
  /** A fresh capture is on its way. */
  pending?: boolean
  /** The rail's number for this version (`v{n}`, 0-based like the rail). */
  version?: number | null
  title: string
}>()

const { t } = useI18n({ useScope: 'global' })

/** A picture that fails to decode is no picture: fall back to the skeleton or nothing. */
const broken = ref(false)
watch(() => props.src, () => { broken.value = false })

const shown = computed(() => (props.src && !broken.value ? props.src : null))
</script>

<template>
  <div
    v-if="shown || props.pending"
    class="relative flex h-40 items-center justify-center overflow-hidden rounded-lg border border-default bg-elevated/40 sm:h-48"
    data-testid="publish-thumbnail"
  >
    <img
      v-if="shown"
      :src="shown"
      :alt="t('marketplace.publish.thumbnail.alt', { name: props.title })"
      class="max-h-full max-w-full object-contain"
      @error="broken = true"
    >
    <div v-else class="flex flex-col items-center gap-1.5 text-[11px] text-dimmed">
      <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
      {{ t('marketplace.publish.thumbnail.capturing') }}
    </div>

    <span
      v-if="typeof props.version === 'number'"
      class="absolute bottom-1.5 left-1.5 rounded-full bg-default/90 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-highlighted ring-1 ring-default"
    >v{{ props.version }}</span>
    <span
      v-if="shown && props.pending"
      class="absolute right-1.5 top-1.5 flex size-5 items-center justify-center rounded-full bg-default/90 ring-1 ring-default"
      :title="t('marketplace.publish.thumbnail.updating')"
      :aria-label="t('marketplace.publish.thumbnail.updating')"
    >
      <UIcon name="i-lucide-loader-circle" class="size-3 animate-spin text-muted" />
    </span>
  </div>
</template>
