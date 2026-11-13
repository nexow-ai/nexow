<script setup lang="ts">
// The stroke or shape being dragged, drawn as SVG over the canvas until the pointer lifts
// and it becomes an op (redrawing the full-size canvas per pointer move would crawl).
import { computed } from 'vue'
import type { ImageOp, Size } from '~/files/imageOps'
import { arrowHead, normalizeRect } from '~/files/imageOps'

const props = defineProps<{ op: ImageOp; size: Size }>()

const paint = computed(() => (props.op.type === 'draw' || props.op.type === 'shape' ? props.op : null))
const points = computed(() => (props.op.type === 'draw' ? props.op.points.map((p) => `${p.x},${p.y}`).join(' ') : ''))
const box = computed(() => (props.op.type === 'shape' ? normalizeRect(props.op.from, props.op.to) : null))
const head = computed(() => {
  const op = props.op
  if (op.type !== 'shape' || op.shape !== 'arrow') return null
  const h = arrowHead(op.from, op.to, op.width)
  return { from: op.from, base: h.base, points: [h.tip, h.left, h.right].map((p) => `${p.x},${p.y}`).join(' ') }
})
</script>

<template>
  <svg
    v-if="paint"
    class="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
    :viewBox="`0 0 ${size.w} ${size.h}`"
    preserveAspectRatio="none"
    fill="none"
    :stroke="paint.color"
    :stroke-width="paint.width"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <polyline v-if="op.type === 'draw'" :points="points" />
    <template v-else-if="op.type === 'shape' && box">
      <rect v-if="op.shape === 'rect'" :x="box.x" :y="box.y" :width="box.w" :height="box.h" stroke-linejoin="miter" />
      <ellipse v-else-if="op.shape === 'ellipse'" :cx="box.x + box.w / 2" :cy="box.y + box.h / 2" :rx="box.w / 2" :ry="box.h / 2" />
      <template v-else-if="head">
        <line :x1="head.from.x" :y1="head.from.y" :x2="head.base.x" :y2="head.base.y" />
        <polygon :points="head.points" :fill="paint.color" stroke="none" />
      </template>
    </template>
  </svg>
</template>
