<script setup lang="ts">
// The toolbar's quick-insert flash: the empty screen's add composition, floated
// over a live screen for a few seconds (see useQuickInsert for the timing rules).
// Two clicks and you have a widget — the toolbar button, then what you want.
//
// Teleported and fixed rather than drawn into the canvas: widget boxes are
// sandboxed iframes and board elements can paint above them, and an in-canvas
// layer also travels with the scroll content, so on a scrolled screen it would
// sit somewhere off-view. z-[75] clears the side panels (z-[70]) while staying
// under the Messages / Notifications cards (z-[90]).
//
// The host owns inserting (placement, uploads, the auto-edit handoff) — this
// only asks, and closes as soon as a choice is made.
import type { BoardElementKind } from '~/utils/dashboard/boardElement'
import { QUICK_INSERT_MS } from '~/composables/ui-chrome/useQuickInsert'

const emit = defineEmits<{ addWidget: []; insert: [BoardElementKind] }>()

const { t } = useI18n({ useScope: 'global' })
const quick = useQuickInsert()

function chooseWidget() {
  quick.hide()
  emit('addWidget')
}

function chooseBoardKind(kind: BoardElementKind) {
  quick.hide()
  emit('insert', kind)
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && quick.visible.value) quick.hide()
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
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
        class="quick-insert fixed inset-0 z-[75] flex items-center justify-center p-6"
        @pointerdown.self="quick.hide()"
      >
        <div
          class="quick-insert__card relative flex w-[min(92vw,22rem)] flex-col items-center gap-3 rounded-3xl border border-default bg-default/85 px-6 pb-4 pt-5 shadow-2xl backdrop-blur-xl"
          role="dialog"
          :aria-label="t('header.toolbar.quickInsert')"
          @pointerenter="quick.hold()"
          @pointerleave="quick.resume()"
          @focusin="quick.hold()"
          @focusout="quick.resume()"
        >
          <DashboardAddPalette
            :hint="t('widget.quickInsertHint')"
            @add-widget="chooseWidget"
            @insert="chooseBoardKind"
          />

          <!-- How long is left. Keyed on the cycle so a resumed hold restarts the
               bar with the timer instead of finishing an old run. -->
          <span
            :key="quick.cycle.value"
            class="quick-insert__timer"
            :class="{ 'quick-insert__timer--held': quick.held.value }"
            :style="{ '--quick-insert-ms': `${QUICK_INSERT_MS}ms` }"
            aria-hidden="true"
          />
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.quick-insert {
  background:
    radial-gradient(
      120% 90% at 50% 45%,
      color-mix(in oklch, var(--ui-bg) 45%, transparent),
      color-mix(in oklch, var(--ui-bg) 72%, transparent)
    );
  backdrop-filter: blur(2px);
  -webkit-backdrop-filter: blur(2px);
}

.quick-insert__card {
  transform-origin: center;
}

.quick-insert__timer {
  display: block;
  height: 2px;
  width: 100%;
  border-radius: 999px;
  background: color-mix(in oklch, var(--ui-text-dimmed) 45%, transparent);
  transform-origin: left center;
  animation: quick-insert-countdown var(--quick-insert-ms, 6000ms) linear both;
}

.quick-insert__timer--held {
  animation-play-state: paused;
}

.quick-insert-enter-active,
.quick-insert-leave-active {
  transition: opacity 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

.quick-insert-enter-active .quick-insert__card,
.quick-insert-leave-active .quick-insert__card {
  transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

.quick-insert-enter-from,
.quick-insert-leave-to {
  opacity: 0;
}

.quick-insert-enter-from .quick-insert__card {
  transform: translateY(10px) scale(0.97);
}

.quick-insert-leave-to .quick-insert__card {
  transform: translateY(4px) scale(0.99);
}

@keyframes quick-insert-countdown {
  from {
    transform: scaleX(1);
  }
  to {
    transform: scaleX(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .quick-insert-enter-active,
  .quick-insert-leave-active,
  .quick-insert-enter-active .quick-insert__card,
  .quick-insert-leave-active .quick-insert__card {
    transition: none !important;
  }

  /* The bar still counts down — it is information, not decoration — but the
     card no longer travels to get there. */
  .quick-insert-enter-from .quick-insert__card,
  .quick-insert-leave-to .quick-insert__card {
    transform: none;
  }
}
</style>
