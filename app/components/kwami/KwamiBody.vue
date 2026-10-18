<script setup lang="ts">
// The Kwami panel's body — a live blob from the npm `kwami` library on top, and one
// scroller of controls under it:
//
//   Presets  — the library's own shipped blob presets (RGB Pulse, Ocean Wave, …)
//   Skin     — the library's skin catalogue (radial, marble, chrome, hologram, …)
//   Colors   — the blob's three axis colors
//   Shape    — scale and per-axis spikes
//   Surface  — shininess, opacity, wireframe
//   Spin     — per-axis rotation speed
//
// THIS IS THE ONLY PLACE THAT LOADS `kwami` AT RUNTIME, and it does it behind a
// dynamic import inside onMounted. The library's entry does a bare `import "three"`,
// so a static import anywhere in the panel's reachable graph would pull three.js and
// livekit-client into the entry chunk (see the header of ~/kwami/blobConfig). The
// shell v-if's this body on the open flag, so the download, the WebGL context and
// the requestAnimationFrame loop all happen only once someone actually opens the
// panel — and all of them go away again when they close it.
//
// The persisted config is the single source of truth: every control writes to it,
// and ONE watcher pushes it at the renderer. The renderer is never read back.
import type { Avatar, AvatarBlobPreset } from 'kwami'
import { applyBlobConfig, blobConfigFromPreset, sanitizeBlobConfig, BLOB_LIMITS, type Limit } from '~/kwami/blobConfig'
import { startSoftwareBlob } from '~/kwami/softwareBlob'

const { t } = useI18n({ useScope: 'global' })
const { blobConfig, setBlob, patchBlob, resetBlob } = useKwamiPanel()

/** The panel's width transition (see PanelStack's PANEL_CLOSE_MS) plus a frame of slack. */
const PANEL_OPEN_MS = 280

/** Mesh segments per axis (library range 120–220, default 180). */
const BLOB_RESOLUTION = 120

const canvasEl = ref<HTMLCanvasElement | null>(null)
const status = ref<'loading' | 'ready' | 'failed'>('loading')
/** Set when WebGL cannot start and the CPU preview is drawing the canvas instead. */
let stopSoftware: (() => void) | null = null

/** Chrome with hardware acceleration off reports no WebGL2 at all (no software
 *  fallback). Probe a throwaway canvas — never the panel's, or a failed probe
 *  would pin a context to the element we still need for the 2D preview. */
function webgl2Available(): boolean {
  try {
    const probe = document.createElement('canvas')
    const gl = probe.getContext('webgl2')
    if (!gl) return false
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return true
  }
  catch {
    return false
  }
}

// shallowRef: these are library objects, and deep-reactive proxies over a three.js
// scene graph are both pointless and expensive.
const avatar = shallowRef<Avatar | null>(null)
const presets = shallowRef<AvatarBlobPreset[]>([])
const skins = shallowRef<{ label: string, value: string }[]>([])

/** Kept so Randomize can call the library's own randomizers rather than this panel
 *  inventing ranges the library already owns. */
const randomizers = shallowRef<{
  skin: () => string
  colors: () => { x: string, y: string, z: string }
  scale: () => number
  spikes: () => { x: number, y: number, z: number }
  rotation: () => { x: number, y: number, z: number }
  surface: () => { shininess: number, opacity: number, wireframe: boolean }
} | null>(null)

