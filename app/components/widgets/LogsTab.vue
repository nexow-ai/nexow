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
          <!-- Active state is icon-only: you can see you are in a terminal, and
               the width is better spent on the transcript. Solid (not soft) so
               it still reads unmistakably pressed. -->
          <UButton
            size="xs"
            color="primary"
            variant="solid"
            square
            icon="i-lucide-square-terminal"
            class="dm-glow"
            :aria-label="t('widget.terminal.mode')"
            :aria-pressed="true"
            @click="toggle()"
          />
        </span>
      </UTooltip>
      <span class="mode-sep" aria-hidden="true" />
    </template>
  </WidgetsLogTerminal>

  <WidgetsLogPanel v-else :entries="entries" @clear="emit('clear')">
    <template #toolbar>
      <!-- This is a MODE switch, not a utility action, so it is deliberately
           accented and labelled rather than another ghost icon: sitting in the
           same cluster as copy and clear, it read as a minor action and nobody
           found the terminal. The separator keeps that distinction visible. -->
      <UTooltip :text="t('widget.terminal.modeOff')">
        <span ref="toggleEl">
          <UButton
            size="xs"
            color="primary"
            variant="soft"
            icon="i-lucide-square-terminal"
            :aria-label="t('widget.terminal.mode')"
            :aria-pressed="false"
            @click="toggle()"
          >
            <span class="mode-label">{{ t('widget.terminal.label') }}</span>
          </UButton>
        </span>
      </UTooltip>
      <span class="mode-sep" aria-hidden="true" />
    </template>
  </WidgetsLogPanel>
</template>

<style scoped>
/* Hairline between the mode switch and the copy/clear utilities. */
.mode-sep {
  align-self: stretch;
  width: 1px;
  margin: 2px 3px;
  background: var(--ui-border);
}

/* The panel gets narrow enough that the filter control already collapses to
   icons; drop the word before the button starts squeezing it. The icon and the
   accent still carry the affordance. */
@container widget-panel (max-width: 22rem) {
  .mode-label { display: none; }
}
</style>
