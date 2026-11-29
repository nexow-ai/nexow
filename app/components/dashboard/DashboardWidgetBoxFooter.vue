<script setup lang="ts">
// The widget's builder footer: the APP badge and the editor tabs (Chat / Wires / Docs /
// Code / … / Stats) that used to trail the header bar.
//
// Shaped and handled like the app toolbar (HeaderToolbarDock): a header-height pill with
// a border, rounded to the app radius, flanked by grab grips, glowing on hover. It rides
// ONE edge — the widget's bottom — and slides along it: grab a grip (or any gap between
// buttons) and drag sideways. Where it was left is the widget's own `footerPos` (0..1
// along the bottom, default centred), so each widget keeps its bar off the part of its
// content that matters. Double-click a grip to centre it again.
//
// Two modes, one pill:
//  - RUNNING widget: an OVERLAY that slides up over the bottom of the body while the box
//    is hovered (focused, on touch). It never takes height from the body, so a widget's
//    content doesn't reflow every time the pointer crosses it.
//  - BUILDER open (prompt mode — chat, wires, code, …): pinned in a strip of its own under
//    the body. That view is driven from here, and its bottom edge is the chat composer —
//    an overlay there would sit on the send button for as long as the pointer is on the
//    widget. It carries "Show widget" (the way back) and marks the open tab; the builder
//    drops its own tab strip while this bar is up (PromptPanel `footerTabs`).
//
// WidgetBox owns the gating: code widgets only (see widgetContentKind), unlocked, not
// tiled, and the `editorTabs` piece switched on in the header's chrome menu.
import { useShortcutConfig } from '~/composables/shortcuts/useShortcutConfig'
import {
  useWidgetEditorTab,
  visibleEditorTabs,
  WIDGET_EDITOR_TAB_META,
  type WidgetEditorTab
} from '~/composables/widgets/useWidgetEditorTab'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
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
  /** Where the pill sits along the bottom edge, 0 (left) .. 1 (right). Default: centred. */
  pos?: number
  /** Errors the running version has logged — a dot on Terminal. This bar replaces the
   *  builder's own tab strip while it is showing, so it carries the strip's mark too. */
  logErrors?: number
}>()

const emit = defineEmits<{
  /** The pill was dropped somewhere new (or re-centred) — persist it on the widget. */
  'update:pos': [pos: number]
}>()

const { kbdsFor } = useShortcutConfig()
const { t } = useI18n({ useScope: 'global' })
const view = useWidgetView()
const editorTabs = useWidgetEditorTab()
const activeTab = computed(() => editorTabs.get(props.widgetId))

// App-only tabs (Data) exist when this widget's active tree is an app — the shared map is
// written wherever the active version is read — and Data also when a widget without a
// backend has a Public API that stores records. (Only code widgets get this bar at all,
// so every tab here is about a program; Backend is one of them for every widget — a
// browser-only one keeps its Public API there.)
const appState = useWidgetAppState()
const isApp = computed(() => !!appState.value[props.widgetId]?.isApp)
const storesRecords = computed(() => !!appState.value[props.widgetId]?.storesRecords)
// Same rule as the builder's own tab strip (visibleEditorTabs), so the two can't disagree.
// WidgetBox mounts this bar for code widgets only: there is always a build.
const tabButtons = computed(() =>
  visibleEditorTabs({
    firstBuild: false,
    hasCode: true,
    isApp: isApp.value,
    storesRecords: storesRecords.value,
    current: props.isPrompt ? activeTab.value : undefined
  })
    .map(id => ({
      id,
      icon: WIDGET_EDITOR_TAB_META[id].icon,
      labelKey: WIDGET_EDITOR_TAB_META[id].labelKey
    }))
)

function open(tab: WidgetEditorTab) {
  editorTabs.open(props.widgetId, tab)
}

function showWidget() {
  view.set(props.widgetId, 'ui')
}

function isActive(tab: WidgetEditorTab) {
  return props.isPrompt && activeTab.value === tab
}

// ---- Position along the bottom edge ------------------------------------------------
// Gap between the pill and the box's edges. 8px also clears the bottom resize grip's
// inner half and the link port's tip, which both straddle the bottom border.
const GAP = 8

function clamp01(n: number): number {
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.5
}

