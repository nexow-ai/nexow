<script setup lang="ts">
// The Form panel: the PDF's fillable fields as plain inputs. Values are written into the
// file (and its fields' appearances regenerated) on Save.
import type { PdfFormField, PdfFormValue } from '~/files/pdfForm'

const props = defineProps<{
  fields: PdfFormField[]
  values: Record<string, PdfFormValue>
}>()

const emit = defineEmits<{
  update: [name: string, value: PdfFormValue]
  close: []
}>()

const { t } = useI18n({ useScope: 'global' })

// A select item can't carry an empty value; this stands for "nothing chosen".
const NONE = '\u0000none'

function str(name: string): string {
  const v = props.values[name]
  return typeof v === 'string' ? v : ''
}

function list(name: string): string[] {
  const v = props.values[name]
  return Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : []
}

function items(f: PdfFormField, withNone: boolean) {
  const opts = (f.options ?? []).filter((o) => o !== '').map((o) => ({ label: o, value: o }))
  return withNone ? [{ label: t('files.pdf.form.none'), value: NONE }, ...opts] : opts
}

function pick(f: PdfFormField, v: unknown) {
  const value = v === NONE || typeof v !== 'string' ? '' : v
  // An option list holds a list even when it takes one choice.
  emit('update', f.name, f.kind === 'list' ? (value ? [value] : []) : value)
}

const id = (f: PdfFormField) => `pdf-field-${f.name.replace(/[^\w-]/g, '_')}`
</script>

<template>
  <aside class="flex h-full w-full flex-col bg-default">
    <header class="flex h-9 shrink-0 items-center gap-2 border-b border-default px-3">
      <UIcon name="i-lucide-clipboard-list" class="size-4 text-muted" />
      <span class="text-xs font-medium">{{ t('files.pdf.form.title') }}</span>
      <UButton class="ms-auto" size="xs" color="neutral" variant="ghost" icon="i-lucide-x" :aria-label="t('files.pdf.form.close')" @click="emit('close')" />
    </header>
    <div class="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
      <p class="text-[11px] text-muted">{{ t('files.pdf.form.hint') }}</p>
      <div v-for="f in fields" :key="f.name" class="space-y-1">
        <UCheckbox
          v-if="f.kind === 'checkbox'"
          :model-value="values[f.name] === true"
          :label="f.label"
          :disabled="f.readOnly"
          @update:model-value="emit('update', f.name, $event === true)"
        />
        <template v-else>
          <label :for="id(f)" class="block truncate text-xs font-medium" :title="f.name">{{ f.label }}</label>
          <UTextarea
            v-if="f.kind === 'text' && f.multiline"
            :id="id(f)" :model-value="str(f.name)" :maxlength="f.maxLength" :disabled="f.readOnly"
            size="sm" :rows="3" autoresize class="w-full"
            @update:model-value="emit('update', f.name, String($event ?? ''))"
          />
          <UInput
            v-else-if="f.kind === 'text'"
            :id="id(f)" :model-value="str(f.name)" :maxlength="f.maxLength" :disabled="f.readOnly"
            size="sm" class="w-full"
            @update:model-value="emit('update', f.name, String($event ?? ''))"
          />
          <URadioGroup
            v-else-if="f.kind === 'radio'"
            :id="id(f)" :items="items(f, false)" :model-value="str(f.name) || undefined" :disabled="f.readOnly"
            size="sm"
            @update:model-value="pick(f, $event)"
          />
          <USelect
            v-else-if="f.multiple"
            :id="id(f)" :items="items(f, false)" :model-value="list(f.name)" multiple :disabled="f.readOnly"
            size="sm" class="w-full" :placeholder="t('files.pdf.form.choose')"
            @update:model-value="emit('update', f.name, Array.isArray($event) ? $event.map(String) : [])"
          />
          <USelect
            v-else
            :id="id(f)" :items="items(f, true)" :model-value="list(f.name)[0] ?? NONE" :disabled="f.readOnly"
            size="sm" class="w-full"
            @update:model-value="pick(f, $event)"
          />
        </template>
        <p v-if="f.readOnly" class="text-[11px] text-dimmed">{{ t('files.pdf.form.readOnly') }}</p>
      </div>
    </div>
  </aside>
</template>
