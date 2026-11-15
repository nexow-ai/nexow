<script setup lang="ts">
// The prompt box, CLI style: a "›" glyph, a plain auto-growing textarea, the "/" and
// "@" palettes, the toolbar underneath and a hint line. Enter sends (or queues while a
// turn runs), Shift+Enter breaks a line, Esc stops, ↑ recalls, Shift+Tab flips plan mode.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ChatMode } from '~/widgets/chatCommands'
import { CHAT_COMMANDS, filterCommands, parseSlash } from '~/widgets/chatCommands'
import { fileListOf, pastedImages } from '~/utils/community/pasteImages'
import { applyCompletion, extractTrigger, mentionedFilesIn, mentionedVenuesIn, rankMentions, type MentionCandidate } from '~/widgets/chatMentions'
import type { QueueHold, QueuedPrompt } from '~/composables/widgets/useWidgetChat'
import type { QueueMode } from '~/composables/widgets/useWidgetChatPrefs'
import type { StagedAttachment } from '~/composables/widgets/useWidgetChatAttachments'
import { useWidgetChatHistory } from '~/composables/widgets/useWidgetChatHistory'
import type { PaletteItem } from '~/components/widgets/chat/Palette.vue'

export interface ComposerSubmit {
  text: string
  plan: boolean
  mentionedFiles: string[]
  mentionedVenues: string[]
}

const props = defineProps<{
  busy?: boolean
  disabled?: boolean
  mode: ChatMode
  queue: QueuedPrompt[]
  /** The queued prompt open for editing, how the queue drains, and why it is paused. */
  queueEditingId?: string | null
  queueMode?: QueueMode
  queueHold?: QueueHold | null
  /** Paths of the widget's current tree, for "@file" completion. */
  filePaths: string[]
  /** Connections for "@venue" completion. */
  venues: { id: string; name: string }[]
  placeholders?: string[]
  // Toolbar + chips pass-through.
  webSearch: boolean
  reasoningOn: boolean
  turbo: boolean
  pinnedVenues: { id: string; name: string; logoUrl: string | null; logoFit: 'contain' | 'cover' }[]
  staged: StagedAttachment[]
  showContext?: boolean
  contextTokens: number
  contextLimit: number
  contextRatio: number
  showCompact?: boolean
  compacting?: boolean
}>()

const draft = defineModel<string>('draft', { default: '' })

const emit = defineEmits<{
  send: [payload: ComposerSubmit]
  enqueue: [payload: ComposerSubmit]
  stop: []
  'update:mode': [mode: ChatMode]
  command: [name: string, arg: string]
  toggle: [key: 'webSearch' | 'turbo']
  toggleReasoning: []
  compact: []
  files: [files: FileList]
  toggleVenue: [id: string]
  unpin: [id: string]
  removeAttachment: [id: string]
  dictate: [text: string]
  dequeue: [id: string]
  queueEdit: [id: string]
  queueSave: [id: string, text: string]
  queueCancel: [id: string]
  queueMode: [mode: QueueMode]
  queueResume: []
}>()

const { t } = useI18n({ useScope: 'global' })
const textarea = ref<HTMLTextAreaElement | null>(null)
const toolbar = ref<{ openAttach: () => void; openConnections: (q?: string) => void } | null>(null)
const history = useWidgetChatHistory()
const caret = ref(0)

// ── palette ──
const trigger = computed(() => extractTrigger(draft.value, caret.value))
const highlighted = ref(0)
const paletteClosedFor = ref<string | null>(null)
const paletteOpen = computed(() => !!trigger.value && paletteClosedFor.value !== `${trigger.value.kind}:${trigger.value.range[0]}`)