/** Live position while dragging; null at rest (the widget's stored value rules). */
const dragPos = ref<number | null>(null)
const pos = computed(() => clamp01(dragPos.value ?? props.pos ?? 0.5))
const dragging = computed(() => dragPos.value !== null)

// No measuring to place it: `left` walks the track and the pill's own width is taken back
// by the same fraction, so 0 puts its left edge at the gap and 1 its right edge at the
// far gap, whatever the pill's width (the APP badge and Backend/Data tabs come and go).
const pillStyle = computed(() => ({
  left: `calc(${GAP}px + (100% - ${GAP * 2}px) * ${pos.value})`,
  transform: `translateX(${-pos.value * 100}%)`,
  maxWidth: `calc(100% - ${GAP * 2}px)`
}))

const trackEl = ref<HTMLElement | null>(null)
const pillEl = ref<HTMLElement | null>(null)

/** Presses on these work as themselves; anywhere else on the pill grabs it. */
function isInteractive(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('button, a, [role="button"], input, textarea, select')
}

let drag: { id: number, startX: number, startLeft: number, moved: boolean, onGrip: boolean } | null = null

/** Two still presses on a grip this close together re-centre the pill. Counted here rather
 *  than left to `dblclick`: the press captures the pointer (so a fast first move cannot
 *  outrun the pill onto the widget's iframe), and a captured press's clicks are retargeted
 *  to the pill — the grip never sees its own double-click. */
const DOUBLE_TAP_MS = 400
let lastGripTap = 0

function onPointerDown(e: PointerEvent) {
  if (e.button !== 0 || isInteractive(e.target) || !pillEl.value) return
  const onGrip = e.target instanceof Element && !!e.target.closest('.widget-ftr-grip')
  drag = { id: e.pointerId, startX: e.clientX, startLeft: pillEl.value.getBoundingClientRect().left, moved: false, onGrip }
  try { pillEl.value.setPointerCapture(e.pointerId) }
  catch {}
  e.preventDefault()
}

function onPointerMove(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id || !trackEl.value || !pillEl.value) return
  // The button is already up (a release we never heard about): not a drag.
  if (!(e.buttons & 1)) {
    drag = null
    return
  }
  const dx = e.clientX - drag.startX
  // A few px of slop so a click on a grip is not a 0px move.
  if (!drag.moved && Math.abs(dx) < 3) return
  drag.moved = true
  // Screen-space math: the canvas may be zoomed, so rects (scaled) and offsetWidth
  // (layout) differ — the ratio converts the gap, the rest stays in screen px.
  const track = trackEl.value.getBoundingClientRect()
  const scale = trackEl.value.offsetWidth ? track.width / trackEl.value.offsetWidth : 1
  const travel = track.width - pillEl.value.getBoundingClientRect().width - GAP * 2 * scale
  if (travel <= 0) return
  dragPos.value = clamp01((drag.startLeft + dx - track.left - GAP * scale) / travel)
}

function onPointerUp(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id) return
  const { moved, onGrip } = drag
  drag = null
  if (!moved && onGrip && e.type === 'pointerup') {
    const now = Date.now()
    if (now - lastGripTap < DOUBLE_TAP_MS) {
      lastGripTap = 0
      recentre()
    }
    else {
      lastGripTap = now
    }
  }
  try { pillEl.value?.releasePointerCapture(e.pointerId) }
  catch {}
  // The parent writes the widget synchronously, so `props.pos` is already the new value
  // by the time the drag position is dropped — no snap-back frame.
  if (moved && dragPos.value !== null) emit('update:pos', Math.round(dragPos.value * 1000) / 1000)
  dragPos.value = null
}

function recentre() {
  emit('update:pos', 0.5)
}

// The APP popover is teleported to <body>: reaching into it takes the pointer off the
// box, and a hover-only bar would slide its own anchor away mid-read. Hold the bar up
// while it is open — and while it is being dragged.
const appPopoverOpen = ref(false)

const trackClass = computed(() =>
  props.isPrompt
    ? 'relative h-10 shrink-0'
    : 'pointer-events-none absolute inset-x-0 bottom-0 z-20 h-10'
)