onMounted(async () => {
  try {
    const kwami = await import('kwami')
    presets.value = kwami.avatarBlobPresets
    skins.value = Object.entries(kwami.BLOB_SKIN_LABELS).map(([value, label]) => ({ value, label }))
    randomizers.value = {
      skin: kwami.randomBlobSkinType,
      colors: kwami.randomBlobColors,
      scale: kwami.randomBlobScale,
      spikes: () => kwami.randomBlobSpikes(false),
      rotation: () => kwami.randomBlobRotation(false),
      surface: kwami.randomBlobSurface
    }

    // No WebGL2: skip the library renderer entirely. Its constructor throws while
    // creating the context, and the CPU preview below is cheap enough to start
    // during the open animation.
    if (!webgl2Available()) {
      mountSoftwareBlob()
      return
    }

    // Let the panel finish sliding open first. Building the blob is ONE ~300ms main-thread
    // task (measured with test/perf: createBlobXyzGeometry 150ms + shader compile 80ms +
    // context creation), and started here it lands inside the open animation — the slide
    // freezes mid-way, which is what "the panel opens slowly" actually was. The controls
    // and the loading state are already on screen; the blob arrives a beat later instead.
    await new Promise<void>(resolve => setTimeout(resolve, PANEL_OPEN_MS))

    // The panel can be closed again while the chunk is in flight — the unmount hook
    // has already run by then, so creating a context here would leak one.
    if (!canvasEl.value) return

    avatar.value = new kwami.Avatar(canvasEl.value, {
      renderer: 'blob-xyz',
      // Transparent by default (the scene's renderer is always alpha:true), so the
      // blob sits straight on the panel's own background in either color mode.
      scene: { enableControls: true },
      // The library's default mesh is 180×180 segments (~33k vertices) — built once on open
      // AND re-displaced on the CPU every frame while the panel is up. The preview is ~300px
      // wide; 120 is the library's own minimum, still smooth, and 2.25× fewer vertices.
      blob: { resolution: BLOB_RESOLUTION }
    })
    // One code path for "make the blob look like the config": the constructor is
    // handed nothing but the renderer choice, and the watcher below does the rest.
    pushConfig()
    status.value = 'ready'
  }
  catch (error) {
    // A 503 on the chunk (dev server restart, stale deploy hash) or a context that
    // reported WebGL2 and then failed to build. The CPU preview still draws the
    // saved blob; only if that cannot start either do we leave the empty message.
    console.error('[kwami] renderer unavailable', error)
    mountSoftwareBlob()
  }
})

function mountSoftwareBlob() {
  const canvas = canvasEl.value
  if (!canvas) return
  try {
    stopSoftware?.()
    stopSoftware = startSoftwareBlob(canvas, () => blobConfig.value)
    status.value = 'ready'
  }
  catch (error) {
    console.error('[kwami] software blob unavailable', error)
    status.value = 'failed'
  }
}

onBeforeUnmount(() => {
  // Drops the rAF loop, the GL context, the geometry, every skin material and the
  // ResizeObserver (Avatar.dispose → BlobXyz.dispose → stopAnimation).
  stopSoftware?.()
  stopSoftware = null
  avatar.value?.dispose()
  avatar.value = null
})

function pushConfig() {
  const blob = avatar.value?.getBlob()
  if (blob) applyBlobConfig(blob, blobConfig.value)
}

watch(blobConfig, pushConfig, { deep: true })

// ---- controls ---------------------------------------------------------------

interface Knob { id: string, label: string, limit: Limit, get: () => number, set: (v: number) => void }

/** The three axes of a vector knob (spikes, rotation) as one row each. */
function axisKnobs(field: 'spikes' | 'rotation', limit: Limit): Knob[] {
  return (['x', 'y', 'z'] as const).map(axis => ({
    id: `${field}-${axis}`,
    label: axis.toUpperCase(),
    limit,
    get: () => blobConfig.value[field][axis],
    set: (v: number) => patchBlob({ [field]: { ...blobConfig.value[field], [axis]: v } })
  }))
}

const shapeKnobs = computed<Knob[]>(() => [
  {
    id: 'scale',
    label: t('kwami.scale'),
    limit: BLOB_LIMITS.scale,
    get: () => blobConfig.value.scale,
    set: (v: number) => patchBlob({ scale: v })
  },
  ...axisKnobs('spikes', BLOB_LIMITS.spikes)
])

