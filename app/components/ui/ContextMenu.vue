<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'
import {
  CONTEXT_MENU_FLYOUT_MIN,
  CONTEXT_MENU_MARGIN,
  CONTEXT_MENU_SHEET_BELOW,
  menuFrame,
  placeMenuPanel,
  placeSubmenu,
  type MenuFrame,
  type SubmenuPlace
} from '~/utils/ui/contextMenuPlace'

const props = withDefaults(
  defineProps<{
    open: MaybeRefOrGetter<boolean>
    x: MaybeRefOrGetter<number>
    y: MaybeRefOrGetter<number>
    items: ContextMenuItem[][]
    // Optional non-interactive info block rendered above the items (icon + title +
    // description), used by the panel "what is this?" right-click card. Omitted for
    // plain action menus (canvas, tabs, …).
    header?: { icon?: string, title: string, description?: string }
    // Set false to hide the shared "Report a bug" footer (rare — most menus show it).
    showReportBug?: boolean
  }>(),
  { showReportBug: true }
)

const emit = defineEmits<{
  close: []
}>()

const { t } = useI18n({ useScope: 'global' })
const { show: showReportBugModal } = useReportBugModal()

// Unwrap in case a parent passes refs nested inside a plain object (Vue only
// auto-unwraps refs at the template root, not e.g. menu.open on a composable).
const isOpen = computed(() => !!toValue(props.open))
const menuX = computed(() => toValue(props.x))
const menuY = computed(() => toValue(props.y))

const groups = computed(() => props.items.filter((group) => group.length))

// This is a hand-rolled overlay (not Nuxt UI's UContextMenu), so it doesn't get
// Floating UI's collision handling for free — we position it ourselves. Anchor the
// menu at the cursor, then SHIFT it the minimum amount needed to stay on-screen
// (rather than flipping it fully above/left, which reads as detached near an edge)
// so it keeps hugging the cursor. Re-runs whenever it opens or the anchor coords
// change (a member can forward a fresh right-click without closing first).
const panel = ref<HTMLElement | null>(null)
const pos = ref({ x: 0, y: 0 })
// x/y come in as CURSOR coords (client px). The panel is teleported to <body>,
// which is inside the zoomed root: offsetWidth and the left/top we write are
// layout px, while client coords and getBoundingClientRect are visual px.
// Convert once, here (see useUiZoomFactor).
const uiZoom = useUiZoomFactor()
const frame = ref<MenuFrame>(menuFrame(1024, 768))

function readFrame(): MenuFrame & { z: number } {
  const z = uiZoom.value || 1
  return { z, ...menuFrame(window.innerWidth / z, window.innerHeight / z) }
}

function place() {
  const el = panel.value
  if (!el) return
  const next = readFrame()
  frame.value = next
  pos.value = placeMenuPanel(
    menuX.value / next.z,
    menuY.value / next.z,
    { width: el.offsetWidth, height: el.offsetHeight },
    next
  )
}

const panelStyle = computed(() => {
  // 14rem on a finger, 11rem on a mouse — but never wider than the viewport.
  // The coarse class alone (min-w-56) outranks max-width and spills off a phone.
  const floor = isCoarsePointer() ? 224 : CONTEXT_MENU_FLYOUT_MIN
  return {
    left: `${pos.value.x}px`,
    top: `${pos.value.y}px`,
    maxWidth: `${frame.value.maxWidth}px`,
    maxHeight: `${frame.value.maxHeight}px`,
    minWidth: `${Math.min(floor, frame.value.maxWidth)}px`
  }
})

watch(
  () => [isOpen.value, menuX.value, menuY.value] as const,
  async ([open]) => {
    closeSub()
    if (!open) return
    // Constrain the first paint, then correct once the panel can be measured.
    const next = readFrame()
    frame.value = next
    pos.value = { x: menuX.value / next.z, y: menuY.value / next.z }
    await nextTick()
    place()
  }
)

