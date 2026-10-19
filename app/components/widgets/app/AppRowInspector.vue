<script setup lang="ts">
// One row, opened from the Data table: its data as editable JSON (Save stays disabled
// until it parses), its bookkeeping, and Delete behind a confirm.
import type { AppDataRow } from '~/composables/widgets/useWidgetAppData'

const props = defineProps<{
  open: boolean
  row: AppDataRow | null
  canEdit: boolean
  busy: boolean
}>()

const emit = defineEmits<{
  'update:open': [open: boolean]
  save: [data: Record<string, unknown>]
  delete: []
}>()

const { t } = useI18n({ useScope: 'global' })

const text = ref('')
const confirming = ref(false)

watch(
  () => [props.open, props.row?.id, props.row?.updated_at] as const,
  () => {
    if (props.open && props.row) text.value = JSON.stringify(props.row.data ?? {}, null, 2)
  },
  { immediate: true }
)

const parsed = computed<Record<string, unknown> | null>(() => {
  try {
    const v = JSON.parse(text.value)
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
})
const invalid = computed(() => parsed.value === null)

function save() {
  if (!parsed.value || !props.canEdit) return
  emit('save', parsed.value)
}

function onDeleteConfirmed() {
  confirming.value = false
  emit('delete')
}

function stamp(value: string | null | undefined): string {
  if (!value) return ''
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString()
}
</script>

<template>
  <USlideover
    :open="open"
    :title="row?.id ?? ''"
    :description="row ? t('widget.app.data.edit') : ''"
    :ui="{ content: 'max-w-md' }"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #body>
      <div v-if="row" class="app-row-inspector flex flex-col gap-2 text-sm">
        <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[11px] text-dimmed">
          <dt>{{ t('widget.app.data.id') }}</dt>
          <dd class="truncate font-mono">{{ row.id }}</dd>
          <dt>{{ t('widget.app.data.createdBy') }}</dt>
          <dd class="truncate font-mono">{{ row.created_by ?? '—' }}</dd>
          <dt>{{ t('widget.app.data.createdAt') }}</dt>
          <dd>{{ stamp(row.created_at) }}</dd>
          <dt>{{ t('widget.app.data.updatedAt') }}</dt>
          <dd>{{ stamp(row.updated_at) }}</dd>
        </dl>
        <UTextarea
          v-model="text"
          :rows="16"
          class="w-full font-mono"
          :disabled="!canEdit"
          aria-label="JSON"
        />
        <p v-if="invalid" class="text-[11px] text-error">{{ t('widget.app.data.invalidJson') }}</p>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full items-center gap-2">
        <UButton
          v-if="canEdit"
          size="xs"
          color="error"
          variant="ghost"
          icon="i-lucide-trash-2"
          :label="t('widget.app.data.delete')"
          :disabled="busy"
          @click="confirming = true"
        />
        <UButton
          v-if="canEdit"
          class="ml-auto"
          size="xs"
          color="primary"
          :label="t('widget.app.data.save')"
          :loading="busy"
          :disabled="invalid || busy"
          @click="save"
        />
      </div>
    </template>
  </USlideover>

  <UiConfirmModal
    :open="confirming"
    :title="t('widget.app.data.deleteConfirm')"
    :description="t('widget.app.data.deleteDescription')"
    :confirm-label="t('widget.app.data.delete')"
    :cancel-label="t('widget.cancel')"
    @update:open="(open: boolean) => { confirming = open }"
    @confirm="onDeleteConfirmed"
  />
</template>
