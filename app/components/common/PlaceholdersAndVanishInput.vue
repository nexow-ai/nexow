<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

interface ParticleData {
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
const newDataRef = ref<ParticleData[]>([])

// Placeholder rotation every 3 seconds
const intervalRef = ref<ReturnType<typeof setInterval> | null>(null)

const startAnimation = () => {
  intervalRef.value = setInterval(() => {
    currentPlaceholder.value = (currentPlaceholder.value + 1) % props.placeholders.length
  }, 3000)
}

const handleVisibilityChange = () => {
  if (document.visibilityState !== 'visible' && intervalRef.value) {
    clearInterval(intervalRef.value)
    intervalRef.value = null
  } else if (document.visibilityState === 'visible') {
    startAnimation()
  }
}

onMounted(() => {
  startAnimation()
  document.addEventListener('visibilitychange', handleVisibilityChange)
})

onBeforeUnmount(() => {
  if (intervalRef.value) clearInterval(intervalRef.value)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
})

watch(() => props.placeholders, () => {
  if (intervalRef.value) clearInterval(intervalRef.value)
  currentPlaceholder.value = 0
  startAnimation()
})

// Canvas vanish animation logic
const draw = () => {
  if (!inputRef.value || !canvasRef.value) return
  const canvas = canvasRef.value
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  canvas.width = 800
  canvas.height = 800
  ctx.clearRect(0, 0, 800, 800)

  const computedStyles = getComputedStyle(inputRef.value)
  const fontSize = parseFloat(computedStyles.getPropertyValue('font-size'))
  ctx.font = `${fontSize * 2}px ${computedStyles.fontFamily}`
  ctx.fillStyle = '#FFF'
  ctx.fillText(props.modelValue, 16, 40)

  const imageData = ctx.getImageData(0, 0, 800, 800)
  const pixelData = imageData.data
  const newData: Array<{ x: number; y: number; color: string }> = []

  for (let t = 0; t < 800; t++) {
    let i = 4 * t * 800
    for (let n = 0; n < 800; n++) {
      let e = i + 4 * n
      if (pixelData[e] !== 0 && pixelData[e + 1] !== 0 && pixelData[e + 2] !== 0) {
        newData.push({
          x: n,
          y: t,
          color: `rgba(${pixelData[e]}, ${pixelData[e + 1]}, ${pixelData[e + 2]}, ${pixelData[e + 3]})`
        })
      }
    }
  }

  newDataRef.value = newData.map(({ x, y, color }) => ({
    x,
    y,
    r: 1,
    color
  }))
}

watch(() => props.modelValue, () => {
  if (!animating.value) {
    draw()
  }
})

const animate = (start: number) => {
  const animateFrame = (pos: number = 0) => {
    requestAnimationFrame(() => {
      const newArr: ParticleData[] = []
      for (let i = 0; i < newDataRef.value.length; i++) {
        const current = newDataRef.value[i]
        if (!current) continue
        if (current.x < pos) {
          newArr.push(current)
        } else {
          if (current.r <= 0) {
            current.r = 0
            continue
          }
          current.x += Math.random() > 0.5 ? 1 : -1
          current.y += Math.random() > 0.5 ? 1 : -1
          current.r -= 0.05 * Math.random()
          newArr.push(current)
        }
      }
      newDataRef.value = newArr
      const canvas = canvasRef.value
      const ctx = canvas?.getContext('2d')
      if (ctx && canvas) {
        ctx.clearRect(pos, 0, 800, 800)
        newDataRef.value.forEach((t) => {
          const { x, y, r, color } = t
          if (x > pos) {
            ctx.beginPath()
            ctx.rect(x, y, r, r)
            ctx.fillStyle = color
            ctx.strokeStyle = color
            ctx.stroke()
          }
        })
      }
      if (newDataRef.value.length > 0) {
        animateFrame(pos - 8)
      } else {
        emit('vanish', props.modelValue)
        animating.value = false
      }
    })
  }
  animateFrame(start)
}

const vanishAndSubmit = () => {
  const value = props.modelValue.trim()
  if (!value || animating.value) return

  animating.value = true
  draw()

  if (value) {
    const maxX = newDataRef.value.reduce((prev, current) => (current.x > prev ? current.x : prev), 0)
    animate(maxX)
  } else {
    animating.value = false
  }
}

const handleKeyDown = (e: KeyboardEvent) => {
  if (e.key === 'Enter' && !e.shiftKey && !animating.value && !props.multiline) {
    e.preventDefault()
    vanishAndSubmit()
  } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !animating.value && props.multiline) {
    e.preventDefault()
    vanishAndSubmit()
  }
}

