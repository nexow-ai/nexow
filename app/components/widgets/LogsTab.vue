<script setup lang="ts">
// The Terminal tab body: the interactive terminal (the default), or the plain
// log list.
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

// Defaults to the terminal: it is a superset of the list (it shows the same
// console stream) and the tab is named for it. The storage key keeps its
// original name — renaming it would silently reset everyone's choice.
const terminal = usePersistedBooleanState('nexow-widget-log-terminal', true)

// Only a switch CLICK focuses the composer. Mounting with the terminal already
// showing must not steal focus from the canvas every time the tab is opened.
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
    <!-- The button names the view it takes you TO, so it reads as "switch to
         logs" rather than a pressed state you have to decode. It stays accented
         and labelled — as a ghost icon among copy and clear it read as a minor
         utility and went unnoticed — with a separator keeping it out of that
         cluster. -->
    <template #toolbar>
      <UTooltip :text="t('widget.terminal.showLogs')">
        <span ref="toggleEl">
          <UButton
            size="xs"
            color="primary"
            variant="soft"
            icon="i-lucide-list"
            :aria-label="t('widget.terminal.showLogs')"
            @click="toggle()"
          >
            <span class="mode-label">{{ t('widget.terminal.logsLabel') }}</span>
          </UButton>
        </span>
      </UTooltip>
      <span class="mode-sep" aria-hidden="true" />
    </template>
  </WidgetsLogTerminal>

  <WidgetsLogPanel v-else :entries="entries" @clear="emit('clear')">
    <template #toolbar>
      <UTooltip :text="t('widget.terminal.showTerminal')">
        <span ref="toggleEl">
          <UButton
            size="xs"
            color="primary"
            variant="soft"
            icon="i-lucide-square-terminal"
            class="dm-glow"
            :aria-label="t('widget.terminal.showTerminal')"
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