const items = computed<PaletteItem[]>(() => {
  const tr = trigger.value
  if (!tr) return []
  if (tr.kind === 'slash') {
    return filterCommands(tr.query).map((c) => ({
      id: `cmd:${c.name}`,
      kind: 'command' as const,
      label: `/${c.name}`,
      hint: c.args ? `<${c.args}>` : undefined,
      description: t(`widget.chat.cli.commands.${c.key}`)
    }))
  }
  const candidates: MentionCandidate[] = [
    ...props.filePaths.map((p) => ({ kind: 'file' as const, value: p, label: p })),
    ...props.venues.map((v) => ({ kind: 'venue' as const, value: `@${v.id}`, label: v.name, hint: v.id }))
  ]
  return rankMentions(tr.query, candidates).map((c) => ({
    id: `${c.kind}:${c.value}`,
    kind: c.kind,
    label: c.kind === 'file' ? `@${c.value}` : c.value,
    description: c.kind === 'venue' ? c.label : undefined
  }))
})
watch(items, () => { highlighted.value = 0 })

function pick(item: PaletteItem) {
  const tr = trigger.value
  if (!tr) return
  if (item.kind === 'command') {
    const name = item.label.slice(1)
    const cmd = CHAT_COMMANDS.find((c) => c.name === name)
    if (cmd?.args) {
      setDraft(applyCompletion(draft.value, tr.range, `/${name}`))
      return
    }
    draft.value = ''
    emit('command', name, '')
    return
  }
  setDraft(applyCompletion(draft.value, tr.range, item.label))
}

function setDraft(next: { text: string; caret: number }) {
  draft.value = next.text
  caret.value = next.caret
  void nextTick(() => {
    const ta = textarea.value
    if (!ta) return
    ta.focus()
    ta.setSelectionRange(next.caret, next.caret)
    autoGrow()
  })
}

// ── submit ──
function payload(text: string): ComposerSubmit {
  return {
    text,
    plan: props.mode === 'plan',
    mentionedFiles: mentionedFilesIn(text, props.filePaths),
    mentionedVenues: mentionedVenuesIn(text, props.venues.map((v) => v.id))
  }
}

function submit() {
  const text = draft.value.trim()
  if (!text || props.disabled) return
  const slash = parseSlash(text)
  if (slash) {
    draft.value = ''
    history.push(text)
    emit('command', slash.command.name, slash.arg)
    return
  }
  history.push(text)
  if (props.busy) {
    emit('enqueue', payload(text))
    draft.value = ''
    return
  }
  emit('send', payload(text))
}

// ── keys ──
function onKeydown(e: KeyboardEvent) {
  if (e.isComposing || (e as KeyboardEvent & { keyCode?: number }).keyCode === 229) return
  if (paletteOpen.value) {
    if (e.key === 'ArrowDown') { e.preventDefault(); highlighted.value = Math.min(items.value.length - 1, highlighted.value + 1); return }
    if (e.key === 'ArrowUp') { e.preventDefault(); highlighted.value = Math.max(0, highlighted.value - 1); return }
    if ((e.key === 'Enter' || e.key === 'Tab') && items.value.length) { e.preventDefault(); pick(items.value[highlighted.value]!); return }
    if (e.key === 'Escape') {
      e.preventDefault()
      const tr = trigger.value
      if (tr) paletteClosedFor.value = `${tr.kind}:${tr.range[0]}`
      return
    }
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
    e.preventDefault()
    submit()
    return
  }
  if (e.key === 'Escape') {
    if (props.busy) { e.preventDefault(); emit('stop') }
    return
  }
  if (e.key === 'Tab' && e.shiftKey) {
    e.preventDefault()
    emit('update:mode', props.mode === 'plan' ? 'build' : 'plan')
    return
  }
  if (e.key === 'Tab' && suggestion.value && !draft.value.trim()) {
    e.preventDefault()
    acceptSuggestion()
    return
  }
  if (e.key === '?' && !draft.value) {
    e.preventDefault()
    draft.value = '/'
    caret.value = 1
    return
  }
  const ta = textarea.value
  if (e.key === 'ArrowUp' && ta && (!draft.value || ta.selectionStart === 0 || !draft.value.slice(0, ta.selectionStart).includes('\n'))) {
    const prev = history.prev(draft.value)
    if (prev !== null) { e.preventDefault(); draft.value = prev; void nextTick(autoGrow) }
    return
  }
  if (e.key === 'ArrowDown' && ta && (!draft.value || ta.selectionEnd === draft.value.length)) {
    const next = history.next()
    if (next !== null) { e.preventDefault(); draft.value = next; void nextTick(autoGrow) }
  }
}

