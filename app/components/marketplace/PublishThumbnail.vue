<script setup lang="ts">
// What the version being published looks like, shown before the author confirms.
// Both publish doors use it: the community post preview and the Sell dialog's review.
//
// The picture arrives in steps (~/marketplace/versionPicture): the stored preview at once,
// then better ones as they land, so `pending` covers both "nothing yet" (a placeholder) and
// "about to be replaced" (a small spinner in the corner). Retake asks for a new capture,
// because a widget photographed mid-load is a picture of a spinner. The frame keeps one
// height throughout, so a swap never moves the buttons under the author's pointer.
const props = defineProps<{
  /** A data URL; absent while there is nothing to show yet. */
  src?: string | null
  /** A better picture is on its way. */
  pending?: boolean
  /** The rail's number for this version (`v{n}`, 0-based like the rail). */
  version?: number | null
  title: string
  /** A new picture can be taken (shows Retake). */
  retakable?: boolean
}>()

const emit = defineEmits<{ retake: [] }>()

const { t } = useI18n({ useScope: 'global' })

/** A picture that fails to decode is no picture. */
const broken = ref(false)
watch(() => props.src, () => { broken.value = false })

const shown = computed(() => (props.src && !broken.value ? props.src : null))
</script>

<template>
  <div
    v-if="shown || props.pending || props.retakable"
    class="relative flex h-48 justify-center overflow-hidden rounded-lg border border-default bg-elevated/40 p-2.5 sm:h-56"
    data-testid="publish-thumbnail"
  >
    <!-- The picture as the gallery will show it: a phone (9:16) card, fitted over a
         blurred copy of itself, on a wash of the same picture. -->
    <img
      v-if="shown"
      :src="shown"
      alt=""
      aria-hidden="true"
      class="phone-backdrop pointer-events-none absolute inset-0 size-full object-cover"
    >
    <div class="publish-thumbnail-phone relative aspect-[9/16] h-full overflow-hidden rounded-xl bg-elevated">
      <template v-if="shown">
        <img
          :src="shown"
          alt=""
          aria-hidden="true"
          class="phone-backdrop pointer-events-none absolute inset-0 size-full object-cover"
        >
        <img
          :src="shown"
          :alt="t('marketplace.publish.thumbnail.alt', { name: props.title })"
          class="absolute inset-0 size-full object-contain"
          @error="broken = true"
        >
      </template>
      <div v-else class="flex size-full flex-col items-center justify-center gap-1.5 px-2 text-center text-[11px] text-dimmed">
        <UIcon
          :name="props.pending ? 'i-lucide-loader-circle' : 'i-lucide-image-off'"
          class="size-4"
          :class="props.pending ? 'animate-spin' : ''"
        />
        {{ props.pending ? t('marketplace.publish.thumbnail.preparing') : t('marketplace.publish.thumbnail.empty') }}
      </div>

      <span
        v-if="typeof props.version === 'number'"
        class="phone-badge absolute bottom-1.5 left-1.5 tabular-nums"
      >v{{ props.version }}</span>
    </div>
    <span
      v-if="shown && props.pending"
      class="absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-full bg-default/90 ring-1 ring-default"
      :title="t('marketplace.publish.thumbnail.updating')"
      :aria-label="t('marketplace.publish.thumbnail.updating')"
    >
      <UIcon name="i-lucide-loader-circle" class="size-3 animate-spin text-muted" />
    </span>
    <UButton
      v-else-if="props.retakable && !props.pending"
      class="absolute right-1.5 top-1.5"
      icon="i-lucide-camera"
      :label="t('marketplace.publish.thumbnail.retake')"
      :title="t('marketplace.publish.thumbnail.retakeHint')"
      color="neutral"
      variant="soft"
      size="xs"
      data-testid="publish-thumbnail-retake"
      @click="emit('retake')"
    />
  </div>
</template>

<style scoped>
/* The phone lifted off the wash behind it. */
.publish-thumbnail-phone {
  box-shadow:
    0 0 0 1px rgb(255 255 255 / 0.14),
    0 12px 28px -14px rgb(0 0 0 / 0.55);
}
</style>
