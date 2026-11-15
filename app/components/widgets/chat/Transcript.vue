<script setup lang="ts">
// The conversation as one monospace stream — every turn's rows in order, the live
// turn painting from the generation store, a jump pill when the reader scrolled up.
// Owns the scroller (stick-to-bottom), the rows' expansion state and the ctrl/cmd+o
// shortcut that expands the row in focus (or the last one of the last turn).
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { WidgetChatMessage, WidgetVersion } from '~/widgets/db'
import type { ChatNote } from '~/composables/widgets/useWidgetChat'
import { useChatScroll } from '~/composables/community/useChatScroll'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { useWidgetBuildLive, useWidgetBuildState } from '~/composables/widgets/useWidgetBuildJobs'
import { provideChatExpansion } from '~/composables/widgets/useWidgetChatExpansion'
import { useWidgetChatBackground } from '~/composables/widgets/useWidgetChatBackground'

const props = defineProps<{
  widgetId: string
  messages: WidgetChatMessage[]
  history: WidgetVersion[]
  notes?: ChatNote[]
  flashId?: string | null
  busy?: boolean
  disabled?: boolean
  naming?: boolean
  multiAuthor?: boolean
  lastUserMessageId?: string | null
  likedIds?: Set<string>
  likingIds?: Set<string>
  /** Prompts waiting behind the live turn; shown on the status line it hosts. */
  queued?: number
}>()

const emit = defineEmits<{
  send: [text: string]
  retry: []
  showVersion: [versionId: string | undefined]
  like: [message: WidgetChatMessage]
  report: [message: WidgetChatMessage]
  copy: [text: string]
  editLast: []
  rewind: [messageId: string]
  contextmenu: [e: MouseEvent, messageId: string]
  stop: []
}>()

const { t } = useI18n({ useScope: 'global' })
const expansion = provideChatExpansion()
// The wallpaper, as CSS variables on the scroller (see widget-chat.css .wc--bg).
const background = useWidgetChatBackground()
const bgStyle = computed(() => {
  const c = background.choice.value
  if (c.mode !== 'image' || !c.image) return undefined
  return { '--wc-bg-image': `url("${c.image.url.replace(/"/g, '%22')}")`, '--wc-bg-dim': `${Math.round((c.dim ?? 0.72) * 100)}%` }
})
const generation = useWidgetGeneration(props.widgetId)
const builds = useWidgetBuildState()
const buildLive = useWidgetBuildLive()
/** The rows of the pending turn: this tab's live timeline while it owns the turn; then the
 *  continued slice this tab is streaming (a long build, record by record); otherwise the
 *  job's checkpointed progress (a build running after the tab closed, or on another
 *  device). Event ids are the row keys throughout, so the hand-overs re-use the same rows
 *  instead of flashing. */
const liveEvents = computed(() => {
  if (generation.generating.value) return generation.events.value
  return buildLive.value[props.widgetId] ?? builds.value[props.widgetId]?.events ?? generation.events.value
})
const { profile: authProfile } = useAuth()
/** The newest turn that built something: what the widget has online is said once, there. */
const lastBuiltMessageId = computed(() => {
  for (let i = props.messages.length - 1; i >= 0; i--) {
    const m = props.messages[i]!
    if (m.role === 'assistant' && m.builtVersion) return m.id
  }
  return null
})
const { el: threadEl, atBottom, onScroll, scrollToBottom, follow } = useChatScroll()
const threadInner = ref<HTMLElement | null>(null)

// Follow only while the reader is already at the bottom (useChatScroll); the live
// turn's growth is what moves the tail, so the watch key reads the timeline, not
// the message's (unchanged until settle) content.
const liveKey = computed(() => {
  const ev = liveEvents.value
  const last = ev[ev.length - 1]
  const tail = last ? (last.type === 'text' || last.type === 'thinking' ? last.text.length : 0) : 0
  return `${ev.length}:${tail}`
})
watch(
  () => `${props.messages.map((m) => `${m.id}:${m.pending ? 1 : 0}:${m.content.length}`).join('|')}#${liveKey.value}`,
  () => follow()
)
watch(() => props.busy, (on) => { if (on) scrollToBottom() })

let observer: ResizeObserver | null = null
onMounted(() => {
  if (props.messages.length) scrollToBottom()
  if (typeof ResizeObserver !== 'undefined' && threadInner.value) {
    observer = new ResizeObserver(() => follow())
    observer.observe(threadInner.value)
  }
  document.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  document.removeEventListener('keydown', onKeydown)
})

