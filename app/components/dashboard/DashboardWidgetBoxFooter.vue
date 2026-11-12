<script setup lang="ts">
// The widget's builder footer: the APP badge and the editor tabs (Chat / Wires / Docs /
// Code / … / Stats) that used to trail the header bar. Same height as the header.
//
// Two modes, one bar:
//  - RUNNING widget: an OVERLAY that slides up over the bottom of the body while the box
//    is hovered (focused, on touch). It never takes height from the body, so a widget's
//    content doesn't reflow every time the pointer crosses it.
//  - BUILDER open (prompt mode — chat, code, phone settings, embed editor): pinned and in
//    the flow, under the body. That view is driven from here, and its bottom edge is the
//    chat composer — an overlay there would sit on the send button for as long as the
//    pointer is on the widget. It carries "Show widget" (the way back) and marks the open
//    tab.
//
// WidgetBox owns the gating: unlocked, not tiled, and the `editorTabs` piece switched on
// in the header's chrome menu.
import { useShortcutConfig } from '~/composables/shortcuts/useShortcutConfig'
import {
  useWidgetEditorTab,
  WIDGET_EDITOR_TABS,
  WIDGET_EDITOR_TAB_META,
  type WidgetEditorTab
} from '~/composables/widgets/useWidgetEditorTab'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { usePhoneWidgets } from '~/composables/phones/usePhoneWidgets'
import { useWidgetAppState } from '~/composables/widgets/useWidgetAppState'

const props = defineProps<{
  widgetId: string
  /** The builder is open — pin the bar instead of overlaying the body. */
  isPrompt: boolean
  /** The box has been pointed at or focused — mount the buttons. Up to ~11 UButton +
   *  UTooltip per widget is real boot cost for a bar nobody can see yet (the same reason
   *  the header arms its hover cluster lazily). */
  armed: boolean
  /** Touch has no hover: on a coarse pointer the bar shows on the focused widget. */
  active?: boolean
}>()

const { kbdsFor } = useShortcutConfig()
const { t } = useI18n({ useScope: 'global' })
const view = useWidgetView()
const editorTabs = useWidgetEditorTab()
const activeTab = computed(() => editorTabs.get(props.widgetId))

// App-only tabs (Backend / Data) exist only when this widget's active tree is an app —
// the shared map is written wherever the active version is read. A phone widget has no
// chat, code, wires or stats to open — its one editor is the phone's settings.
const appState = useWidgetAppState()
const isApp = computed(() => !!appState.value[props.widgetId]?.isApp)
const phoneWidgets = usePhoneWidgets()
const tabButtons = computed(() => {
  if (phoneWidgets.isPhoneWidget(props.widgetId)) {
    return [{ id: 'prompt' as WidgetEditorTab, icon: 'i-lucide-smartphone', labelKey: 'phones.editor.open' }]
  }
  return WIDGET_EDITOR_TABS
    .filter(id => !WIDGET_EDITOR_TAB_META[id].appOnly || isApp.value)
    .map(id => ({
      id,
      icon: WIDGET_EDITOR_TAB_META[id].icon,
      labelKey: WIDGET_EDITOR_TAB_META[id].labelKey
    }))
})

function open(tab: WidgetEditorTab) {
  editorTabs.open(props.widgetId, tab)
}

function showWidget() {
  view.set(props.widgetId, 'ui')
}

function isActive(tab: WidgetEditorTab) {
  return props.isPrompt && activeTab.value === tab
}

// The APP popover is teleported to <body>: reaching into it takes the pointer off the
// box, and a hover-only bar would slide its own anchor away mid-read. Hold the bar up
// while it is open.
const appPopoverOpen = ref(false)

const revealClass = computed(() => {
  if (props.isPrompt) return 'relative shrink-0'
  const shown = 'pointer-events-auto translate-y-0 opacity-100'
  return [
    'absolute inset-x-0 bottom-0 z-20 transition-[translate,opacity] duration-200 ease-out',
    appPopoverOpen.value
      ? shown
      : [
          'pointer-events-none translate-y-full opacity-0',
          'group-hover:pointer-events-auto group-hover:translate-y-0 group-hover:opacity-100',
          'focus-within:pointer-events-auto focus-within:translate-y-0 focus-within:opacity-100',
          props.active ? 'pointer-coarse:pointer-events-auto pointer-coarse:translate-y-0 pointer-coarse:opacity-100' : ''
        ]
  ]
})
</script>

<template>
  <!-- Overlay mode at rest = slid one bar-height down, transparent and click-through,
       so the body underneath stays fully usable.

       Not a drag handle, so presses bubble to WidgetBox like the body's do (focus the
       widget, close an open menu), and so does the right-click: the widget menu opens
       from the bar exactly as it does from the body beneath it. -->
  <div
    class="widget-ftr no-callout flex h-7 select-none items-center justify-center-safe gap-1 overflow-x-auto border-t border-default/70 bg-default/80 px-2 backdrop-blur-md"
    :class="revealClass"
    role="toolbar"
    :aria-label="t('widget.footer.aria')"
  >
    <template v-if="armed || isPrompt">
      <!-- APP badge (moved here from the header): which backend this copy talks to,
           and a door to the Backend tab. Opens upward — there is no room below. -->
      <template v-if="isApp">
        <WidgetsAppBadge
          :widget-id="widgetId"
          side="top"
          @update:open="appPopoverOpen = $event"
        />
        <span class="mx-0.5 h-3.5 w-px shrink-0 bg-default" aria-hidden="true" />
      </template>

      <UTooltip
        v-if="isPrompt"
        :text="t('widget.showWidget')"
        :kbds="kbdsFor('toggle-edit')"
      >
        <UButton
          icon="i-lucide-layout-dashboard"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          class="shrink-0"
          :aria-label="t('widget.showWidget')"
          @click="showWidget"
        />
      </UTooltip>
      <UTooltip
        v-for="tabBtn in tabButtons"
        :key="tabBtn.id"
        :text="t(tabBtn.labelKey)"
        :kbds="tabBtn.id === 'prompt' && !isPrompt ? kbdsFor('toggle-edit') : undefined"
      >
        <UButton
          :icon="tabBtn.icon"
          :color="isActive(tabBtn.id) ? 'primary' : 'neutral'"
          :variant="isActive(tabBtn.id) ? 'soft' : 'ghost'"
          size="xs"
          square
          class="shrink-0"
          :aria-label="t(tabBtn.labelKey)"
          :aria-pressed="isActive(tabBtn.id)"
          @click="open(tabBtn.id)"
        />
      </UTooltip>
    </template>
  </div>
</template>

<style scoped>
/* A narrow box can't fit every tab: the row scrolls sideways (trackpad / touch) instead
   of wrapping into a second line the bar has no height for. `justify-center-safe`
   keeps the first item reachable once it overflows. No visible scrollbar in a 28px bar. */
.widget-ftr {
  scrollbar-width: none;
}

.widget-ftr::-webkit-scrollbar {
  display: none;
}

@media (prefers-reduced-motion: reduce) {
  .widget-ftr {
    transition-property: opacity;
  }
}
</style>
