<script setup lang="ts">
// Prompts typed while a turn was running, waiting their turn under the status line.
//
// Each row: the prompt, ✕ (remove) and ✎ (edit in place — Enter saves, Esc cancels; the
// queue never sends a prompt while it is open). With two or more waiting, the head picks
// how they go out: IN ORDER (one turn each) or IN PARALLEL (the whole queue as one turn
// that a team of agents works at the same time). A paused queue says why and offers Resume.
import { nextTick, ref, watch } from 'vue'
import type { QueueHold, QueuedPrompt } from '~/composables/widgets/useWidgetChat'
import type { QueueMode } from '~/composables/widgets/useWidgetChatPrefs'

const props = withDefaults(defineProps<{
  items: QueuedPrompt[]
  editingId?: string | null
  mode?: QueueMode
  hold?: QueueHold | null
}>(), { editingId: null, mode: 'sequential', hold: null })

const emit = defineEmits<{
  remove: [id: string]
  edit: [id: string]
  save: [id: string, text: string]
  cancel: [id: string]
  'update:mode': [mode: QueueMode]
  resume: []
}>()

const { t } = useI18n({ useScope: 'global' })

const draft = ref('')
// A function ref: a plain ref inside v-for collects an array.
const editor = ref<HTMLTextAreaElement | null>(null)
function setEditor(el: unknown) {
  editor.value = (el as HTMLTextAreaElement | null) ?? null
}

function fit() {
  const el = editor.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 160)}px`
}

watch(() => props.editingId, async (id) => {
  const item = id ? props.items.find((q) => q.id === id) : null
  if (!item) return
  draft.value = item.text
  await nextTick()
  const el = editor.value
  if (!el) return
  el.focus()
  el.setSelectionRange(el.value.length, el.value.length)
  fit()
}, { immediate: true })

function save(id: string) {
  emit('save', id, draft.value)
}

function onKeydown(e: KeyboardEvent, id: string) {
  if (e.isComposing || (e as KeyboardEvent & { keyCode?: number }).keyCode === 229) return
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    save(id)
  } else if (e.key === 'Escape') {
    // Esc in the composer stops the build: here it only closes the edit.
    e.preventDefault()
    e.stopPropagation()
    emit('cancel', id)
  }
}
</script>

<template>
  <div v-if="items.length" class="wc-queue" :class="{ 'wc-queue--parallel': mode === 'parallel' && items.length > 1 }">
    <div v-if="items.length > 1 || hold" class="wc-queue-head">
      <span class="wc-queue-title">{{ t('widget.chat.cli.queueCount', { count: items.length }) }}</span>
      <div v-if="items.length > 1" class="wc-queue-modes" role="radiogroup" :aria-label="t('widget.chat.cli.queueMode')">
        <UTooltip :text="t('widget.chat.cli.queueSequentialHint')">
          <button
            type="button"
            role="radio"
            class="wc-queue-mode"
            :class="{ 'wc-queue-mode--on': mode !== 'parallel' }"
            :aria-checked="mode !== 'parallel'"
            @click="emit('update:mode', 'sequential')"
          >
            <UIcon name="i-lucide-list-ordered" class="size-3" />
            {{ t('widget.chat.cli.queueSequential') }}
          </button>
        </UTooltip>
        <UTooltip :text="t('widget.chat.cli.queueParallelHint')">
          <button
            type="button"
            role="radio"
            class="wc-queue-mode"
            :class="{ 'wc-queue-mode--on': mode === 'parallel' }"
            :aria-checked="mode === 'parallel'"
            @click="emit('update:mode', 'parallel')"
          >
            <UIcon name="i-lucide-git-fork" class="size-3" />
            {{ t('widget.chat.cli.queueParallel') }}
          </button>
        </UTooltip>
      </div>
      <span v-if="hold" class="wc-queue-paused" role="status">
        <UIcon name="i-lucide-pause" class="size-3" />
        {{ hold.reason === 'failed' ? t('widget.chat.cli.queuePausedFailed') : t('widget.chat.cli.queuePausedRefused') }}
        <button type="button" class="wc-queue-resume" @click="emit('resume')">{{ t('widget.chat.cli.queueResume') }}</button>
      </span>
    </div>

    <div
      v-for="(q, i) in items"
      :key="q.id"
      class="wc-queue-item"
      :class="{ 'wc-queue-item--editing': q.id === editingId }"
    >
      <span v-if="items.length > 1" class="wc-queue-n" aria-hidden="true">{{ mode === 'parallel' ? '∥' : i + 1 }}</span>
      <template v-if="q.id === editingId">
        <textarea
          :ref="setEditor"
          v-model="draft"
          class="wc-queue-editor"
          rows="1"
          :aria-label="t('widget.chat.cli.queueEditLabel')"
          @input="fit"
          @keydown="onKeydown($event, q.id)"
        />
        <button type="button" class="wc-queue-remove" :aria-label="t('widget.chat.cli.queueEditCancel')" @click="emit('cancel', q.id)">
          <UIcon name="i-lucide-x" class="size-3" />
        </button>
        <button type="button" class="wc-queue-remove wc-queue-save" :aria-label="t('widget.chat.cli.queueEditSave')" @click="save(q.id)">
          <UIcon name="i-lucide-check" class="size-3" />
        </button>
      </template>
      <template v-else>
        <span class="wc-result wc-result--muted wc-queue-text">{{ t('widget.chat.cli.queued') }}: "{{ q.text }}"</span>
        <button type="button" class="wc-queue-remove" :aria-label="t('widget.chat.cli.queueRemove')" @click="emit('remove', q.id)">
          <UIcon name="i-lucide-x" class="size-3" />
        </button>
        <button type="button" class="wc-queue-remove wc-queue-edit" :aria-label="t('widget.chat.cli.queueEdit')" @click="emit('edit', q.id)">
          <UIcon name="i-lucide-pencil" class="size-3" />
        </button>
      </template>
    </div>
  </div>
</template>