// One nesting level, following Nuxt UI ContextMenu's `children` contract (a
// flat item list or item groups). Rows with children open a submenu instead of
// running onSelect.
//
// On a wide screen the submenu is a flyout beside the row. On a phone (and
// whenever neither side of the row has a full column) that flyout leaves the
// viewport, so the same list opens as a sheet covering the parent panel — the
// rows stay on screen and can be tapped. The sheet is a SIBLING of the panel
// (the panel is overflow-hidden, so a flyout can't escape from inside it).
function childGroups(item: ContextMenuItem): ContextMenuItem[][] {
  const children = (item as { children?: ContextMenuItem[] | ContextMenuItem[][] }).children
  if (!children?.length) return []
  return Array.isArray(children[0]) ? (children as ContextMenuItem[][]) : [children as ContextMenuItem[]]
}

const subPanel = ref<HTMLElement | null>(null)
const openSubKey = ref<string | null>(null)
const subMode = ref<SubmenuPlace['mode']>('flyout')
const subPos = ref({ x: 0, y: 0 })
const subWidth = ref(0)
const subMinHeight = ref(0)
let anchorRow: HTMLElement | null = null
// A finger synthesises pointerenter AND click for one tap. Hover-open plus
// the click-to-toggle below then shut the submenu on the same gesture, so a
// coarse pointer only opens from the click — and a second click inside this
// window is the duplicate, not a request to go back.
const SUB_OPEN_GUARD_MS = 400
let subOpenedAt = 0

function isCoarsePointer() {
  return typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
}

// Resolved from the live items (not a snapshot) so checkbox toggles inside the
// submenu re-render their checked state while it stays open.
const openSubItem = computed<ContextMenuItem | null>(() => {
  if (!openSubKey.value) return null
  const [g, i] = openSubKey.value.split('-').map(Number)
  return groups.value[g!]?.[i!] ?? null
})

const openSubGroups = computed<ContextMenuItem[][]>(() => {
  const item = openSubItem.value
  return item ? childGroups(item) : []
})

const openSubLabel = computed(() => openSubItem.value?.label ?? '')

function measureSub(row: HTMLElement, size: { width: number, height: number }): SubmenuPlace {
  const next = readFrame()
  frame.value = next
  const box = row.getBoundingClientRect()
  const host = panel.value
  const hostBox = host?.getBoundingClientRect()
  return placeSubmenu({
    anchor: { left: box.left / next.z, right: box.right / next.z, top: box.top / next.z },
    panel: {
      left: (hostBox?.left ?? box.left) / next.z,
      top: (hostBox?.top ?? box.top) / next.z,
      width: host?.offsetWidth ?? 0,
      height: host?.offsetHeight ?? 0
    },
    size,
    frame: next,
    sheet: next.width < CONTEXT_MENU_SHEET_BELOW
  })
}

function applySubPlace(placed: SubmenuPlace) {
  subMode.value = placed.mode
  subPos.value = { x: placed.x, y: placed.y }
  subWidth.value = placed.width
  subMinHeight.value = placed.minHeight
}

function scrollMenuToTop() {
  panel.value?.querySelector<HTMLElement>('[data-menu-scroller]')?.scrollTo?.(0, 0)
}

async function openSubFor(key: string, row: HTMLElement) {
  anchorRow = row
  openSubKey.value = key
  // Estimate with the minimum column so the first paint doesn't fly out past
  // the edge and only correct a frame later. The measured pass below settles it.
  applySubPlace(measureSub(row, { width: CONTEXT_MENU_FLYOUT_MIN, height: 0 }))
  await nextTick()
  if (openSubKey.value !== key) return
  // A sheet is the parent panel with its rows swapped, not a second box — the
  // side flyout is what ran off the phone. Re-seat the panel around the new
  // height and start the list at the back row.
  if (subMode.value === 'sheet') {
    scrollMenuToTop()
    place()
    return
  }
  const el = subPanel.value
  if (!el) return
  applySubPlace(measureSub(row, { width: el.offsetWidth, height: el.offsetHeight }))
  if (subMode.value !== 'sheet') return
  await nextTick()
  scrollMenuToTop()
  place()
}

