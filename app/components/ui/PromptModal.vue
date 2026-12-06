<script setup lang="ts">
/**
 * PromptModal — asks for one line of text: the in-app replacement for window.prompt,
 * which blocks the page, ignores the theme and is missing in some embedded webviews.
 *
 * Parents control visibility via v-model:open; @submit fires with the trimmed value
 * (never an empty one), then the modal closes itself.
 */
const props = withDefaults(
  defineProps<{
    open: boolean
    title?: string
    description?: string
    /** What the field holds each time the modal opens. */
    initialValue?: string
    submitLabel?: string
    cancelLabel?: string
  }>(),
  { initialValue: '', submitLabel: 'OK', cancelLabel: 'Cancel' }
)

const emit = defineEmits<{
  'update:open': [value: boolean]
  submit: [value: string]
}>()

const value = ref(props.initialValue)
watch(() => props.open, (open) => {
  if (open) value.value = props.initialValue
})

function onSubmit() {
  const text = value.value.trim()
  if (!text) return
  emit('submit', text)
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
    <template #body>
      <form @submit.prevent="onSubmit">
        <UInput v-model="value" autofocus class="w-full" :aria-label="props.title" />
      </form>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton :label="props.cancelLabel" color="neutral" variant="soft" @click="emit('update:open', false)" />
        <UButton :label="props.submitLabel" color="primary" :disabled="!value.trim()" @click="onSubmit" />
      </div>
    </template>
  </UiModal>
</template>