const surfaceKnobs = computed<Knob[]>(() => [
  {
    id: 'shininess',
    label: t('kwami.shininess'),
    limit: BLOB_LIMITS.shininess,
    get: () => blobConfig.value.shininess,
    set: (v: number) => patchBlob({ shininess: v })
  },
  {
    id: 'opacity',
    label: t('kwami.opacity'),
    limit: BLOB_LIMITS.opacity,
    get: () => blobConfig.value.opacity,
    set: (v: number) => patchBlob({ opacity: v })
  }
])

const spinKnobs = computed<Knob[]>(() => axisKnobs('rotation', BLOB_LIMITS.rotation))

const COLOR_AXES = ['x', 'y', 'z'] as const

/** Decimals follow the knob's own step, so 0.001-step rotation doesn't read as "0". */
function formatKnob(value: number, step: number): string {
  const decimals = step < 0.01 ? 3 : step < 0.1 ? 2 : step < 1 ? 1 : 0
  return value.toFixed(decimals)
}

function onSlider(knob: Knob, value: number | number[] | undefined) {
  if (typeof value === 'number') knob.set(value)
}

function setColor(axis: 'x' | 'y' | 'z', value: string) {
  patchBlob({ colors: { ...blobConfig.value.colors, [axis]: value } })
}

function randomize() {
  const r = randomizers.value
  if (!r) return
  const surface = r.surface()
  setBlob({
    skin: r.skin(),
    colors: r.colors(),
    scale: r.scale(),
    spikes: r.spikes(),
    rotation: r.rotation(),
    shininess: surface.shininess,
    opacity: surface.opacity,
    wireframe: surface.wireframe
  })
}

/** Highlights the preset whose flattened form matches the live config, so the grid
 *  still reads as "this is the one you are on" after a reload. */
const activePresetId = computed(() => {
  const current = JSON.stringify(sanitizeBlobConfig(blobConfig.value))
  return presets.value.find(p => JSON.stringify(blobConfigFromPreset(p)) === current)?.id ?? null
})

