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
/** Deleting is forever: the first press asks, the second deletes. */
const confirming = ref(false)
/** The phone row is gone already (deleted elsewhere): nothing left to delete. */
const gone = computed(() => !phones.get(props.phoneId))

const body = computed(() => {
  const row = phones.get(props.phoneId)
  return !row || phoneHasNumber(row) ? t('phones.close.body') : t('phones.close.bodyDevice')
})

function cancel(): void {
  confirming.value = false
  emit('update:open', false)
}

function keep(): void {
  emit('update:open', false)
  emit('keep')
}

async function remove(): Promise<void> {
  if (busy.value) return
  if (!confirming.value && !gone.value) {
    confirming.value = true
    return
  }
  busy.value = true
  error.value = ''
  try {
    if (!gone.value) await phones.remove(props.phoneId)
    confirming.value = false
    emit('update:open', false)
    emit('deleted')
  } catch (err) {
    // Already gone on the server: that is what the user wanted.
    if ((err as { code?: string } | null)?.code === 'not_found') {
      emit('update:open', false)
      emit('deleted')
    } else {
      error.value = t('phones.editor.deleteFailed')
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UiModal :open="open" :title="t('phones.close.title')" :description="body" @update:open="emit('update:open', $event)">
    <template #body>
      <p v-if="error" class="mb-2 text-xs text-error">{{ error }}</p>
      <p v-if="confirming" class="mb-2 rounded-md bg-error/10 px-2.5 py-1.5 text-xs text-error" data-phone-delete-confirm>
        {{ phones.get(phoneId) && !phoneHasNumber(phones.get(phoneId)!) ? t('phones.editor.deleteBodyDevice') : t('phones.editor.deleteBody') }}
      </p>
      <div class="flex flex-wrap items-center justify-end gap-2">
        <UButton color="neutral" variant="ghost" size="sm" :disabled="busy" @click="cancel">{{ t('phones.close.cancel') }}</UButton>
        <UButton color="error" :variant="confirming ? 'solid' : 'soft'" size="sm" icon="i-lucide-trash-2" :loading="busy" :disabled="busy" @click="remove">
          {{ gone ? t('phones.close.removeWidget') : confirming ? t('phones.close.deleteForever') : t('phones.close.delete') }}
        </UButton>
        <UButton v-if="!gone" color="primary" size="sm" :disabled="busy" @click="keep">{{ t('phones.close.keep') }}</UButton>
      </div>
    </template>
  </UiModal>
</template>
