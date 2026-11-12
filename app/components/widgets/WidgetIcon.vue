<script setup lang="ts">
// A widget's own icon, where the widget is shown: the canvas header, the tile, the version
// tree. Falls through to the slot (the old marks: site favicon, connection logos, the cube)
// when it has none yet — a first build files one (~/widgets/iconChoice).
//
// Click opens the icon editor when `editable`.
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'

const props = withDefaults(defineProps<{
  widgetId: string
  size?: 'sm' | 'md' | 'lg'
  editable?: boolean
}>(), { size: 'md', editable: false })

const thumbs = useWidgetThumbnails()
// Optional calls: hosts (and their test doubles) may hand over a narrower thumbnails API,
// and a missing icon must fall through to the slot, never take the box down with it.
onMounted(() => { void thumbs.ensureThumbnailsLoaded?.() })

const url = computed(() => thumbs.iconFor?.(props.widgetId))
const sizeClass = computed(() => ({ sm: 'size-3.5', md: 'size-4', lg: 'size-6' })[props.size])
</script>

<template>
  <WidgetsIconEditor v-if="url && editable" :widget-id="widgetId">
    <button type="button" class="inline-flex shrink-0 rounded-[22%] focus-visible:outline-2 focus-visible:outline-primary" @pointerdown.stop @click.stop>
      <img :src="url" alt="" :class="[sizeClass, 'rounded-[22%] object-cover']" draggable="false">
    </button>
  </WidgetsIconEditor>
  <img v-else-if="url" :src="url" alt="" :class="[sizeClass, 'shrink-0 rounded-[22%] object-cover']" draggable="false">
  <slot v-else />
</template>
