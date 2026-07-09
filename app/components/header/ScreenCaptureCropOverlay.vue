<script setup lang="ts">
// Full-screen crop step after the native screen/window/tab picker. The user can
// keep the full capture or drag a rectangle over the frozen frame.
import type { CaptureCropRegion } from '~/composables/ui-chrome/useScreenCapture'

const { t } = useI18n()
const { cropSession, confirmFullCapture, confirmCropCapture, cancelCapture } = useScreenCapture()

const stageEl = ref<HTMLElement | null>(null)
const dragging = ref(false)
const selection = ref<CaptureCropRegion | null>(null)
const anchor = ref<{ x: number; y: number } | null>(null)

const open = computed(() => !!cropSession.value)

watch(open, (isOpen) => {
  if (!isOpen) {
    dragging.value = false
    selection.value = null
    anchor.value = null
  }
})

interface DisplayMetrics {
  scale: number
  dw: number
  dh: number
  ox: number
  oy: number
}

function displayMetrics(container: DOMRect, imgW: number, imgH: number): DisplayMetrics {
  const scale = Math.min(container.width / imgW, container.height / imgH)
  const dw = imgW * scale
  const dh = imgH * scale
  return { scale, dw, dh, ox: (container.width - dw) / 2, oy: (container.height - dh) / 2 }
}

function pointerToImage(clientX: number, clientY: number): { x: number; y: number } | null {
  const frame = cropSession.value
  const el = stageEl.value
  if (!frame || !el) return null
  const rect = el.getBoundingClientRect()
  const px = clientX - rect.left
  const py = clientY - rect.top
  const m = displayMetrics(rect, frame.width, frame.height)
  const x = (px - m.ox) / m.scale
  const y = (py - m.oy) / m.scale
  if (x < 0 || y < 0 || x > frame.width || y > frame.height) return null
  return { x, y }
}

const selectionStyle = computed(() => {
  const frame = cropSession.value
  const sel = selection.value
  const el = stageEl.value
  if (!frame || !sel || !el) return undefined
  const rect = el.getBoundingClientRect()
  const m = displayMetrics(rect, frame.width, frame.height)
  return {
    left: `${m.ox + sel.x * m.scale}px`,
    top: `${m.oy + sel.y * m.scale}px`,
    width: `${sel.width * m.scale}px`,
    height: `${sel.height * m.scale}px`
  }
})

function onPointerDown(e: PointerEvent) {
  if (!cropSession.value) return
  const pt = pointerToImage(e.clientX, e.clientY)
  if (!pt) return
  dragging.value = true
  anchor.value = pt
  selection.value = { x: pt.x, y: pt.y, width: 0, height: 0 }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}

function onPointerMove(e: PointerEvent) {
  if (!dragging.value || !anchor.value || !cropSession.value) return
  const pt = pointerToImage(e.clientX, e.clientY)
  if (!pt) return
  const frame = cropSession.value
  const x0 = anchor.value.x
  const y0 = anchor.value.y
  const x1 = Math.max(0, Math.min(frame.width, pt.x))
  const y1 = Math.max(0, Math.min(frame.height, pt.y))
  selection.value = {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    width: Math.abs(x1 - x0),
    height: Math.abs(y1 - y0)
  }
}

function onPointerUp(e: PointerEvent) {
  if (!dragging.value) return
  dragging.value = false
  anchor.value = null
  try {
    ;(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId)
  } catch {
    // ignore
  }
}

function onKeydown(e: KeyboardEvent) {
  if (!open.value) return
  if (e.key === 'Escape') cancelCapture()
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <Transition name="screenshot-crop">
      <div
        v-if="open && cropSession"
        class="fixed inset-0 z-[2147482000] flex flex-col bg-default/95 backdrop-blur-sm"
        role="dialog"
        aria-modal="true"
        :aria-label="$t('screenshot.crop.title')"
      >
        <header class="flex shrink-0 items-center justify-between gap-3 border-b border-default px-4 py-3">
          <div class="min-w-0">
            <p class="truncate text-sm font-semibold text-highlighted">{{ $t('screenshot.crop.title') }}</p>
            <p class="truncate text-xs text-muted">{{ $t('screenshot.crop.hint') }}</p>
          </div>
          <UButton
            color="neutral"
            variant="ghost"
            size="sm"
            :label="$t('screenshot.crop.cancel')"
            @click="cancelCapture"
          />
        </header>

        <div
          ref="stageEl"
          class="relative min-h-0 flex-1 cursor-crosshair touch-none select-none overflow-hidden p-4"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
        >
          <img
            :src="cropSession.dataUrl"
            :width="cropSession.width"
            :height="cropSession.height"
            alt=""
            draggable="false"
            class="pointer-events-none mx-auto block max-h-full max-w-full object-contain"
          >

          <div
            v-if="selection && selection.width > 0 && selection.height > 0"
            class="pointer-events-none absolute border-2 border-primary bg-primary/15 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]"
            :style="selectionStyle"
          />
        </div>

        <footer class="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-default px-4 py-3">
          <UButton
            color="neutral"
            variant="outline"
            :label="$t('screenshot.crop.full')"
            @click="confirmFullCapture"
          />
          <UButton
            color="primary"
            variant="solid"
            :label="$t('screenshot.crop.useSelection')"
            :disabled="!selection || selection.width < 8 || selection.height < 8"
            @click="selection && confirmCropCapture(selection)"
          />
        </footer>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.screenshot-crop-enter-active,
.screenshot-crop-leave-active {
  transition: opacity 0.18s ease;
}
.screenshot-crop-enter-from,
.screenshot-crop-leave-to {
  opacity: 0;
}
</style>
