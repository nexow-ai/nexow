<script setup lang="ts">
// Site mark for a widget that embeds a page — shown in the box header (and the
// collapsed tile) before the title, the same way connection logos already lead
// the title. Live widgets resolve through useWidgetEmbeds; when the runtime is
// unmounted (edit mode, tiled, off-screen) the URL is recovered from the code
// the same way the library panel does (embedUrlFromCode).
import { getActiveVersion } from '~/widgets/db'
import { embedUrlFromCode } from '~/utils/dashboard/embedTarget'

const props = withDefaults(defineProps<{
  widgetId: string
  size?: 'xs' | 'sm' | 'md' | 'lg'
}>(), {
  size: 'md'
})

const { embedUrlFor } = useWidgetEmbeds()
const codeUrl = ref<string | null>(null)

async function loadCodeUrl() {
  codeUrl.value = embedUrlFromCode((await getActiveVersion(props.widgetId))?.code)
}

watch(() => props.widgetId, loadCodeUrl, { immediate: true })
// Runtime clears on edit/tile/teardown — re-read the code so the mark still
// tracks the latest saved URL instead of the previous session's.
watch(() => embedUrlFor(props.widgetId), () => { void loadCodeUrl() })

const url = computed(() => embedUrlFor(props.widgetId) ?? codeUrl.value)
</script>

<template>
  <LibrarySiteIcon v-if="url" :url="url" :size="size" />
  <slot v-else />
</template>
