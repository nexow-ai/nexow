<script setup lang="ts">
// Prompt input with rotating placeholders and a "vanish" submit: on send, the typed
// text dissolves into particles that blow away right-to-left.
//
// How the vanish works: we paint a pixel-identical copy of the live text onto a canvas
// laid exactly over the field (same font, colour, padding, line-height, scroll offset),
// hide the real text, then shred that copy. The copy has to match the real thing
// exactly — any drift in font or position shows up as a visible jump at submit.
import { computed, onBeforeUnmount, ref, watch } from 'vue'

interface Particle {
  x: number
  y: number
  r: number
  color: string
}

const props = withDefaults(
  defineProps<{
    placeholders: string[]
    modelValue: string
    disabled?: boolean
    multiline?: boolean
    rows?: number
  }>(),
  { disabled: false, multiline: false, rows: 1 }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  change: [event: Event]
  vanish: [text: string]
}>()

const currentPlaceholder = ref(0)
const animating = ref(false)
const inputRef = ref<HTMLInputElement | HTMLTextAreaElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const particles = ref<Particle[]>([])

let rotation: ReturnType<typeof setInterval> | null = null
let dpr = 1

function startRotation() {
  stopRotation()
  if (props.placeholders.length <= 1) return
  rotation = setInterval(() => {
    currentPlaceholder.value = (currentPlaceholder.value + 1) % props.placeholders.length
  }, 3000)
}

function stopRotation() {
  if (rotation) clearInterval(rotation)
  rotation = null
}

/**
 * ONE authority over whether the placeholder rotates: is this composer actually on
 * screen?
 *
 * This component is mounted in FIVE always-mounted panels (Copilot, Community compose,
 * the two Bots composers, the Agents run chat). A closed side panel stays MOUNTED at
 * `width: 0` (see ui/PanelStack), so each one sat there running a 3s timer and a Vue
 * re-render forever, for text clipped to nothing. `content-visibility` on the dormant
 * panel makes the PAINT free but cannot touch a JS timer — this is what stops the timer.
 *
 * Deliberately a single predicate rather than the three entry points this used to have
 * (mount, tab visibility, a placeholders prop change), because each of the other two
 * restarted the timer unconditionally and so re-armed it permanently behind a closed
 * panel:
 *   * the old `visibilitychange` handler restarted on every tab return — one alt-tab
 *     round trip undid the gate, and nothing re-stopped it because `onScreen` had not
 *     CHANGED. It was also redundant: useInViewport already ANDs document visibility
 *     into its answer, so it is a strictly worse copy of half of this.
 *   * the placeholders watch restarted on every prop change, and BotChat passes
 *     `:placeholders="busy ? [] : placeholders"` — which flips every time a background
 *     bot goes busy or idle, precisely while its panel is closed.
 */
const rootEl = ref<HTMLElement | null>(null)
const onScreen = useInViewport(rootEl)
watch(onScreen, (visible) => {
  if (visible) startRotation()
  else stopRotation()
}, { immediate: true })

onBeforeUnmount(stopRotation)

// A new set of placeholders restarts the cycle from the top — but only if anyone is
// looking. Resetting the index is free and keeps the next open showing the first one.
watch(
  () => props.placeholders,
  () => {
    currentPlaceholder.value = 0
    if (onScreen.value) startRotation()
    else stopRotation()
  }
)

// Split the value the same way the textarea does: hard newlines, then soft-wrap on the
// content width. Single-line inputs never wrap.
function layoutLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  if (!props.multiline) return [text]

  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    let line = ''
    for (const word of paragraph.split(/(\s+)/)) {
      const next = line + word
      if (line && ctx.measureText(next).width > maxWidth) {
        lines.push(line)
        line = word.trimStart()
      } else {
        line = next
      }
    }
    lines.push(line)
  }
  return lines
}

// Paint the current text onto the canvas and harvest every lit pixel as a particle.
function draw() {
  const input = inputRef.value
  const canvas = canvasRef.value
  if (!input || !canvas) return

  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return

  dpr = Math.min(window.devicePixelRatio || 1, 2)
  const width = input.offsetWidth
  const height = input.offsetHeight
  if (!width || !height) return

  // Lay the canvas exactly over the field.
  canvas.style.left = `${input.offsetLeft}px`
  canvas.style.top = `${input.offsetTop}px`
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`
  canvas.width = Math.floor(width * dpr)
  canvas.height = Math.floor(height * dpr)

  const cs = getComputedStyle(input)
  const fontSize = parseFloat(cs.fontSize) || 16
  const lineHeight = parseFloat(cs.lineHeight) || fontSize * 1.4
  const padLeft = parseFloat(cs.paddingLeft) || 0
  const padRight = parseFloat(cs.paddingRight) || 0
  const padTop = parseFloat(cs.paddingTop) || 0

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)
  ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${fontSize}px ${cs.fontFamily}`
  if ('letterSpacing' in ctx) ctx.letterSpacing = cs.letterSpacing
  ctx.fillStyle = cs.color
  ctx.textBaseline = 'middle'

  const lines = layoutLines(ctx, props.modelValue, Math.max(1, width - padLeft - padRight))
  const x = padLeft - input.scrollLeft
  for (const [i, line] of lines.entries()) {
    const y = props.multiline
      ? padTop + lineHeight * (i + 0.5) - input.scrollTop
      : height / 2
    ctx.fillText(line, x, y)
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0)

  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const next: Particle[] = []
  for (let y = 0; y < canvas.height; y++) {
    const row = y * canvas.width * 4
    for (let x = 0; x < canvas.width; x++) {
      const i = row + x * 4
      const alpha = data[i + 3]!
      if (alpha > 0) {
        next.push({ x, y, r: dpr, color: `rgba(${data[i]},${data[i + 1]},${data[i + 2]},${alpha / 255})` })
      }
    }
  }
  particles.value = next
}