/** A pasted screenshot / copied image becomes an attachment, exactly as if it had been
 *  picked with the paperclip. A paste that carries text is left to the field. */
function onPaste(e: ClipboardEvent) {
  if (props.disabled) return
  const images = pastedImages(e)
  if (!images.length) return
  e.preventDefault()
  emit('files', fileListOf(images))
}

function onInput(e: Event) {
  const ta = e.target as HTMLTextAreaElement
  draft.value = ta.value
  caret.value = ta.selectionStart ?? ta.value.length
  paletteClosedFor.value = null
  history.reset()
  autoGrow()
}
function onSelect(e: Event) {
  const ta = e.target as HTMLTextAreaElement
  caret.value = ta.selectionStart ?? 0
}

const MAX_ROWS = 8
const LINE = 18
// Measure from a collapsed height. `height: auto` reports the stretched size when a
// short widget's column has already flexed the field open, and that reading then
// locks the empty box at its cap (a 10rem well in a tile that can barely hold it).
function autoGrow() {
  const ta = textarea.value
  if (!ta) return
  // Unhook while the field is collapsed: that intermediate box would resize the
  // column and the observer would call straight back in.
  growObserver?.disconnect()
  ta.style.height = '0px'
  const cap = Number.parseFloat(getComputedStyle(ta).maxHeight)
  const max = Number.isFinite(cap) && cap > 0 ? cap : LINE * MAX_ROWS + 12
  const next = Math.min(Math.max(ta.scrollHeight, LINE), max)
  ta.style.height = `${next}px`
  const col = ta.closest('.chat-col')
  if (col && growObserver) growObserver.observe(col)
}
watch(draft, () => { if (textarea.value && textarea.value.value !== draft.value) { textarea.value.value = draft.value; autoGrow() } })

let growObserver: ResizeObserver | null = null
onMounted(() => {
  autoGrow()
  const col = textarea.value?.closest('.chat-col')
  if (!col || typeof ResizeObserver === 'undefined') return
  // The cap is a fraction of the column (see widget-chat.css). Re-measure when the
  // tile is dragged so a long draft shrinks with the widget and grows back when
  // there is room again.
  growObserver = new ResizeObserver(() => autoGrow())
  growObserver.observe(col)
})
onBeforeUnmount(() => growObserver?.disconnect())

// Rotating suggestion while the draft is empty. It is painted as an overlay (not the
// native placeholder) so a Tab key chip can sit after the text; Tab copies it into the
// draft. The native placeholder only carries the gated / running / fallback copy.
const placeholderIndex = ref(0)
let placeholderTimer: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  placeholderTimer = setInterval(() => { placeholderIndex.value++ }, 6000)
})
onBeforeUnmount(() => { if (placeholderTimer) clearInterval(placeholderTimer) })
const suggestion = computed(() => {
  if (props.disabled || props.busy) return ''
  const list = props.placeholders ?? []
  return list.length ? list[placeholderIndex.value % list.length]! : ''
})
const placeholder = computed(() => {
  if (props.disabled) return t('widget.chat.cli.gated')
  if (props.busy) return t('widget.chat.cli.placeholderRunning')
  return suggestion.value ? '' : t('widget.chat.cli.placeholder')
})
function acceptSuggestion() {
  const text = suggestion.value
  if (!text) return
  draft.value = text
  caret.value = text.length
  history.reset()
  // The next empty draft shows a fresh idea rather than the one just taken.
  placeholderIndex.value++
  void nextTick(() => {
    const ta = textarea.value
    if (!ta) return
    ta.focus()
    ta.setSelectionRange(text.length, text.length)
    autoGrow()
  })
}