const subStyle = computed(() => {
  const style: Record<string, string> = {
    left: `${subPos.value.x}px`,
    top: `${subPos.value.y}px`,
    // Class min-w-44 outranks max-width, so a 176px floor still spills a narrow
    // viewport. The inline floor is the one that loses to the cap.
    minWidth: `${Math.min(CONTEXT_MENU_FLYOUT_MIN, frame.value.maxWidth)}px`,
    maxWidth: `${frame.value.maxWidth}px`,
    maxHeight: `${frame.value.maxHeight}px`
  }
  if (subMode.value === 'sheet') {
    if (subWidth.value > 0) style.width = `${Math.min(subWidth.value, frame.value.maxWidth)}px`
    if (subMinHeight.value > 0) style.minHeight = `${subMinHeight.value}px`
  }
  return style
})

// Leaving a flyout's parent row for a plain row doesn't shut the flyout at once:
// the pointer's path from the row to an item lower in the flyout runs diagonally
// across the rows beneath it, and an instant close makes the flyout vanish
// mid-way. A short grace covers that traverse; entering the flyout cancels it.
const SUB_CLOSE_GRACE = 160
let subCloseTimer: ReturnType<typeof setTimeout> | null = null

function cancelSubClose() {
  if (subCloseTimer) clearTimeout(subCloseTimer)
  subCloseTimer = null
}

function closeSub() {
  const wasSheet = subMode.value === 'sheet' && !!openSubKey.value
  cancelSubClose()
  openSubKey.value = null
  anchorRow = null
  // Leaving a sheet restores the taller parent list; clamp it back on screen.
  if (wasSheet) void nextTick().then(() => place())
}

function scheduleSubClose() {
  if (!openSubKey.value || subCloseTimer) return
  subCloseTimer = setTimeout(() => {
    subCloseTimer = null
    openSubKey.value = null
  }, SUB_CLOSE_GRACE)
}

function onRowEnter(e: PointerEvent, item: ContextMenuItem, key: string) {
  if (item.disabled) return
  if (!childGroups(item).length) {
    scheduleSubClose()
    return
  }
  // Touch has no hover. pointerenter still fires on the tap, and the click
  // that follows would see the submenu already open and toggle it shut.
  if (isCoarsePointer()) return
  cancelSubClose()
  void openSubFor(key, e.currentTarget as HTMLElement)
}

function onRowClick(e: MouseEvent, item: ContextMenuItem, key: string) {
  if (!childGroups(item).length) {
    runItem(item)
    return
  }
  if (openSubKey.value === key) {
    if (isCoarsePointer() && performance.now() - subOpenedAt < SUB_OPEN_GUARD_MS) return
    closeSub()
    return
  }
  subOpenedAt = performance.now()
  void openSubFor(key, e.currentTarget as HTMLElement)
}

function runItem(item: ContextMenuItem) {
  if (item.disabled) return
  item.onSelect?.(new Event('select'))
  // Checkbox items are toggles: keep the menu open so several can be flipped in
  // one go — it dismisses only on an outside click. Items flagged `keepOpen` (the
  // zoom +/- steppers) behave the same so they can be clicked repeatedly. Every
  // other item closes.
  if (item.type !== 'checkbox' && !(item as { keepOpen?: boolean }).keepOpen) emit('close')
}

function onReportBug() {
  showReportBugModal()
  emit('close')
}

const showReportBugFooter = computed(() => props.showReportBug)

function onMenuKey(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  // A sheet has no "outside" of itself to wander into. Escape steps back to
  // the parent list first; a second press dismisses the menu.
  if (openSubKey.value) {
    e.preventDefault()
    closeSub()
    return
  }
  emit('close')
}

