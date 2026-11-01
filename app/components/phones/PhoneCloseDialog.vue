<script setup lang="ts">
// Closing a phone widget is not closing a phone. The box can go (the phone comes
// back from the Library), but the number keeps renting — and the device keeps its
// data — until the phone itself is deleted, so the close asks which was meant.
import { computed, ref } from 'vue'
import { usePhones } from '~/composables/phones/usePhones'
import { phoneHasNumber } from '~/utils/phones/phoneKind'

const props = defineProps<{ open: boolean; phoneId: string }>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  /** Close the widget, keep the phone. */
  keep: []
  /** The phone was deleted; close the widget without archiving it. */
  deleted: []
}>()

const { t } = useI18n({ useScope: 'global' })
const phones = usePhones()
const busy = ref(false)
const error = ref('')

const body = computed(() => {
  const row = phones.get(props.phoneId)
  return !row || phoneHasNumber(row) ? t('phones.close.body') : t('phones.close.bodyDevice')
})

function cancel(): void {
  emit('update:open', false)
}

function keep(): void {
  emit('update:open', false)
  emit('keep')
}

async function remove(): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await phones.remove(props.phoneId)
    emit('update:open', false)
    emit('deleted')
  } catch (err) {
    error.value = err instanceof Error && err.message ? err.message : t('phones.editor.deleteFailed')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UModal :open="open" :title="t('phones.close.title')" :description="body" @update:open="emit('update:open', $event)">
    <template #body>
      <p v-if="error" class="mb-2 text-xs text-error">{{ error }}</p>
      <div class="flex flex-wrap items-center justify-end gap-2">
        <UButton color="neutral" variant="ghost" size="sm" :disabled="busy" @click="cancel">{{ t('phones.close.cancel') }}</UButton>
        <UButton color="error" variant="soft" size="sm" icon="i-lucide-trash-2" :disabled="busy" @click="remove">{{ t('phones.close.delete') }}</UButton>
        <UButton color="primary" size="sm" :disabled="busy" @click="keep">{{ t('phones.close.keep') }}</UButton>
      </div>
    </template>
  </UModal>
</template>