function focus() {
  textarea.value?.focus()
}
defineExpose({
  focus,
  openAttach: () => toolbar.value?.openAttach(),
  openConnections: (q?: string) => toolbar.value?.openConnections(q)
})
</script>

<template>
  <div class="wc-composer-wrap">
    <WidgetsChatQueue
      :items="queue"
      :editing-id="queueEditingId ?? null"
      :mode="queueMode ?? 'sequential'"
      :hold="queueHold ?? null"
      @remove="(id) => emit('dequeue', id)"
      @edit="(id) => emit('queueEdit', id)"
      @save="(id, text) => emit('queueSave', id, text)"
      @cancel="(id) => emit('queueCancel', id)"
      @update:mode="(m) => emit('queueMode', m)"
      @resume="emit('queueResume')"
    />
    <div class="wc-composer composer-box" :class="{ 'wc-composer--busy': busy, 'wc-composer--plan': mode === 'plan' }">
      <WidgetsChatPalette
        v-if="paletteOpen && trigger"
        :items="items"
        :highlighted="highlighted"
        :kind="trigger.kind"
        @pick="pick"
        @hover="(i) => (highlighted = i)"
      />
      <div class="wc-composer-row">
        <span class="wc-prompt" aria-hidden="true">›</span>
        <div class="wc-field">
          <textarea
            ref="textarea"
            class="wc-textarea composer-input"
            :value="draft"
            rows="1"
            :placeholder="placeholder"
            :aria-placeholder="suggestion || undefined"
            :disabled="disabled"
            spellcheck="false"
            @input="onInput"
            @paste="onPaste"
            @keydown="onKeydown"
            @select="onSelect"
            @click="onSelect"
            @keyup="onSelect"
          />
          <Transition name="wc-suggest" mode="out-in">
            <div v-if="suggestion && !draft" :key="suggestion" class="wc-suggest" aria-hidden="true">
              <span class="wc-suggest-text">{{ suggestion }}</span>
              <kbd class="wc-kbd">Tab</kbd>
            </div>
          </Transition>
        </div>
      </div>
      <WidgetsChatContextChips
        :venues="pinnedVenues"
        :staged="staged"
        :busy="busy"
        @unpin="(id) => emit('unpin', id)"
        @remove="(id) => emit('removeAttachment', id)"
      />
      <WidgetsChatToolbar
        ref="toolbar"
        :busy="busy"
        :disabled="disabled"
        :can-send="!!draft.trim()"
        :web-search="webSearch"
        :reasoning-on="reasoningOn"
        :turbo="turbo"
        :venue-ids="pinnedVenues.map((v) => v.id)"
        :show-context="showContext"
        :context-tokens="contextTokens"
        :context-limit="contextLimit"
        :context-ratio="contextRatio"
        :show-compact="showCompact"
        :compacting="compacting"
        @toggle="(k) => emit('toggle', k)"
        @toggle-reasoning="emit('toggleReasoning')"
        @compact="emit('compact')"
        @files="(f) => emit('files', f)"
        @toggle-venue="(id) => emit('toggleVenue', id)"
        @dictate="(v) => emit('dictate', v)"
        @send="submit"
        @stop="emit('stop')"
      />
    </div>
    <p class="wc-hint wc-dim">
      <span class="wc-hint-text">{{ t('widget.chat.cli.hint.shortcuts') }} · {{ t('widget.chat.cli.hint.plan') }} · {{ busy ? t('widget.chat.cli.hint.stop') : t('widget.chat.cli.hint.send') }}</span>
      <span class="wc-mode" :class="{ 'wc-mode--plan': mode === 'plan' }">{{ mode === 'plan' ? t('widget.chat.cli.mode.plan') : t('widget.chat.cli.mode.build') }}</span>
    </p>
  </div>
</template>
