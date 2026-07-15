<script setup lang="ts">
// Teleported ghost flyer: a rendered-widget thumbnail arcs from its canvas box into
// the Library toggle after the widget's first version renders. Parallel to the
// Copilot TransferFly, but lands on the Library button. Mounted once, globally.
import type { WidgetFlyRequest } from '~/composables/widgets/useWidgetFly'

const { request, clearRequest, pulseTarget } = useWidgetFly()
const flyer = ref<HTMLElement | null>(null)

const FLY_MS = 720

async function runFly(req: WidgetFlyRequest) {
  await nextTick()
  const el = flyer.value
  if (!el) {
    clearRequest()
    return
  }

  // Arc up-and-over: peak above the higher of the two endpoints for a lofted toss.
  const mid = {
    x: (req.from.x + req.to.x) / 2,
    y: Math.min(req.from.y, req.to.y) - 60
  }

  const anim = el.animate(
    [
      {
        left: `${req.from.x}px`,
        top: `${req.from.y}px`,
        transform: 'translate(-50%, -50%) scale(1) rotate(-2deg)',
        opacity: 0.95
      },
      {
        left: `${mid.x}px`,
        top: `${mid.y}px`,
        transform: 'translate(-50%, -50%) scale(0.7) rotate(4deg)',
        opacity: 1,
        offset: 0.55
      },
      {
        left: `${req.to.x}px`,
        top: `${req.to.y}px`,
        transform: 'translate(-50%, -50%) scale(0.24) rotate(8deg)',
        opacity: 0
      }
    ],
    {
      duration: FLY_MS,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'forwards'
    }
  )

  try {
    await anim.finished
  } catch {
    // Animation cancelled — nothing to stage, just fall through to cleanup.
  }

  pulseTarget()
  clearRequest()
}

watch(request, (req) => {
  if (req) void runFly(req)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="request"
      ref="flyer"
      class="widget-ghost-fly pointer-events-none fixed z-[200]"
      :style="{ left: `${request.from.x}px`, top: `${request.from.y}px` }"
    >
      <img
        :src="request.dataUrl"
        alt=""
        class="size-20 rounded-xl border-2 border-primary object-cover shadow-2xl ring-2 ring-primary/30"
      >
    </div>
  </Teleport>
</template>

<style scoped>
.widget-ghost-fly {
  will-change: left, top, transform, opacity;
  transform: translate(-50%, -50%);
}

@media (prefers-reduced-motion: reduce) {
  .widget-ghost-fly {
    display: none;
  }
}
</style>
