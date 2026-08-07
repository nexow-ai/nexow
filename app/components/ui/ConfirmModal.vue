<script setup lang="ts">
import type { ButtonProps } from '@nuxt/ui'
/**
 * ConfirmModal — a generic destructive-confirmation dialog.
 *
 * Replaces the near-identical confirm UModal duplicated in:
 *   - AppHeader.vue          (close screen)
 *   - WidgetLibraryPanel.vue (delete saved widget)
 *   - DashboardCanvas.vue    (clean / remove dashboard)
 *
 * Each call site only differs by title/description/labels, so those are props.
 * Parents control visibility via v-model:open and react to the action via @confirm.
 */
const props = withDefaults(
  defineProps<{
    open: boolean
    title?: string
    description?: string
    /** Confirm button text. */
    confirmLabel?: string
    /** Confirm button color (defaults to the destructive 'error'). */
    confirmColor?: ButtonProps['color']
    /** Confirm button icon (lucide name). */
    confirmIcon?: string
    /** Cancel button text. */
    cancelLabel?: string
  }>(),
  {
    confirmLabel: 'Confirm',
    confirmColor: 'error',
    confirmIcon: 'i-lucide-trash-2',
    cancelLabel: 'Cancel'
  }
)

const emit = defineEmits<{
  'update:open': [value: boolean]
  confirm: []
}>()

// Cancel/dismiss simply closes the modal.
function onCancel() {
  emit('update:open', false)
}

// Confirm runs the destructive action, then closes the modal.
function onConfirm() {
  emit('confirm')
  emit('update:open', false)
}
</script>

<template>
  <UiModal
    :open="props.open"
    :title="props.title"
    :description="props.description"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton
          :label="props.cancelLabel"
          color="neutral"
          variant="soft"
          @click="onCancel"
        />
        <UButton
          :label="props.confirmLabel"
          :color="props.confirmColor"
          :icon="props.confirmIcon"
          :ui="{ leadingIcon: 'size-4' }"
          @click="onConfirm"
        />
      </div>
    </template>
  </UiModal>
</template>