function presetSwatch(preset: AvatarBlobPreset): string {
  const c = blobConfigFromPreset(preset).colors
  return `linear-gradient(135deg, ${c.x} 0%, ${c.y} 50%, ${c.z} 100%)`
}
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-col">
    <!-- Stage. Fixed height, outside the scroller, so the blob stays in view while
         you drag a slider two sections down. -->
    <div class="relative h-56 shrink-0 border-b border-default">
      <canvas ref="canvasEl" class="block size-full" :class="status === 'ready' ? '' : 'invisible'" />

      <div
        v-if="status !== 'ready'"
        class="absolute inset-0 flex items-center justify-center px-6 text-center text-xs text-muted"
      >
        <span v-if="status === 'loading'" class="flex items-center gap-2">
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
          {{ t('kwami.loading') }}
        </span>
        <span v-else>{{ t('kwami.failed') }}</span>
      </div>

      <!-- Stage actions, over the canvas so they don't cost a row of the scroller. -->
      <div class="absolute right-2 top-2 flex items-center gap-1">
        <UButton
          icon="i-lucide-dices"
          color="neutral"
          variant="soft"
          size="xs"
          square
          :disabled="!randomizers"
          :aria-label="t('kwami.randomize')"
          :title="t('kwami.randomize')"
          @click="randomize()"
        />
        <UButton
          icon="i-lucide-rotate-ccw"
          color="neutral"
          variant="soft"
          size="xs"
          square
          :aria-label="t('kwami.reset')"
          :title="t('kwami.reset')"
          @click="resetBlob()"
        />
      </div>
    </div>

    <div class="flex min-h-0 min-w-0 flex-col gap-4 overflow-x-hidden overflow-y-auto p-3">
      <!-- Presets -->
      <section class="flex flex-col gap-2">
        <span class="text-xs font-medium text-highlighted">{{ t('kwami.presets') }}</span>
        <div class="grid grid-cols-2 gap-1.5">
          <button
            v-for="preset in presets"
            :key="preset.id"
            type="button"
            class="flex items-center gap-2 rounded-md border px-2 py-1.5 text-left transition-colors"
            :class="activePresetId === preset.id
              ? 'border-primary bg-primary/10'
              : 'border-default hover:bg-elevated'"
            @click="setBlob(blobConfigFromPreset(preset))"
          >
            <span
              class="size-4 shrink-0 rounded-full ring-1 ring-inset ring-black/10"
              :style="{ background: presetSwatch(preset) }"
              aria-hidden="true"
            />
            <span class="truncate text-[11px] text-default">{{ preset.name }}</span>
          </button>
        </div>
      </section>

      <!-- Skin -->
      <section class="flex flex-col gap-2">
        <span class="text-xs font-medium text-highlighted">{{ t('kwami.skin') }}</span>
        <USelect
          :model-value="blobConfig.skin"
          :items="skins"
          value-key="value"
          size="xs"
          class="w-full"
          :disabled="!skins.length"
          @update:model-value="(v: string) => patchBlob({ skin: v as typeof blobConfig.skin })"
        />
      </section>

      <!-- Colors. Native <input type="color"> on purpose: three swatches do not
           need the theme editor's popover machinery, and this gets the OS picker. -->
      <section class="flex flex-col gap-2">
        <span class="text-xs font-medium text-highlighted">{{ t('kwami.colors') }}</span>
        <div class="flex items-center gap-2">
          <label
            v-for="axis in COLOR_AXES"
            :key="axis"
            class="flex flex-1 items-center gap-1.5 rounded-md border border-default px-2 py-1"
          >
            <input
              :value="blobConfig.colors[axis]"
              type="color"
              class="size-5 shrink-0 cursor-pointer rounded border-0 bg-transparent p-0"
              :aria-label="t('kwami.colorAxis', { axis: axis.toUpperCase() })"
              @input="setColor(axis, ($event.target as HTMLInputElement).value)"
            >
            <span class="text-[10px] uppercase tabular-nums text-muted">{{ axis }}</span>
          </label>
        </div>
      </section>

      <!-- Shape / Surface / Spin: same row shape, so one block draws all three. -->
      <section
        v-for="group in [
          { key: 'shape', title: t('kwami.shape'), knobs: shapeKnobs },
          { key: 'surface', title: t('kwami.surface'), knobs: surfaceKnobs },
          { key: 'spin', title: t('kwami.spin'), knobs: spinKnobs }
        ]"
        :key="group.key"
        class="flex flex-col gap-2"
      >
        <span class="text-xs font-medium text-highlighted">{{ group.title }}</span>

        <div v-for="knob in group.knobs" :key="knob.id" class="flex items-center gap-2">
          <span class="w-16 shrink-0 truncate text-[11px] text-muted">{{ knob.label }}</span>
          <USlider
            :model-value="knob.get()"
            :min="knob.limit.min"
            :max="knob.limit.max"
            :step="knob.limit.step"
            size="xs"
            class="min-w-0 flex-1"
            :aria-label="knob.label"
            @update:model-value="(v: number | number[] | undefined) => onSlider(knob, v)"
          />
          <span class="w-10 shrink-0 text-right text-[11px] tabular-nums text-muted">
            {{ formatKnob(knob.get(), knob.limit.step) }}
          </span>
        </div>

        <label v-if="group.key === 'surface'" class="flex items-center justify-between gap-2">
          <span class="text-[11px] text-muted">{{ t('kwami.wireframe') }}</span>
          <USwitch
            :model-value="blobConfig.wireframe"
            size="xs"
            @update:model-value="(v: boolean) => patchBlob({ wireframe: v })"
          />
        </label>
      </section>
    </div>
  </div>
</template>