const pillClass = computed(() => {
  const shown = 'pointer-events-auto translate-y-0 opacity-100'
  const reveal = props.isPrompt || appPopoverOpen.value || dragging.value
    ? shown
    : [
        // At rest: slid out under the bottom edge (the shell clips it), transparent and
        // click-through, so the body underneath stays fully usable.
        'pointer-events-none translate-y-[calc(100%+0.75rem)] opacity-0',
        'group-hover:pointer-events-auto group-hover:translate-y-0 group-hover:opacity-100',
        'focus-within:pointer-events-auto focus-within:translate-y-0 focus-within:opacity-100',
        props.active ? 'pointer-coarse:pointer-events-auto pointer-coarse:translate-y-0 pointer-coarse:opacity-100' : ''
      ]
  return [
    reveal,
    // Only the reveal animates while dragging — the pill tracks the pointer 1:1.
    dragging.value
      ? 'cursor-grabbing transition-[translate,opacity,box-shadow] duration-200 ease-out'
      : 'cursor-grab transition-[left,transform,translate,opacity,box-shadow] duration-200 ease-out'
  ]
})
</script>

<template>
  <div
    ref="trackEl"
    class="widget-ftr-track no-callout select-none"
    :class="trackClass"
    role="toolbar"
    :aria-label="t('widget.footer.aria')"
  >
    <!-- The pill. Not a drag handle for the WIDGET — presses still bubble to WidgetBox
         (focus the widget, close an open menu), and so does the right-click: the widget
         menu opens from the bar exactly as it does from the body beneath it. -->
    <div
      ref="pillEl"
      class="widget-ftr absolute bottom-2 flex h-7 items-center rounded-[var(--ui-radius)] border border-default bg-default/85 shadow-sm backdrop-blur-md hover:shadow-[0_0_28px_-2px_color-mix(in_oklch,var(--ui-primary)_55%,transparent),0_0_48px_-8px_color-mix(in_oklch,var(--ui-primary)_35%,transparent)]"
      :class="pillClass"
      :style="pillStyle"
      :data-dragging="dragging || undefined"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @lostpointercapture="onPointerUp"
    >
      <!-- Grab grip, as on the toolbar. touch-none here only, so a finger can still
           scroll the row of tabs sideways on a narrow widget. -->
      <span
        class="widget-ftr-grip group/grip flex h-full w-4 shrink-0 touch-none items-center justify-center"
        :title="t('widget.footer.grip')"
      >
        <UIcon
          name="i-lucide-grip-vertical"
          class="size-3.5 transition-colors"
          :class="dragging ? 'text-default' : 'text-dimmed group-hover/grip:text-muted'"
        />
      </span>

      <div v-if="armed || isPrompt" class="widget-ftr-items flex min-w-0 items-center gap-1 overflow-x-auto">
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
          <UChip
            :show="tabBtn.id === 'logs' && !!logErrors"
            color="error"
            size="sm"
            inset
            class="shrink-0"
          >
            <UButton
              :icon="tabBtn.icon"
              :color="isActive(tabBtn.id) ? 'primary' : 'neutral'"
              :variant="isActive(tabBtn.id) ? 'soft' : 'ghost'"
              size="xs"
              square
              :aria-label="t(tabBtn.labelKey)"
              :aria-pressed="isActive(tabBtn.id)"
              @click="open(tabBtn.id)"
            />
          </UChip>
        </UTooltip>
      </div>

      <!-- Trailing grip. -->
      <span
        class="widget-ftr-grip group/grip flex h-full w-4 shrink-0 touch-none items-center justify-center"
        :title="t('widget.footer.grip')"
      >
        <UIcon
          name="i-lucide-grip-vertical"
          class="size-3.5 transition-colors"
          :class="dragging ? 'text-default' : 'text-dimmed group-hover/grip:text-muted'"
        />
      </span>
    </div>
  </div>
</template>

<style scoped>
/* A narrow box can't fit every tab: the row scrolls sideways (trackpad / touch) instead
   of wrapping into a second line the pill has no height for. No visible scrollbar in a
   28px bar. */
.widget-ftr-items {
  scrollbar-width: none;
}

.widget-ftr-items::-webkit-scrollbar {
  display: none;
}

@media (prefers-reduced-motion: reduce) {
  .widget-ftr {
    transition-property: opacity, box-shadow;
  }
}
</style>