function clearCanvas() {
  const canvas = canvasRef.value
  const ctx = canvas?.getContext('2d')
  if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height)
  particles.value = []
}

// Sweep a vertical "erase line" leftwards; everything to its right jitters and shrinks.
// Pixels left of the line stay as the originally painted text, so the copy reads as the
// real text right up until the wavefront reaches it.
function animate(start: number) {
  const canvas = canvasRef.value
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx) return finish()

  const step = Math.max(4, Math.round(8 * dpr))

  const frame = (pos: number) => {
    requestAnimationFrame(() => {
      const next: Particle[] = []
      for (const p of particles.value) {
        if (p.x < pos) {
          next.push(p)
          continue
        }
        if (p.r <= 0) continue
        p.x += Math.random() > 0.5 ? 1 : -1
        p.y += Math.random() > 0.5 ? 1 : -1
        p.r -= 0.05 * dpr * Math.random()
        next.push(p)
      }
      particles.value = next

      ctx.clearRect(pos, 0, canvas.width, canvas.height)
      for (const p of next) {
        if (p.x > pos) {
          ctx.fillStyle = p.color
          ctx.fillRect(p.x, p.y, p.r, p.r)
        }
      }

      if (next.length) frame(pos - step)
      else finish()
    })
  }

  frame(start)
}

function finish() {
  clearCanvas()
  animating.value = false
  if (props.modelValue) emit('update:modelValue', '')
}

function vanishAndSubmit() {
  const text = props.modelValue
  if (!text.trim() || animating.value || props.disabled) return

  // Submit first — the parent reads the value (or the emitted text) synchronously, and
  // the send shouldn't wait on ~a second of animation.
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  if (reduced) {
    emit('vanish', text)
    if (props.modelValue) emit('update:modelValue', '')
    return
  }

  draw()
  animating.value = true
  emit('vanish', text)

  const maxX = particles.value.reduce((max, p) => (p.x > max ? p.x : max), 0)
  if (maxX) animate(maxX)
  else finish()
}

function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Enter' || e.isComposing) return
  // Single line: Enter sends. Multiline: Enter is a newline, Cmd/Ctrl+Enter sends.
  const send = props.multiline ? e.metaKey || e.ctrlKey : !e.shiftKey
  if (!send) return
  e.preventDefault()
  vanishAndSubmit()
}

function onInput(e: Event) {
  const target = e.target as HTMLInputElement | HTMLTextAreaElement
  emit('update:modelValue', target.value)
  emit('change', e)
}

// An inline style beats every utility class, so the real text is guaranteed to be hidden
// while its painted copy is on screen: a `text-transparent` class only wins over the
// field's own colour class if Tailwind happens to order it last.
const hideText = computed(() =>
  animating.value && props.modelValue
    ? { color: 'transparent', caretColor: 'transparent' }
    : undefined
)

defineExpose({
  vanishAndSubmit,
  focus: () => inputRef.value?.focus(),
  getValue: () => props.modelValue,
  clear: () => emit('update:modelValue', '')
})
</script>

<template>
  <div ref="rootEl" class="relative w-full" :class="multiline ? 'flex min-h-0 flex-1 flex-col' : ''">
    <!-- The painted copy of the text, laid exactly over the field. Sits above the real
         field so particles aren't clipped by it; pointer-events-none keeps it inert. -->
    <canvas
      ref="canvasRef"
      class="pointer-events-none absolute z-20"
      :class="animating ? 'opacity-100' : 'opacity-0'"
      aria-hidden="true"
    />

    <input
      v-if="!multiline"
      ref="inputRef"
      type="text"
      :value="modelValue"
      :disabled="disabled"
      class="relative z-10 h-10 w-full rounded-lg border border-default bg-default/60 px-3 text-sm text-highlighted transition focus:border-primary/60 focus:outline-none disabled:opacity-60"
      :style="hideText"
      @input="onInput"
      @keydown="onKeydown"
    >

    <textarea
      v-else
      ref="inputRef"
      :value="modelValue"
      :disabled="disabled"
      :rows="rows"
      class="relative z-10 block min-h-0 w-full flex-1 resize-none rounded-lg border border-default bg-default/60 p-3 text-sm text-highlighted transition focus:border-primary/60 focus:outline-none disabled:opacity-60"
      :style="hideText"
      @input="onInput"
      @keydown="onKeydown"
    />

    <!-- Rotating placeholder. Hidden while the copy is dissolving so it can't flash in
         behind the particles, and while the host passes no tips (e.g. mid-build). -->
    <div
      v-if="!modelValue && !animating && placeholders.length"
      class="pointer-events-none absolute inset-0 z-10 flex overflow-hidden"
      :class="multiline ? 'items-start p-3' : 'items-center px-3'"
    >
      <Transition name="placeholder" mode="out-in">
        <p :key="currentPlaceholder" class="truncate text-sm text-dimmed">
          {{ placeholders[currentPlaceholder] }}
        </p>
      </Transition>
    </div>
  </div>
</template>

<style scoped>
.placeholder-enter-active,
.placeholder-leave-active {
  transition: opacity 0.3s linear, transform 0.3s linear;
}

.placeholder-enter-from {
  opacity: 0;
  transform: translateY(5px);
}

.placeholder-leave-to {
  opacity: 0;
  transform: translateY(-15px);
}

@media (prefers-reduced-motion: reduce) {
  .placeholder-enter-active,
  .placeholder-leave-active {
    transition: none;
  }
}
</style>
