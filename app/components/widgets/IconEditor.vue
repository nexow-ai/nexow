<script setup lang="ts">
// The widget's icon, editable anywhere the widget is — not only from the install sheet.
//
// Same studio as the install sheet (an emoji or a symbol on a colour, or a photo with a crop,
// or a crop of the widget's own still), same storage (the owner's folder), same head field
// the phone reads. The first build files an icon on its own (~/widgets/iconChoice); this is
// where a person replaces it. Where nothing can be uploaded (privacy mode, signed out) the
// choice is kept on the widget as a pending one — shown here, drawn and uploaded by the first
// browser that can — so the editor opens everywhere, not only in the cloud.
import { initialIconChoice } from '~/composables/widgets/useWidgetInstall'
import { PHOTO_NEEDS_UPLOAD, useWidgetAutoIcon } from '~/composables/widgets/useWidgetAutoIcon'
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'
import { getWidgetRecord } from '~/widgets/db'
import { parseIconPending, iconChoiceOf } from '~/widgets/iconChoice'
import type { WidgetIconChoice } from '~/widgets/pwa/iconPalette'

const props = defineProps<{
  widgetId: string
  /** Read-only (a locked screen, a shared one): the picture shows, the editor does not open. */
  disabled?: boolean
}>()

const { t } = useI18n({ useScope: 'global' })
const toast = useToast()
const autoIcon = useWidgetAutoIcon()
const thumbs = useWidgetThumbnails()

const open = ref(false)
/** Nothing can be uploaded from here: the choice is kept on this widget until it can be. */
const local = computed(() => open.value && !autoIcon.canUpload())
const saving = ref(false)
const choice = ref<WidgetIconChoice>({ kind: 'glyph', glyph: 'sparkles', background: '#0D9488' })
const preview = ref<string | null>(null)

async function reset(): Promise<void> {
  const record = await getWidgetRecord(props.widgetId)
  const pending = parseIconPending(record?.iconPending)
  choice.value = pending && !record?.icon
    ? iconChoiceOf(pending)
    : initialIconChoice(props.widgetId, record?.icon)
}

watch(open, (isOpen) => { if (isOpen) void reset() })

// The preview is drawn by the same renderer as the upload, so what shows is what is filed.
watch(choice, async (next) => {
  if (!import.meta.client) return
  try {
    const { previewWidgetIcon } = await import('~/widgets/pwa/iconRender')
    preview.value = (await previewWidgetIcon(next)).icon
  } catch {
    preview.value = null
  }
}, { deep: true })

async function save(): Promise<void> {
  if (saving.value) return
  saving.value = true
  try {
    await autoIcon.save(props.widgetId, choice.value)
    open.value = false
  } catch (err) {
    const photo = err instanceof Error && err.message === PHOTO_NEEDS_UPLOAD
    toast.add({
      title: photo ? t('widget.iconEditor.photoNeedsSignIn') : t('widget.iconEditor.failed'),
      color: 'error',
      icon: 'i-lucide-triangle-alert'
    })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UPopover
    v-model:open="open"
    :disabled="disabled"
    :content="{ side: 'bottom', align: 'start', sideOffset: 6 }"
    :ui="{ content: 'w-80 p-3' }"
  >
    <slot />

    <template #content>
      <div class="flex flex-col gap-3">
        <div class="flex items-center gap-2">
          <img
            v-if="preview"
            :src="preview"
            alt=""
            class="size-9 shrink-0 rounded-[22%]"
            draggable="false"
          >
          <div class="min-w-0">
            <p class="text-sm font-medium text-highlighted">{{ t('widget.iconEditor.title') }}</p>
            <p class="text-xs text-muted">{{ local ? t('widget.iconEditor.localHint') : t('widget.iconEditor.hint') }}</p>
          </div>
        </div>
        <WidgetsInstallIconStudio v-model="choice" :snapshot="thumbs.thumbnailFor(widgetId) ?? null" />
        <div class="flex justify-end gap-2">
          <UButton size="sm" color="neutral" variant="ghost" :label="t('widget.iconEditor.cancel')" @click="open = false" />
          <UButton size="sm" :loading="saving" :label="t('widget.iconEditor.save')" @click="save" />
        </div>
      </div>
    </template>
  </UPopover>
</template>
