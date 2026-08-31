<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'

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
const MARGIN = 8
// Lift the menu so the pointer lands just inside its top edge (roughly on the first
// item) instead of sitting flush at the very top — otherwise the whole menu reads
// as opening below the cursor.
const CURSOR_INSET = 6

function clamp(v: number, min: number, max: number) {
  return Math.min(Math.max(v, min), max)
}

// x/y come in as CURSOR coords (client px). The panel lives inside the zoomed
// root, where offsetWidth and the left/top we write are layout px — so both the
// anchor and the viewport are converted once, here (see useUiZoomFactor).
const uiZoom = useUiZoomFactor()

function place() {
  const el = panel.value
  if (!el) return
  const w = el.offsetWidth
  const h = el.offsetHeight
  const z = uiZoom.value
  const vw = window.innerWidth / z
  const vh = window.innerHeight / z
  pos.value = {
    x: clamp(menuX.value / z, MARGIN, Math.max(MARGIN, vw - w - MARGIN)),
    y: clamp(menuY.value / z - CURSOR_INSET, MARGIN, Math.max(MARGIN, vh - h - MARGIN))
  }
}

watch(
  () => [isOpen.value, menuX.value, menuY.value] as const,
  async ([open]) => {
    closeSub()
    if (!open) return
    // Paint at the cursor first so the element exists to measure, then correct.
    pos.value = { x: menuX.value / uiZoom.value, y: menuY.value / uiZoom.value }
    await nextTick()
    place()
  }
)

// One nesting level, following Nuxt UI ContextMenu's `children` contract (a
// flat item list or item groups). Rows with children open a flyout submenu on
// hover/click instead of running onSelect. The flyout renders as a SIBLING of
// the panel (which is overflow-hidden, so it can't escape from inside),
// anchored to the row's rect and shift-clamped on-screen like the panel.
function childGroups(item: ContextMenuItem): ContextMenuItem[][] {
  const children = (item as { children?: ContextMenuItem[] | ContextMenuItem[][] }).children
  if (!children?.length) return []
  return Array.isArray(children[0]) ? (children as ContextMenuItem[][]) : [children as ContextMenuItem[]]
}

const subPanel = ref<HTMLElement | null>(null)
const openSubKey = ref<string | null>(null)
const subPos = ref({ x: 0, y: 0 })

// Resolved from the live items (not a snapshot) so checkbox toggles inside the
// flyout re-render their checked state while it stays open.
const openSubGroups = computed<ContextMenuItem[][]>(() => {
  if (!openSubKey.value) return []
  const [g, i] = openSubKey.value.split('-').map(Number)
  const item = groups.value[g!]?.[i!]
  return item ? childGroups(item) : []
})

async function openSubFor(key: string, row: HTMLElement) {
  openSubKey.value = key
  // getBoundingClientRect is visual px; the flyout is placed in layout px.
  const z = uiZoom.value
  const box = row.getBoundingClientRect()
  const anchor = { left: box.left / z, right: box.right / z, top: box.top / z }
  subPos.value = { x: anchor.right + 4, y: anchor.top - 4 }
  await nextTick()
  const el = subPanel.value
  if (!el) return
  const w = el.offsetWidth
  const h = el.offsetHeight
  const vw = window.innerWidth / z
  const vh = window.innerHeight / z
  let x = anchor.right + 4
  if (x + w > vw - MARGIN) x = Math.max(MARGIN, anchor.left - w - 4)
  subPos.value = {
    x,
    y: clamp(anchor.top - 4, MARGIN, Math.max(MARGIN, vh - h - MARGIN))
  }
}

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
  cancelSubClose()
  openSubKey.value = null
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
  if (childGroups(item).length) {
    cancelSubClose()
    void openSubFor(key, e.currentTarget as HTMLElement)
  } else {
    scheduleSubClose()
  }
}

function onRowClick(e: MouseEvent, item: ContextMenuItem, key: string) {
  if (!childGroups(item).length) {
    runItem(item)
    return
  }
  if (openSubKey.value === key) closeSub()
  else void openSubFor(key, e.currentTarget as HTMLElement)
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
  if (e.key === 'Escape') emit('close')
}

watch(
  () => isOpen.value,
  (open) => {
    if (open) window.addEventListener('keydown', onMenuKey)
    else window.removeEventListener('keydown', onMenuKey)
  }
)

onBeforeUnmount(() => {
  cancelSubClose()
  window.removeEventListener('keydown', onMenuKey)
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
        class="absolute flex max-h-[calc(100dvh-16px)] min-w-44 flex-col overflow-hidden rounded-md bg-default shadow-lg ring ring-default pointer-coarse:min-w-56"
        :style="{ left: `${pos.x}px`, top: `${pos.y}px` }"
        @pointerdown.stop
        @contextmenu.prevent.stop
      >
        <div class="relative flex min-h-0 flex-1 flex-col divide-y divide-default overflow-y-auto overscroll-contain">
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
                class="group relative flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none transition-colors before:absolute before:inset-px before:-z-10 before:rounded-md disabled:cursor-not-allowed disabled:opacity-75 pointer-coarse:py-2.5"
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
                {{ item.label }}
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

      <!-- Flyout submenu for the row in openSubKey — a SIBLING of the panel
           (which is overflow-hidden and its own containing block, so the flyout
           can't render inside it), same surface styling, viewport coords. -->
      <div
        v-if="openSubGroups.length"
        ref="subPanel"
        class="absolute z-10 max-h-[calc(100vh-16px)] min-w-44 overflow-y-auto overscroll-contain rounded-md bg-default p-1 shadow-lg ring ring-default"
        :style="{ left: `${subPos.x}px`, top: `${subPos.y}px` }"
        @pointerenter="cancelSubClose"
        @pointerdown.stop
        @contextmenu.prevent.stop
      >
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
              class="group relative flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none transition-colors before:absolute before:inset-px before:-z-10 before:rounded-md disabled:cursor-not-allowed disabled:opacity-75 pointer-coarse:py-2.5"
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
              {{ sub.label }}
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
  </Teleport>
</template>