/** ctrl/cmd+o: toggle the row in focus, else the last expandable row of the last turn. */
function onKeydown(e: KeyboardEvent) {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'o' || e.altKey || e.shiftKey) return
  const thread = threadEl.value
  if (!thread) return
  const focused = (document.activeElement as HTMLElement | null)?.closest?.('[data-event-id]') as HTMLElement | null
  const target = focused && thread.contains(focused) ? focused : lastExpandable()
  if (!target) return
  e.preventDefault()
  const id = target.getAttribute('data-event-id')
  if (id) expansion.toggle(id, false)
}

function lastExpandable(): HTMLElement | null {
  const thread = threadEl.value
  if (!thread) return null
  const rows = Array.from(thread.querySelectorAll('[data-event-id]')) as HTMLElement[]
  for (let i = rows.length - 1; i >= 0; i--) {
    const head = rows[i]!.querySelector('.wc-row-head') as HTMLButtonElement | null
    if (head && !head.disabled) return rows[i]!
  }
  return null
}

/** Scroll the THREAD (not the page) to the turn that produced a version. */
async function scrollToMessage(messageId: string): Promise<boolean> {
  const thread = threadEl.value
  if (!thread) return false
  await nextTick()
  const el = Array.from(thread.querySelectorAll('[data-message-id]')).find((n) => n.getAttribute('data-message-id') === messageId) as HTMLElement | undefined
  if (!el) return false
  if (typeof el.getBoundingClientRect === 'function' && typeof thread.scrollTo === 'function') {
    const offset = el.getBoundingClientRect().top - thread.getBoundingClientRect().top
    thread.scrollTo({ top: thread.scrollTop + offset - thread.clientHeight / 3, behavior: 'smooth' })
  }
  return true
}

defineExpose({ scrollToBottom, scrollToMessage, follow })
</script>

<template>
  <div class="relative min-h-0 flex-1">
    <div ref="threadEl" class="wc chat-thread absolute inset-0 overflow-y-auto pr-1" :class="{ 'wc--bg': !!bgStyle }" :style="bgStyle" @scroll.passive="onScroll">
      <div ref="threadInner" class="wc-inner chat-thread-inner min-h-full">
        <div v-if="!messages.length && !notes?.length" class="chat-empty wc-empty">
          <p class="wc-empty-title">{{ t('widget.chat.emptyTitle') }}</p>
          <p class="chat-empty-body wc-empty-body wc-dim">{{ t('widget.chat.emptyBody') }}</p>
        </div>

        <WidgetsChatTurn
          v-for="m in messages"
          :key="m.id"
          :message="m"
          :live="m.pending ? liveEvents : null"
          :streamed-code="m.pending ? generation.streamedCode.value : ''"
          :stream-path="m.pending ? generation.streamPath.value : ''"
          :started-at="m.pending ? generation.startedAt.value : null"
          :history="history"
          :multi-author="multiAuthor"
          :flash="flashId === m.id"
          :busy="busy"
          :disabled="disabled"
          :naming="naming"
          :editable="m.role === 'user' && !m.auto && m.id === lastUserMessageId"
          :liked="likedIds?.has(m.id)"
          :liking="likingIds?.has(m.id)"
          :widget-id="m.pending ? widgetId : undefined"
          :outcome-widget-id="m.id === lastBuiltMessageId ? widgetId : undefined"
          :username="authProfile?.username"
          :queued="m.pending ? queued : 0"
          @stop="emit('stop')"
          @send="(v) => emit('send', v)"
          @retry="emit('retry')"
          @show-version="(id) => emit('showVersion', id)"
          @like="emit('like', m)"
          @report="emit('report', m)"
          @copy="(v) => emit('copy', v)"
          @edit-last="emit('editLast')"
          @rewind="(id) => emit('rewind', id)"
          @contextmenu="(e, id) => emit('contextmenu', e, id)"
        />

        <WidgetsChatNoteRow v-for="n in notes ?? []" :key="n.id" :kind="n.kind" :text="n.text" />
      </div>
    </div>
    <UTooltip v-if="!atBottom && messages.length" :text="t('widget.chat.jumpToLatest')">
      <UButton
        icon="i-lucide-arrow-down"
        color="neutral"
        variant="solid"
        size="xs"
        square
        class="absolute bottom-2 left-1/2 z-10 -translate-x-1/2 rounded-full shadow-md"
        :aria-label="t('widget.chat.jumpToLatest')"
        @click="scrollToBottom('smooth')"
      />
    </UTooltip>
  </div>
</template>