const handleInput = (e: Event) => {
  if (!animating.value) {
    const target = e.target as HTMLInputElement | HTMLTextAreaElement
    emit('update:modelValue', target.value)
    emit('change', e)
  }
}

defineExpose({
  vanishAndSubmit,
  focus: () => inputRef.value?.focus(),
  getValue: () => props.modelValue,
  clear: () => emit('update:modelValue', '')
})
</script>

<template>
  <div class="w-full relative">
    <!-- Single-line mode -->
    <template v-if="!multiline">
      <div class="relative bg-white dark:bg-zinc-800 h-12 rounded-full overflow-hidden shadow-[0px_2px_3px_-1px_rgba(0,0,0,0.1),_0px_1px_0px_0px_rgba(25,28,33,0.02),_0px_0px_0px_1px_rgba(25,28,33,0.08)] transition duration-200" :class="modelValue && 'bg-gray-50 dark:bg-zinc-700'">
        <canvas
          ref="canvasRef"
          :class="[
            'absolute pointer-events-none text-base transform scale-50 top-[20%] left-2 sm:left-8 origin-top-left filter invert dark:invert-0 pr-20',
            animating ? 'opacity-100' : 'opacity-0'
          ]"
        />
        <input
          ref="inputRef"
          type="text"
          :value="modelValue"
          :disabled="disabled"
          :class="[
            'w-full relative text-sm sm:text-base z-50 border-none dark:text-white bg-transparent text-black h-full rounded-full focus:outline-none focus:ring-0 pl-4 sm:pl-10 pr-4',
            animating && 'text-transparent dark:text-transparent'
          ]"
          @input="handleInput"
          @keydown="handleKeyDown"
        />

        <div class="absolute inset-0 flex items-center rounded-full pointer-events-none">
          <Transition name="placeholder" mode="out-in">
            <p
              v-if="!modelValue"
              :key="`placeholder-${currentPlaceholder}`"
              class="dark:text-zinc-500 text-sm sm:text-base font-normal text-neutral-500 pl-4 sm:pl-12 text-left w-[calc(100%-2rem)] truncate"
            >
              {{ placeholders[currentPlaceholder] }}
            </p>
          </Transition>
        </div>
      </div>
    </template>

    <!-- Multiline mode -->
    <template v-else>
      <div class="relative rounded-lg border border-default bg-white dark:bg-zinc-800 overflow-hidden focus-within:ring-1 focus-within:ring-primary/50">
        <canvas
          ref="canvasRef"
          :class="[
            'absolute inset-0 pointer-events-none transform scale-50 origin-top-left filter invert dark:invert-0',
            animating ? 'opacity-100' : 'opacity-0'
          ]"
        />
        <textarea
          ref="inputRef"
          :value="modelValue"
          :disabled="disabled"
          :rows="rows"
          :class="[
            'w-full resize-none bg-transparent text-sm dark:text-white text-black border-none focus:outline-none focus:ring-0 p-3 relative z-10',
            animating && 'text-transparent dark:text-transparent'
          ]"
          @input="handleInput"
          @keydown="handleKeyDown"
        />
        <div v-if="!modelValue" class="absolute inset-3 flex items-start pt-3 pointer-events-none">
          <Transition name="placeholder" mode="out-in">
            <p
              :key="`placeholder-${currentPlaceholder}`"
              class="dark:text-zinc-500 text-sm font-normal text-neutral-500 max-w-full whitespace-pre-wrap"
            >
              {{ placeholders[currentPlaceholder] }}
            </p>
          </Transition>
        </div>
      </div>
    </template>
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
</style>
