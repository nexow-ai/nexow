<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { isDefaultWidgetTitle } from '~/composables/widgets/useDashboards'
import { useWidgetChat } from '~/composables/widgets/useWidgetChat'

// The conversational widget creator: a turn-based, connection-aware chat scoped to
// ONE widget. The agent asks a short clarifying question when genuinely ambiguous
// (rendered as quick-reply buttons) or builds the widget via its write_widget tool
// (saved as a new git-style version, which flips the box to the running widget). The
// live "what it's doing" feed (thinking / reading docs) shows inside the pending
// reply bubble, so a build never looks frozen. Thread state is shared per widget id,
// so it survives this panel unmounting when a build shows the running widget.
const props = withDefaults(
  defineProps<{
    widgetId: string
    widgetTitle: string
    /** No AI key/credits yet — keep the thread visible but disable the composer. */
    disabled?: boolean
  }>(),
  { disabled: false }
)

const emit = defineEmits<{ rename: [title: string] }>()

const chat = useWidgetChat(() => props.widgetId)
const { messages, sending, error, history } = chat

const draft = ref('')
const naming = ref(false)
const busy = computed(() => sending.value || naming.value)
const activeVersionId = computed(() => chat.record.value?.activeVersionId ?? null)
const showVersions = ref(false)

// Auto-scroll the thread as messages arrive / stream.
const threadEl = ref<HTMLElement | null>(null)
async function scrollToEnd() {
  await nextTick()
  const el = threadEl.value
  if (el) el.scrollTop = el.scrollHeight
}
watch(
  () => messages.value.map((m) => `${m.id}:${m.content.length}:${m.pending ? 1 : 0}`).join('|'),
  scrollToEnd
)

async function onSend(text?: string) {
  const t = (text ?? draft.value).trim()
  if (!t || busy.value || props.disabled) return
  draft.value = ''

  // Auto-title on the widget's very first message, mirroring one-shot generation:
  // only when it has no versions yet AND still carries its default "Widget N" name.
  const firstMessage = messages.value.length === 0
  if (firstMessage) {
    await chat.refresh()
    if (chat.isFirstPrompt.value && isDefaultWidgetTitle(props.widgetTitle)) {
      naming.value = true
      try {
        const title = await chat.generateTitle(t)
        if (title) emit('rename', title)
      } finally {
        naming.value = false
      }
    }
  }

  await chat.send(t)
  await scrollToEnd()
}

