<script setup lang="ts">
// The toolbar's quick-insert flash: the empty screen's add composition, floated
// over a live screen for a few seconds (see useQuickInsert for the timing rules).
// Two clicks and you have a widget — the toolbar button, then what you want.
//
// It is a HUD, not a dialog: no scrim, no card, no chrome of its own — just the
// buttons, in front. The layer is pointer-transparent apart from the buttons
// themselves, so the screen underneath stays live and clickable while it fades.
//
// Teleported and fixed rather than drawn into the canvas: widget boxes are
// sandboxed iframes and board elements can paint above them, and an in-canvas
// layer also travels with the scroll content, so on a scrolled screen it would
// sit somewhere off-view. z-[75] clears the side panels (z-[70]) while staying
// under the Messages / Notifications cards (z-[90]).
//
// The host owns inserting (placement, uploads, the auto-edit handoff) — this
// only asks, and closes as soon as a choice is made.
import type { PaletteStarter } from '~/components/dashboard/DashboardAddPalette.vue'
import type { BoardElementKind } from '~/utils/dashboard/boardElement'

const emit = defineEmits<{ addWidget: []; insert: [BoardElementKind]; start: [PaletteStarter]; generate: [] }>()

const { t } = useI18n({ useScope: 'global' })
const quick = useQuickInsert()
const paletteEl = ref<HTMLElement | null>(null)

function chooseWidget() {
  quick.hide()
  emit('addWidget')
}

function chooseBoardKind(kind: BoardElementKind) {
  quick.hide()
  emit('insert', kind)
}

function chooseStarter(kind: PaletteStarter) {
  quick.hide()
  emit('start', kind)
}

function chooseGenerate() {
  quick.hide()
  emit('generate')
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && quick.visible.value) quick.hide()
}

// Going back to work takes the HUD down — but the click still lands on whatever
// was under it (no capture, no preventDefault), because nothing here is modal.
function onPointerDown(e: PointerEvent) {
  if (!quick.visible.value) return
  const target = e.target as Node | null
  if (target && paletteEl.value?.contains(target)) return
  quick.dismissOutside()
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('pointerdown', onPointerDown, true)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('pointerdown', onPointerDown, true)
  // Switching screens (or locking this one) unmounts the host — never leave the
  // flag up with nothing left to render it.
  if (quick.visible.value) quick.hide()
})
</script>

<template>
  <Teleport to="body">
    <Transition name="quick-insert">
      <div
        v-if="quick.visible.value"
        class="quick-insert pointer-events-none fixed inset-0 z-[75] flex items-center justify-center p-6"
      >
        <div
          ref="paletteEl"
          class="quick-insert__palette pointer-events-auto"
          role="group"
          :aria-label="t('header.toolbar.quickInsert')"
          @pointerenter="quick.hold()"
          @pointerleave="quick.resume()"
          @focusin="quick.hold()"
          @focusout="quick.resume()"
        >
          <DashboardAddPalette @add-widget="chooseWidget" @insert="chooseBoardKind" @start="chooseStarter" @generate="chooseGenerate" />
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
/* No panel, no backdrop — the only thing standing between these buttons and a
   busy canvas is their own shadow, which keeps them readable over widgets
   without drawing a box around them. */
.quick-insert__palette {
  width: min(92vw, 22rem);
  filter: drop-shadow(0 18px 32px color-mix(in oklch, black 45%, transparent));
}

.quick-insert-enter-active,
.quick-insert-leave-active {
  transition: opacity 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

.quick-insert-enter-active .quick-insert__palette,
.quick-insert-leave-active .quick-insert__palette {
  transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

.quick-insert-enter-from,
.quick-insert-leave-to {
  opacity: 0;
}

.quick-insert-enter-from .quick-insert__palette {
  transform: translateY(10px) scale(0.97);
}

.quick-insert-leave-to .quick-insert__palette {
  transform: translateY(4px) scale(0.99);
}

@media (prefers-reduced-motion: reduce) {
  .quick-insert-enter-active,
  .quick-insert-leave-active,
  .quick-insert-enter-active .quick-insert__palette,
  .quick-insert-leave-active .quick-insert__palette {
    transition: none !important;
  }

  .quick-insert-enter-from .quick-insert__palette,
  .quick-insert-leave-to .quick-insert__palette {
    transform: none;
  }
}
</style>
