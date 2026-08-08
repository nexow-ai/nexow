<script setup lang="ts">
// The Logs tab body: the plain list, or Terminal mode.
//
// This sits between PromptPanel and the two bodies rather than living inside
// LogPanel, because LogPanel is also mounted by the Wires editor
// (LinksTabEditor) against ephemeral link logs — there is no widget, no version
// and no sandbox there, so a REPL is not merely unwanted, it is unconstructible.
// Keeping LogPanel a dumb list is what lets its tests, and the Wires ones, stay
// untouched.
import { nextTick, ref } from 'vue'
import type { WidgetLogEntry } from '~/widgets/db'
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'

defineProps<{
  entries: WidgetLogEntry[]
  widgetId: string
  widgetTitle?: string
  versionId?: string | null
}>()

const emit = defineEmits<{ clear: [] }>()

const { t } = useI18n()

const terminal = usePersistedBooleanState('nexow-widget-log-terminal', false)

// Only a toggle CLICK focuses the composer. Mounting with a persisted `true`
// must not steal focus from the canvas every time the Logs tab is opened.
const autoFocus = ref(false)
const toggleEl = ref<HTMLElement | null>(null)

function toggle(): void {
  terminal.value = !terminal.value
  autoFocus.value = terminal.value
  if (!terminal.value) nextTick(() => toggleEl.value?.querySelector('button')?.focus())
}
</script>

<template>
  <!-- v-if/v-else over auto-imported tags rather than <component :is>: a static
       import would bypass the WidgetsLogPanel stub the panel tests rely on. -->
  <WidgetsLogTerminal
    v-if="terminal"
    :entries="entries"
    :widget-id="widgetId"
    :widget-title="widgetTitle"
    :version-id="versionId"
    :auto-focus="autoFocus"
    @clear="emit('clear')"
  >
    <template #toolbar>
      <UTooltip :text="t('widget.terminal.modeOn')">
        <span ref="toggleEl">
          <UButton
            size="xs"
            color="primary"
            variant="soft"
            square
            icon="i-lucide-square-terminal"
            class="dm-glow"
            :aria-label="t('widget.terminal.mode')"
            :aria-pressed="true"
            @click="toggle()"
          />
        </span>
      </UTooltip>
    </template>
  </WidgetsLogTerminal>

  <WidgetsLogPanel v-else :entries="entries" @clear="emit('clear')">
    <template #toolbar>
      <UTooltip :text="t('widget.terminal.modeOff')">
        <span ref="toggleEl">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            square
            icon="i-lucide-square-terminal"
            :aria-label="t('widget.terminal.mode')"
            :aria-pressed="false"
            @click="toggle()"
          />
        </span>
      </UTooltip>
    </template>
  </WidgetsLogPanel>
</template>
