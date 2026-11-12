<script setup lang="ts">
// The sheet tabs under the grid. While editing: add a sheet, rename one (double-click,
// or the active tab's menu), delete one. Hidden sheets aren't listed (as in Excel).
import { computed, nextTick, ref } from 'vue'
import type { DropdownMenuItem } from '@nuxt/ui'

const props = defineProps<{
  /** Visible sheets, with their index in the workbook. */
  sheets: Array<{ index: number, name: string }>
  active: number
  editing: boolean
  /** The workbook has more than one sheet (one can be deleted). */
  canDelete: boolean
}>()

const emit = defineEmits<{
  select: [index: number]
  add: []
  rename: [index: number, name: string]
  remove: [index: number]
}>()

const { t } = useI18n({ useScope: 'global' })

const renaming = ref<number | null>(null)
const draft = ref('')
const input = ref<HTMLInputElement[] | HTMLInputElement | null>(null)
/** The tab a right-click (or the active tab's menu) is about. */
const menuFor = ref(props.active)

async function startRename(index: number) {
  if (!props.editing) return
  renaming.value = index
  draft.value = props.sheets.find((s) => s.index === index)?.name ?? ''
  await nextTick()
  const el = Array.isArray(input.value) ? input.value[0] : input.value
  el?.focus()
  el?.select()
}

function finishRename(save: boolean) {
  const index = renaming.value
  if (index === null) return
  renaming.value = null
  const name = draft.value.trim()
  const current = props.sheets.find((s) => s.index === index)?.name
  if (save && name !== current) emit('rename', index, name)
}

function menuOf(index: number): DropdownMenuItem[][] {
  return [[
    { label: t('files.sheet.renameSheet'), icon: 'i-lucide-pencil-line', onSelect: () => void startRename(index) },
    { label: t('files.sheet.deleteSheet'), icon: 'i-lucide-trash-2', color: 'error', disabled: !props.canDelete, onSelect: () => emit('remove', index) }
  ]]
}
const contextMenu = computed(() => (props.editing ? menuOf(menuFor.value) : []))
</script>

<template>
  <UContextMenu :items="contextMenu" :disabled="!editing">
    <div class="flex h-8 shrink-0 items-stretch border-t border-default bg-elevated/60">
      <div class="flex min-w-0 flex-1 items-stretch overflow-x-auto overscroll-contain">
        <template v-for="s in sheets" :key="s.index">
          <input
            v-if="renaming === s.index"
            ref="input"
            v-model="draft"
            class="my-1 ms-1 w-32 shrink-0 rounded border border-primary bg-default px-1.5 text-xs text-default outline-none"
            maxlength="31"
            @keydown.enter.prevent="finishRename(true)"
            @keydown.escape.prevent.stop="finishRename(false)"
            @blur="finishRename(true)"
          >
          <div v-else class="flex shrink-0 items-stretch border-e border-default" :class="s.index === active ? 'bg-default shadow-[inset_0_2px_0_var(--ui-primary)]' : ''">
            <button
              type="button"
              class="max-w-48 truncate px-3 text-xs transition-colors"
              :class="s.index === active ? 'font-medium text-highlighted' : 'text-muted hover:bg-default/60 hover:text-default'"
              :title="s.name"
              @click="emit('select', s.index)"
              @dblclick="startRename(s.index)"
              @contextmenu="menuFor = s.index"
            >
              {{ s.name }}
            </button>
            <UDropdownMenu v-if="editing && s.index === active" :items="menuOf(s.index)" :content="{ align: 'start', side: 'top' }">
              <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-chevron-down" class="-ms-2 me-0.5 self-center" :aria-label="t('files.sheet.sheetMenu')" />
            </UDropdownMenu>
          </div>
        </template>
      </div>
      <UTooltip v-if="editing" :text="t('files.sheet.addSheet')">
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-plus"
          class="m-1 shrink-0"
          :aria-label="t('files.sheet.addSheet')"
          @click="emit('add')"
        />
      </UTooltip>
    </div>
  </UContextMenu>
</template>
