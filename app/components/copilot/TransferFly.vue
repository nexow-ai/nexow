<script setup lang="ts">
// Teleported flyer: widget screenshot or data chip arcs into the Copilot prompt.
import type { CopilotTransferRequest } from '~/composables/copilot/useCopilotTransfer'

const { request, clearRequest, pulsePrompt } = useCopilotTransfer()
const flyer = ref<HTMLElement | null>(null)

const TRANSFER_MS = 700

async function runTransfer(req: CopilotTransferRequest) {
  await nextTick()
  const el = flyer.value
  if (!el) {
    req.onComplete()
    clearRequest()
    return
  }

  const mid = {
    x: (req.from.x + req.to.x) / 2,
    y: Math.min(req.from.y, req.to.y) - 48
  }

  el.style.left = `${req.from.x}px`
  el.style.top = `${req.from.y}px`
  el.style.transform = 'translate(-50%, -50%) scale(1)'
  el.style.opacity = '1'

  const anim = el.animate([
    {
      left: `${req.from.x}px`,
      top: `${req.from.y}px`,
      transform: 'translate(-50%, -50%) scale(1)',
      opacity: 1
    },
    {
      left: `${mid.x}px`,
      top: `${mid.y}px`,
      transform: 'translate(-50%, -50%) scale(0.88)',
      opacity: 1,
      offset: 0.55
    },
    {
      left: `${req.to.x}px`,
      top: `${req.to.y}px`,
      transform: 'translate(-50%, -50%) scale(0.32)',
      opacity: 0
    }
  ], {
    duration: TRANSFER_MS,
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    fill: 'forwards'
  })

  try {
    await anim.finished
  }
  catch {
    // Animation cancelled — still stage the attachment.
  }

  pulsePrompt()
  req.onComplete()
  clearRequest()
}

watch(request, (req) => {
  if (req) void runTransfer(req)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="request"
      ref="flyer"
      class="copilot-transfer-fly pointer-events-none fixed z-[200]"
    >
      <img
        v-if="request.kind === 'image' && request.dataUrl"
        :src="request.dataUrl"
        alt=""
        class="size-16 rounded-xl border-2 border-primary object-cover shadow-2xl ring-2 ring-primary/30"
      >
      <div
        v-else
        class="flex size-16 items-center justify-center rounded-xl border-2 border-primary bg-elevated shadow-2xl ring-2 ring-primary/30"
      >
        <UIcon name="i-lucide-braces" class="size-7 text-primary" />
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.copilot-transfer-fly {
  will-change: left, top, transform, opacity;
}

@media (prefers-reduced-motion: reduce) {
  .copilot-transfer-fly {
    display: none;
  }
}
</style>
