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

function place() {
  const el = panel.value
  if (!el) return
  const w = el.offsetWidth
  const h = el.offsetHeight
  const vw = window.innerWidth
  const vh = window.innerHeight
  pos.value = {
    x: clamp(menuX.value, MARGIN, Math.max(MARGIN, vw - w - MARGIN)),
    y: clamp(menuY.value - CURSOR_INSET, MARGIN, Math.max(MARGIN, vh - h - MARGIN))
  }
}

watch(
  () => [isOpen.value, menuX.value, menuY.value] as const,
  async ([open]) => {
    if (!open) return
    // Paint at the cursor first so the element exists to measure, then correct.
    pos.value = { x: menuX.value, y: menuY.value }
    await nextTick()
    place()
  }
)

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

onBeforeUnmount(() => window.removeEventListener('keydown', onMenuKey))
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
        class="absolute flex max-h-[calc(100vh-16px)] min-w-44 flex-col overflow-hidden rounded-md bg-default shadow-lg ring ring-default"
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
                class="group relative flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none transition-colors before:absolute before:inset-px before:-z-10 before:rounded-md disabled:cursor-not-allowed disabled:opacity-75"
                :class="
                  item.color === 'error'
                    ? 'text-error hover:before:bg-error/10'
                    : 'text-highlighted hover:before:bg-elevated/50'
                "
                :disabled="item.disabled"
                @click="runItem(item)"
              >
                <UIcon
                  v-if="item.icon"
                  :name="item.icon"
                  class="size-4 shrink-0"
                  :class="item.color === 'error' ? 'text-error' : 'text-dimmed'"
                />
                {{ item.label }}
                <span
                  v-if="(item as any).kbds?.length || item.type === 'checkbox'"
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
    </div>
  </Teleport>
</template>