function onViewportChange() {
  if (!isOpen.value) return
  place()
  if (openSubKey.value && anchorRow?.isConnected) void openSubFor(openSubKey.value, anchorRow)
}

function bindViewport(open: boolean) {
  const vv = window.visualViewport
  if (open) {
    window.addEventListener('keydown', onMenuKey)
    window.addEventListener('resize', onViewportChange)
    vv?.addEventListener('resize', onViewportChange)
  } else {
    window.removeEventListener('keydown', onMenuKey)
    window.removeEventListener('resize', onViewportChange)
    vv?.removeEventListener('resize', onViewportChange)
  }
}

watch(
  () => isOpen.value,
  (open) => bindViewport(open)
)

onBeforeUnmount(() => {
  cancelSubClose()
  bindViewport(false)
})
</script>

<template>
  <!-- Teleported + fixed so it escapes overflow clipping. Full-screen backdrop
       closes on any pointerdown (including clicks on other widgets above the
       canvas menu layer). Styling mirrors UContextMenu theme tokens. -->
  <Teleport to="body">
    <div
      v-if="isOpen"
      class="fixed inset-0 z-[100]"
      @pointerdown="emit('close')"
      @contextmenu.prevent="emit('close')"
    >
      <div
        ref="panel"
        class="absolute flex max-h-[calc(100dvh-16px)] min-w-44 max-w-[calc(100dvw-16px)] flex-col overflow-hidden rounded-md bg-default shadow-lg ring ring-default pointer-coarse:min-w-56"
        :data-mode="openSubGroups.length && subMode === 'sheet' ? 'sheet' : 'root'"
        :style="panelStyle"
        @pointerdown.stop
        @contextmenu.prevent.stop
      >
        <div data-menu-scroller class="relative flex min-h-0 flex-1 touch-pan-y flex-col divide-y divide-default overflow-y-auto overscroll-contain">
          <!-- Phone / narrow: the submenu replaces this list so it can't sit
               past the edge of the screen. Back returns to the parent rows. -->
          <template v-if="subMode === 'sheet' && openSubGroups.length">
            <div class="sticky top-0 z-10 border-b border-default bg-default p-1">
              <button
                type="button"
                data-testid="context-menu-back"
                class="group relative flex w-full touch-manipulation items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-highlighted outline-none transition-colors before:absolute before:inset-px before:-z-10 before:rounded-md hover:before:bg-elevated/50 pointer-coarse:py-2.5"
                :aria-label="t('common.back')"
                @click="closeSub"
              >
                <UIcon name="i-lucide-chevron-left" class="size-4 shrink-0 text-dimmed" />
                <span class="min-w-0 flex-1 truncate">{{ openSubLabel }}</span>
              </button>
            </div>
            <div class="p-1">
              <template v-for="(subGroup, sgIndex) in openSubGroups" :key="sgIndex">
                <div v-if="sgIndex > 0" class="-mx-1 my-1 h-px bg-border" />
                <template v-for="(sub, subIndex) in subGroup" :key="`${sgIndex}-${subIndex}`">
                  <div v-if="sub.type === 'separator'" class="-mx-1 my-1 h-px bg-border" />
                  <button
                    v-else
                    type="button"
                    class="group relative flex w-full touch-manipulation items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none transition-colors before:absolute before:inset-px before:-z-10 before:rounded-md disabled:cursor-not-allowed disabled:opacity-75 pointer-coarse:py-2.5"
                    :class="sub.color === 'error' ? 'text-error hover:before:bg-error/10' : 'text-highlighted hover:before:bg-elevated/50'"
                    :disabled="sub.disabled"
                    @click="runItem(sub)"
                  >
                    <UIcon
                      v-if="sub.icon"
                      :name="sub.icon"
                      class="size-4 shrink-0"
                      :class="sub.color === 'error' ? 'text-error' : 'text-dimmed'"
                    />
                    <span class="min-w-0 flex-1 break-words">{{ sub.label }}</span>
                    <span
                      v-if="(sub as any).kbds?.length || sub.type === 'checkbox'"
                      class="ml-auto flex shrink-0 items-center gap-1.5 pl-3"
                    >
                      <span v-if="(sub as any).kbds?.length" class="flex items-center gap-0.5">
                        <UKbd v-for="(key, ki) in (sub as any).kbds" :key="ki" :value="key" size="sm" />
                      </span>
                      <UIcon
                        v-if="sub.type === 'checkbox'"
                        name="i-lucide-check"
                        class="size-4 shrink-0 transition-opacity"
                        :class="sub.checked ? 'text-primary opacity-100' : 'opacity-0'"
                      />
                    </span>
                  </button>
                </template>
              </template>
            </div>
          </template>
          <template v-else>
          <!-- Info header (hover-card style, non-interactive): icon + title + blurb. -->
          <div v-if="header" class="flex max-w-72 flex-col gap-1.5 p-2.5">
            <div class="flex items-center gap-1.5">
              <UIcon v-if="header.icon" :name="header.icon" class="size-3.5 shrink-0 text-primary" />
              <span class="text-xs font-semibold text-highlighted">{{ header.title }}</span>
            </div>
            <p v-if="header.description" class="text-[11px] leading-snug text-muted">{{ header.description }}</p>
          </div>
          <!-- Optional custom block above the action rows (e.g. the profile
               reaction/sticker palette). A direct divide-y child so it's ruled off
               from the groups below; renders nothing when unused. -->
          <div v-if="$slots.top">
            <slot name="top" />
          </div>
          <div v-for="(group, groupIndex) in groups" :key="groupIndex" class="isolate p-1">
            <template v-for="(item, index) in group" :key="`${groupIndex}-${index}`">
              <div
                v-if="item.type === 'separator'"
                class="-mx-1 my-1 h-px bg-border"
              />
              <button
                v-else
                type="button"
                class="group relative flex w-full touch-manipulation items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none transition-colors before:absolute before:inset-px before:-z-10 before:rounded-md disabled:cursor-not-allowed disabled:opacity-75 pointer-coarse:py-2.5"
                :class="[
                  item.color === 'error'
                    ? 'text-error hover:before:bg-error/10'
                    : 'text-highlighted hover:before:bg-elevated/50',
                  openSubKey === `${groupIndex}-${index}` && 'before:bg-elevated/50'
                ]"
                :disabled="item.disabled"
                @pointerenter="onRowEnter($event, item, `${groupIndex}-${index}`)"
                @click="onRowClick($event, item, `${groupIndex}-${index}`)"
              >
                <UIcon
                  v-if="item.icon"
                  :name="item.icon"
                  class="size-4 shrink-0"
                  :class="item.color === 'error' ? 'text-error' : 'text-dimmed'"
                />
                <span class="min-w-0 flex-1 break-words">{{ item.label }}</span>
                <span
                  v-if="childGroups(item).length"
                  class="ml-auto flex items-center pl-3"
                >
                  <UIcon name="i-lucide-chevron-right" class="size-4 shrink-0 text-dimmed" />
                </span>
                <span
                  v-else-if="(item as any).kbds?.length || item.type === 'checkbox'"
                  class="ml-auto flex items-center gap-1.5 pl-3"
                >
                  <span v-if="(item as any).kbds?.length" class="flex items-center gap-0.5">
                    <UKbd v-for="(key, ki) in (item as any).kbds" :key="ki" :value="key" size="sm" />
                  </span>
                  <UIcon
                    v-if="item.type === 'checkbox'"
                    name="i-lucide-check"
                    class="size-4 shrink-0 transition-opacity"
                    :class="item.checked ? 'text-primary opacity-100' : 'opacity-0'"
                  />
                </span>
              </button>
            </template>
          </div>
          </template>
        </div>
        <div v-if="showReportBugFooter" class="shrink-0 border-t border-default bg-default p-1">
          <button
            type="button"
            data-testid="context-menu-report-bug"
            class="group relative flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs text-dimmed outline-none transition-colors before:absolute before:inset-px before:-z-10 before:rounded-md hover:text-muted hover:before:bg-elevated/50"
            @click="onReportBug"
          >
            <UIcon name="i-lucide-bug" class="size-3.5 shrink-0" />
            {{ t('common.reportBug') }}
          </button>
        </div>
      </div>

      <!-- Submenu for the row in openSubKey. A flyout sits beside the row; a
           sheet covers the parent (phones, and any anchor with no free column).
           Sibling of the panel so the panel's overflow clip can't cut it off. -->
      <div
        v-if="subMode === 'flyout' && openSubGroups.length"
        ref="subPanel"
        data-testid="context-menu-submenu"
        :data-mode="subMode"
        class="absolute z-10 min-w-44 max-w-[calc(100dvw-16px)] touch-pan-y overflow-y-auto overscroll-contain rounded-md bg-default shadow-lg ring ring-default"
        :style="subStyle"
        @pointerenter="cancelSubClose"
        @pointerdown.stop
        @contextmenu.prevent.stop
      >
        <div
          v-if="subMode === 'sheet'"
          class="sticky top-0 z-10 border-b border-default bg-default p-1"
        >
          <button
            type="button"
            data-testid="context-menu-back"
            class="group relative flex w-full touch-manipulation items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-highlighted outline-none transition-colors before:absolute before:inset-px before:-z-10 before:rounded-md hover:before:bg-elevated/50 pointer-coarse:py-2.5"
            :aria-label="t('common.back')"
            @click="closeSub"
          >
            <UIcon name="i-lucide-chevron-left" class="size-4 shrink-0 text-dimmed" />
            <span class="min-w-0 flex-1 truncate">{{ openSubLabel }}</span>
          </button>
        </div>
        <div class="p-1">
        <template v-for="(subGroup, sgIndex) in openSubGroups" :key="sgIndex">
          <div v-if="sgIndex > 0" class="-mx-1 my-1 h-px bg-border" />
          <template v-for="(sub, subIndex) in subGroup" :key="`${sgIndex}-${subIndex}`">
            <div
              v-if="sub.type === 'separator'"
              class="-mx-1 my-1 h-px bg-border"
            />
            <button
              v-else
              type="button"
              class="group relative flex w-full touch-manipulation items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none transition-colors before:absolute before:inset-px before:-z-10 before:rounded-md disabled:cursor-not-allowed disabled:opacity-75 pointer-coarse:py-2.5"
              :class="
                sub.color === 'error'
                  ? 'text-error hover:before:bg-error/10'
                  : 'text-highlighted hover:before:bg-elevated/50'
              "
              :disabled="sub.disabled"
              @click="runItem(sub)"
            >
              <UIcon
                v-if="sub.icon"
                :name="sub.icon"
                class="size-4 shrink-0"
                :class="sub.color === 'error' ? 'text-error' : 'text-dimmed'"
              />
              <span class="min-w-0 flex-1 break-words">{{ sub.label }}</span>
              <span
                v-if="(sub as any).kbds?.length || sub.type === 'checkbox'"
                class="ml-auto flex items-center gap-1.5 pl-3"
              >
                <span v-if="(sub as any).kbds?.length" class="flex items-center gap-0.5">
                  <UKbd v-for="(key, ki) in (sub as any).kbds" :key="ki" :value="key" size="sm" />
                </span>
                <UIcon
                  v-if="sub.type === 'checkbox'"
                  name="i-lucide-check"
                  class="size-4 shrink-0 transition-opacity"
                  :class="sub.checked ? 'text-primary opacity-100' : 'opacity-0'"
                />
              </span>
            </button>
          </template>
        </template>
        </div>
      </div>
    </div>
  </Teleport>
</template>