async function onRestore(versionId: string) {
  await chat.restore(versionId)
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-2">
    <!-- Thread -->
    <div ref="threadEl" class="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
      <!-- Empty state -->
      <div
        v-if="!messages.length"
        class="flex h-full min-h-32 flex-col items-center justify-center gap-1.5 px-4 text-center"
      >
        <UIcon name="i-lucide-sparkles" class="size-6 text-primary/70" />
        <p class="text-[13px] font-medium text-highlighted">{{ $t('widget.chat.emptyTitle') }}</p>
        <p class="max-w-[16rem] text-[11px] leading-relaxed text-muted">{{ $t('widget.chat.emptyBody') }}</p>
      </div>

      <template v-for="m in messages" :key="m.id">
        <!-- User bubble -->
        <div v-if="m.role === 'user'" class="flex justify-end">
          <div class="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-primary/15 px-3 py-1.5 text-[12.5px] leading-relaxed text-highlighted ring-1 ring-primary/20">
            {{ m.content }}
          </div>
        </div>

        <!-- Assistant bubble -->
        <div v-else class="flex flex-col items-start gap-1.5">
          <!-- Auth gate: platform mode without a session -->
          <WidgetsAiGateBanner v-if="m.authRequired" class="w-full" />

          <!-- Live activity while this reply is still streaming with no text yet -->
          <div
            v-else-if="m.pending && !m.content"
            class="w-full rounded-2xl rounded-bl-sm border border-default bg-default/40 p-2.5"
          >
            <WidgetsGenerationActivity :widget-id="widgetId" hide-code />
          </div>

          <!-- The reply text (streams in) -->
          <div
            v-else
            class="max-w-[92%] rounded-2xl rounded-bl-sm border px-3 py-1.5 text-[12.5px] leading-relaxed"
            :class="m.error
              ? 'border-error/40 bg-error/10 text-error'
              : 'border-default bg-default/50 text-highlighted'"
          >
            <p class="whitespace-pre-wrap break-words">{{ m.content }}<span v-if="m.pending" class="chat-caret">▍</span></p>

            <!-- Built-a-version chip -->
            <p
              v-if="m.builtVersion"
              class="mt-1.5 inline-flex items-center gap-1 rounded-md bg-primary/12 px-1.5 py-0.5 text-[10px] font-medium text-primary"
            >
              <UIcon name="i-lucide-check-circle" class="size-3" />
              {{ $t('widget.chat.built') }}
            </p>
          </div>

          <!-- Quick-reply options -->
          <div v-if="m.options?.length && !m.pending" class="flex flex-wrap gap-1.5">
            <button
              v-for="(opt, i) in m.options"
              :key="i"
              type="button"
              :disabled="busy || disabled"
              class="chat-option"
              @click="onSend(opt)"
            >
              {{ opt }}
            </button>
          </div>
        </div>
      </template>
    </div>

    <p v-if="error && !messages.some((m) => m.error)" class="shrink-0 text-xs text-error">{{ error }}</p>

    <!-- Compact version history (git-style) -->
    <div v-if="history.length" class="shrink-0">
      <button
        type="button"
        class="flex items-center gap-1 text-[11px] font-medium text-muted transition-colors hover:text-highlighted"
        @click="showVersions = !showVersions"
      >
        <UIcon :name="showVersions ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3.5" />
        {{ $t('widget.chat.versions', { count: history.length }) }}
      </button>
      <WidgetsVersionHistory
        v-if="showVersions"
        class="mt-1.5"
        :history="history"
        :active-version-id="activeVersionId"
        @restore="onRestore"
      />
    </div>

    <!-- Composer -->
    <div class="shrink-0">
      <div class="flex items-end gap-2 rounded-xl border border-default bg-default/40 p-1.5 focus-within:border-primary/60">
        <textarea
          v-model="draft"
          :disabled="disabled || busy"
          rows="1"
          :placeholder="messages.length ? $t('widget.chat.followUpPlaceholder') : $t('widget.chat.placeholder')"
          class="max-h-28 min-h-[2rem] flex-1 resize-none bg-transparent px-1.5 py-1 text-sm outline-none placeholder:text-dimmed disabled:opacity-50"
          @keydown.enter.meta.prevent="onSend()"
          @keydown.enter.ctrl.prevent="onSend()"
        />
        <UButton
          v-if="!sending"
          size="xs"
          color="primary"
          class="shrink-0 gap-1"
          :loading="naming"
          :disabled="!draft.trim() || disabled"
          :aria-label="$t('widget.chat.send')"
          @click="onSend()"
        >
          <UIcon name="i-lucide-arrow-up" class="size-3.5" />
          <span class="flex items-center gap-0.5">
            <UKbd value="meta" size="sm" />
            <UKbd value="enter" size="sm" />
          </span>
        </UButton>
        <UButton
          v-else
          size="xs"
          color="neutral"
          variant="subtle"
          icon="i-lucide-square"
          :aria-label="$t('widget.stop')"
          @click="chat.stop()"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.chat-caret {
  margin-left: 1px;
  animation: chat-caret-blink 1s steps(2, start) infinite;
  color: var(--ui-primary);
}

@keyframes chat-caret-blink {
  to {
    opacity: 0;
  }
}

.chat-option {
  border-radius: 9999px;
  border: 1px solid color-mix(in oklch, var(--ui-primary) 40%, transparent);
  background: color-mix(in oklch, var(--ui-primary) 10%, transparent);
  padding: 0.2rem 0.7rem;
  font-size: 11px;
  font-weight: 550;
  color: var(--ui-text-highlighted);
  cursor: pointer;
  transition: background 0.15s, transform 0.15s;
}

.chat-option:hover:not(:disabled) {
  background: color-mix(in oklch, var(--ui-primary) 20%, transparent);
  transform: translateY(-1px);
}

.chat-option:disabled {
  opacity: 0.5;
  cursor: default;
}

@media (prefers-reduced-motion: reduce) {
  .chat-caret {
    animation: none;
  }
  .chat-option:hover:not(:disabled) {
    transform: none;
  }
}
</style>
