<script setup lang="ts">
// The Kwami panel's body — a live blob from the npm `kwami` library on a dark stage,
// and one scroller of controls under it, laid out like kwami-app's avatar panel:
//
//   Presets     — the library's own shipped blob presets (RGB Pulse, Ocean Wave, …)
//   Skin        — the library's skin catalogue (radial, marble, chrome, hologram, …)
//   Colors      — the blob's three axis colors
//   Shape       — size and mesh detail
//   Spikes      — noise frequency per axis (how many lobes)
//   Depth       — noise amplitude per axis (how far they push)
//   Flow        — noise speed per axis
//   Spin        — rotation speed per axis
//   Pose        — starting orientation
//   Surface     — shine, glow, opacity, breathing, wireframe
//
// The vector sections carry kwami-app's two header tools: a link that moves X, Y and
// Z together, and a die that re-rolls just that section from the library's own
// randomizers. The stage carries voice mode (see toggleListening): the blob moves
// with your voice through the mic, on a button or a double-click.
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
// and watchers push it at the renderer — one for the cheap setters, and one each for
// the two fields that must only be applied when THEY change (resolution rebuilds the
// mesh, orientation resets the pose the spin has carried it to). The renderer is
// never read back.
import type { Avatar, AvatarBlobPreset, BlobSkinType } from 'kwami'
import {
  applyBlobConfig, applyBlobOrientation, blobConfigFromPreset, fittedBlobScale, sanitizeBlobConfig,
  BLOB_LIMITS, type KwamiBlobConfig, type Limit, type Vec3
} from '~/kwami/blobConfig'
import { startSoftwareBlob } from '~/kwami/softwareBlob'

/** Maximized: kwami-app's own layout — the blob as the hero, the settings in a
 *  column beside it — instead of a short stage over slider rows a screen wide. */
defineProps<{ expanded?: boolean }>()

const { t } = useI18n({ useScope: 'global' })
const { blobConfig, setBlob, patchBlob, resetBlob } = useKwamiPanel()

/** The panel's width transition (see PanelStack's PANEL_CLOSE_MS) plus a frame of slack. */
const PANEL_OPEN_MS = 280

/** A Detail drag would otherwise rebuild the mesh (~150ms) on every tick of the slider. */
const RESOLUTION_SETTLE_MS = 200

const stageEl = ref<HTMLElement | null>(null)
const canvasEl = ref<HTMLCanvasElement | null>(null)
const status = ref<'loading' | 'ready' | 'failed'>('loading')
/** Set when WebGL cannot start and the CPU preview is drawing the canvas instead. */
let stopSoftware: (() => void) | null = null
let resolutionTimer: ReturnType<typeof setTimeout> | null = null
let stageObserver: ResizeObserver | null = null
/** Last measured stage, in CSS px — what the blob's drawn scale is fitted to. */
const stage = { width: 0, height: 0 }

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

/** Kept so the dice can call the library's own randomizers rather than this panel
 *  inventing ranges the library already owns. */
const randomizers = shallowRef<{
  skin: () => BlobSkinType
  colors: () => { x: string, y: string, z: string }
  scale: () => number
  spikes: () => Vec3
  amplitude: () => Vec3
  time: () => Vec3
  rotation: () => Vec3
  orientation: () => Vec3
  breathing: () => number
  surface: () => { shininess: number, lightIntensity: number, opacity: number, wireframe: boolean }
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
      amplitude: () => kwami.randomBlobAmplitude(false),
      time: () => kwami.randomBlobTime(false),
      rotation: () => kwami.randomBlobRotation(false),
      orientation: () => kwami.randomBlobVector3Degrees(false),
      breathing: kwami.randomBlobBreathing,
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
      // blob sits straight on the stage's own backdrop.
      scene: { enableControls: true },
      // The mesh is built once here, at the saved detail; later changes go through
      // the resolution watcher below.
      blob: { resolution: blobConfig.value.resolution }
    })
    // One code path for "make the blob look like the config": the constructor is
    // handed nothing but the renderer choice and the mesh size, and the watchers
    // below do the rest.
    pushConfig()
    pushOrientation()
    watchStage()
    // The library's own double-click starts its mic listener (and the damped
    // listening shape) behind our back, with nothing on screen to say so; route it
    // through the same toggle as the button.
    const blob = avatar.value.getBlob()
    if (blob) blob.onDoubleClick = toggleListening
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

/**
 * Keep the GL scene the size of the STAGE, not of the canvas.
 *
 * The library's own ResizeObserver watches the canvas — but its resize goes through
 * three's `renderer.setSize`, which writes a fixed pixel width and height onto that
 * same canvas. From then on the canvas no longer follows its container: drag the
 * panel narrower and the blob sits off-centre in a clipped canvas; maximize it and
 * the blob stays postage-stamp sized in one corner. kwami-app hits the same thing
 * and observes the canvas's parent instead (App.vue); so does this.
 */
function watchStage() {
  const el = stageEl.value
  if (!el || typeof ResizeObserver === 'undefined') return
  stageObserver?.disconnect()
  stageObserver = new ResizeObserver(() => {
    const a = avatar.value
    const { clientWidth: width, clientHeight: height } = el
    if (!a || width <= 0 || height <= 0) return
    stage.width = width
    stage.height = height
    a.getScene().resize(width, height)
    // The blob's screen-space anchor is computed from the canvas size.
    a.getBlob()?.position.refresh()
    // A new stage shape can change how big the blob may be drawn.
    pushConfig()
  })
  stageObserver.observe(el)
}

onBeforeUnmount(() => {
  // Drops the rAF loop, the GL context, the geometry, every skin material and the
  // library's ResizeObserver (Avatar.dispose → BlobXyz.dispose → stopAnimation).
  stageObserver?.disconnect()
  stageObserver = null
  // The library stops only the streams it opened; this one is ours.
  releaseMic()
  if (resolutionTimer) clearTimeout(resolutionTimer)
  stopSoftware?.()
  stopSoftware = null
  avatar.value?.dispose()
  avatar.value = null
})

function pushConfig() {
  const blob = avatar.value?.getBlob()
  if (!blob) return
  const config = blobConfig.value
  applyBlobConfig(blob, { ...config, scale: fittedBlobScale(config.scale, stage.width, stage.height) })
}

function pushOrientation() {
  const mesh = avatar.value?.getBlob()?.getMesh()
  if (mesh) applyBlobOrientation(mesh, blobConfig.value.orientation)
}

// ---- voice -------------------------------------------------------------------

/**
 * Voice mode: the mic feeds the analyser the displacement already reads, so the blob
 * bristles with what you say — what makes kwami-app's companion feel alive. Nothing
 * is recorded or sent anywhere.
 *
 * NOT the library's `blob.startListening()`, on purpose. That also flips the blob
 * into its "listening" shape, which pulls the idle motion inward and lets sound
 * through at 0.4× — measured against speech-level input, the surface moved LESS
 * than at rest (spread 0.056 → 0.045), the opposite of what the button promises.
 * Wiring the stream in directly keeps the speaking shape: 0.056 → 0.074, peaks 0.083.
 *
 * And the stream is ours rather than KwamiAudio.startMicrophoneListening's, so it can
 * always be stopped: that helper leaves the tracks live if connecting fails, which is
 * exactly what happens when the panel closes during the permission prompt.
 */
const listening = ref(false)
const micBusy = ref(false)
const micFailed = ref(false)
let micStream: MediaStream | null = null

function releaseMic() {
  micStream?.getTracks().forEach(track => track.stop())
  micStream = null
  listening.value = false
}

async function toggleListening() {
  const a = avatar.value
  if (!a || micBusy.value) return
  if (listening.value) {
    a.getAudio().disconnectMediaStream()
    releaseMic()
    return
  }
  micBusy.value = true
  micFailed.value = false
  let stream: MediaStream | null = null
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    })
    // Closed while the permission prompt was up: nothing left to feed.
    if (avatar.value !== a) {
      stream.getTracks().forEach(track => track.stop())
      return
    }
    await a.getAudio().connectMediaStream(stream)
    micStream = stream
    listening.value = true
    // Unplugged, or the permission revoked mid-session: show it as off.
    stream.getAudioTracks()[0]?.addEventListener('ended', () => {
      if (micStream === stream) releaseMic()
    })
  }
  catch (error) {
    // Denied, no input device, or the device is busy.
    stream?.getTracks().forEach(track => track.stop())
    console.warn('[kwami] microphone unavailable', error)
    micFailed.value = true
  }
  finally {
    micBusy.value = false
  }
}

watch(blobConfig, pushConfig, { deep: true })

watch(
  () => { const o = blobConfig.value.orientation; return `${o.x},${o.y},${o.z}` },
  pushOrientation
)

watch(() => blobConfig.value.resolution, (resolution) => {
  if (resolutionTimer) clearTimeout(resolutionTimer)
  resolutionTimer = setTimeout(() => {
    resolutionTimer = null
    avatar.value?.getBlob()?.setResolution(resolution)
  }, RESOLUTION_SETTLE_MS)
})

// ---- stage -------------------------------------------------------------------

/** kwami-app's scene: a near-black radial ground with two soft orbs — here tinted
 *  with the blob's own X and Z colors, so the light around it reads as its glow. */
const stageBackground = computed(() => {
  const { x, z } = blobConfig.value.colors
  return [
    `radial-gradient(55% 50% at 26% 24%, ${x}2e, transparent 70%)`,
    `radial-gradient(50% 48% at 76% 74%, ${z}33, transparent 70%)`,
    'radial-gradient(120% 100% at 50% 45%, #0e0e18 0%, #07070b 55%, #000 100%)'
  ].join(', ')
})

// ---- controls ---------------------------------------------------------------

interface Knob {
  id: string
  label: string
  limit: Limit
  unit?: string
  get: () => number
  set: (v: number) => void
}

type VectorField = 'spikes' | 'amplitude' | 'time' | 'rotation' | 'orientation'
type ScalarField = 'scale' | 'resolution' | 'shininess' | 'lightIntensity' | 'opacity' | 'breathing'

interface Section {
  key: string
  title: string
  description?: string
  knobs: Knob[]
  /** Vector sections get the link toggle. */
  vector?: VectorField
  roll?: () => void
}

/** Per-section "move X, Y and Z together". Panel-local on purpose: it is a way of
 *  dragging, not part of how the blob looks, so it neither persists nor syncs. */
const linked = reactive<Record<VectorField, boolean>>({
  spikes: false,
  amplitude: false,
  time: false,
  rotation: false,
  orientation: false
})

function scalarKnob(field: ScalarField, label: string): Knob {
  return {
    id: field,
    label,
    limit: BLOB_LIMITS[field],
    get: () => blobConfig.value[field],
    set: (v: number) => patchBlob({ [field]: v })
  }
}

/** The three axes of a vector knob as one row each. */
function axisKnobs(field: VectorField, unit?: string): Knob[] {
  return (['x', 'y', 'z'] as const).map(axis => ({
    id: `${field}-${axis}`,
    label: axis.toUpperCase(),
    limit: BLOB_LIMITS[field],
    unit,
    get: () => blobConfig.value[field][axis],
    set: (v: number) => patchBlob({
      [field]: linked[field] ? { x: v, y: v, z: v } : { ...blobConfig.value[field], [axis]: v }
    })
  }))
}

/** Re-roll one section from the library's randomizers; a no-op until it has loaded. */
function roll(make: (r: NonNullable<typeof randomizers.value>) => Partial<KwamiBlobConfig>) {
  return () => {
    const r = randomizers.value
    if (r) patchBlob(make(r))
  }
}

const rollSkin = roll(r => ({ skin: r.skin() }))
const rollColors = roll(r => ({ colors: r.colors() }))

const sections = computed<Section[]>(() => [
  {
    key: 'shape',
    title: t('kwami.shape'),
    knobs: [scalarKnob('scale', t('kwami.scale')), scalarKnob('resolution', t('kwami.detail'))],
    roll: roll(r => ({ scale: r.scale() }))
  },
  {
    key: 'spikes',
    title: t('kwami.spikes'),
    description: t('kwami.spikesDesc'),
    knobs: axisKnobs('spikes'),
    vector: 'spikes',
    roll: roll(r => ({ spikes: r.spikes() }))
  },
  {
    key: 'amplitude',
    title: t('kwami.amplitude'),
    description: t('kwami.amplitudeDesc'),
    knobs: axisKnobs('amplitude'),
    vector: 'amplitude',
    roll: roll(r => ({ amplitude: r.amplitude() }))
  },
  {
    key: 'flow',
    title: t('kwami.flow'),
    description: t('kwami.flowDesc'),
    knobs: axisKnobs('time'),
    vector: 'time',
    roll: roll(r => ({ time: r.time() }))
  },
  {
    key: 'spin',
    title: t('kwami.spin'),
    description: t('kwami.spinDesc'),
    knobs: axisKnobs('rotation'),
    vector: 'rotation',
    roll: roll(r => ({ rotation: r.rotation() }))
  },
  {
    key: 'orientation',
    title: t('kwami.orientation'),
    description: t('kwami.orientationDesc'),
    knobs: axisKnobs('orientation', '°'),
    vector: 'orientation',
    roll: roll(r => ({ orientation: r.orientation() }))
  },
  {
    key: 'surface',
    title: t('kwami.surface'),
    knobs: [
      scalarKnob('shininess', t('kwami.shininess')),
      scalarKnob('lightIntensity', t('kwami.glow')),
      scalarKnob('opacity', t('kwami.opacity')),
      scalarKnob('breathing', t('kwami.breathing'))
    ],
    roll: roll((r) => {
      const s = r.surface()
      return {
        shininess: s.shininess,
        lightIntensity: s.lightIntensity,
        opacity: s.opacity,
        wireframe: s.wireframe,
        breathing: r.breathing()
      }
    })
  }
])

const COLOR_AXES = ['x', 'y', 'z'] as const

/** Decimals follow the knob's own step, so 0.001-step rotation doesn't read as "0". */
function formatKnob(knob: Knob): string {
  const { step } = knob.limit
  const decimals = step < 0.01 ? 3 : step < 0.1 ? 2 : step < 1 ? 1 : 0
  return knob.get().toFixed(decimals) + (knob.unit ?? '')
}

function onSlider(knob: Knob, value: number | number[] | undefined) {
  if (typeof value === 'number') knob.set(value)
}

function setColor(axis: 'x' | 'y' | 'z', value: string) {
  patchBlob({ colors: { ...blobConfig.value.colors, [axis]: value } })
}

/** Everything but the size and the mesh detail — kwami-app's randomizeBlobState
 *  leaves the size alone too, and a new detail would rebuild the mesh on every roll. */
function randomize() {
  const r = randomizers.value
  if (!r) return
  const surface = r.surface()
  setBlob({
    ...blobConfig.value,
    skin: r.skin(),
    colors: r.colors(),
    spikes: r.spikes(),
    amplitude: r.amplitude(),
    time: r.time(),
    rotation: r.rotation(),
    orientation: r.orientation(),
    breathing: r.breathing(),
    shininess: surface.shininess,
    lightIntensity: surface.lightIntensity,
    opacity: surface.opacity,
    wireframe: surface.wireframe
  })
}

/** Highlights the preset whose config matches the live one, so the grid still
 *  reads as "this is the one you are on" after a reload. */
const activePresetId = computed(() => {
  const current = JSON.stringify(sanitizeBlobConfig(blobConfig.value))
  return presets.value.find(p => JSON.stringify(blobConfigFromPreset(p)) === current)?.id ?? null
})

/** A tiny lit sphere in the preset's colors. */
function presetSwatch(preset: AvatarBlobPreset): string {
  const c = preset.blob.skin?.colors ?? blobConfig.value.colors
  return `radial-gradient(circle at 32% 28%, rgb(255 255 255 / 0.55), transparent 45%), `
    + `linear-gradient(135deg, ${c.x} 0%, ${c.y} 50%, ${c.z} 100%)`
}
</script>

<template>
  <div class="flex min-h-0 min-w-0" :class="expanded ? 'flex-row' : 'flex-col'">
    <!-- Stage. Outside the scroller, so the blob stays in view while you drag a
         slider four sections down: a share of the column's height in the side
         panel, everything left of the settings when maximized. Dark in both color
         modes (it is a 3D viewport, like kwami-app's scene) — the `dark` class
         scopes Nuxt UI's tokens so the buttons and text on it match. -->
    <div
      ref="stageEl"
      class="dark relative overflow-hidden"
      :class="expanded ? 'h-full min-w-0 flex-1' : 'shrink-0 border-b border-default'"
      :style="{ height: expanded ? undefined : 'clamp(15rem, 46%, 36rem)', background: stageBackground }"
    >
      <canvas
        ref="canvasEl"
        class="block size-full cursor-pointer"
        :class="status === 'ready' ? '' : 'invisible'"
      />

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
        <!-- Only with the GL renderer: the CPU preview has no audio path. -->
        <UButton
          v-if="avatar"
          icon="i-lucide-mic"
          :color="listening ? 'primary' : 'neutral'"
          :variant="listening ? 'solid' : 'soft'"
          size="xs"
          square
          :loading="micBusy"
          :aria-pressed="listening"
          :aria-label="listening ? t('kwami.micStop') : t('kwami.micStart')"
          :title="listening ? t('kwami.micStop') : t('kwami.micStart')"
          @click="toggleListening()"
        />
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

      <p
        v-if="status === 'ready'"
        class="pointer-events-none absolute inset-x-0 bottom-2 flex items-center justify-center gap-1.5 px-3 text-center text-[10px]"
        :class="listening ? 'text-highlighted' : micFailed ? 'text-error' : 'text-dimmed'"
        role="status"
      >
        <span v-if="listening" class="size-1.5 shrink-0 animate-pulse rounded-full bg-primary" aria-hidden="true" />
        {{ listening ? t('kwami.listening') : micFailed ? t('kwami.micFailed') : avatar ? t('kwami.stageHintVoice') : t('kwami.stageHint') }}
      </p>
    </div>

    <div
      class="flex min-h-0 min-w-0 flex-col gap-4 overflow-x-hidden overflow-y-auto p-3"
      :class="expanded ? 'w-88 shrink-0 border-l border-default' : ''"
    >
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
              class="size-5 shrink-0 rounded-full shadow-sm ring-1 ring-inset ring-black/10"
              :style="{ background: presetSwatch(preset) }"
              aria-hidden="true"
            />
            <span class="truncate text-[11px] text-default">{{ preset.name }}</span>
          </button>
        </div>
      </section>

      <!-- Skin -->
      <section class="flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-medium text-highlighted">{{ t('kwami.skin') }}</span>
          <UButton
            icon="i-lucide-dices"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :disabled="!randomizers"
            :aria-label="t('kwami.randomizeSection', { section: t('kwami.skin') })"
            :title="t('kwami.randomizeSection', { section: t('kwami.skin') })"
            @click="rollSkin()"
          />
        </div>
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
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-medium text-highlighted">{{ t('kwami.colors') }}</span>
          <UButton
            icon="i-lucide-dices"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :disabled="!randomizers"
            :aria-label="t('kwami.randomizeSection', { section: t('kwami.colors') })"
            :title="t('kwami.randomizeSection', { section: t('kwami.colors') })"
            @click="rollColors()"
          />
        </div>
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

      <!-- Every slider section has the same shape, so one block draws them all. -->
      <section v-for="group in sections" :key="group.key" class="flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-medium text-highlighted">{{ group.title }}</span>
          <div class="flex items-center gap-0.5">
            <UButton
              v-if="group.vector"
              :icon="linked[group.vector] ? 'i-lucide-link' : 'i-lucide-unlink'"
              :color="linked[group.vector] ? 'primary' : 'neutral'"
              variant="ghost"
              size="xs"
              square
              :aria-pressed="linked[group.vector]"
              :aria-label="t('kwami.link')"
              :title="t('kwami.link')"
              @click="linked[group.vector] = !linked[group.vector]"
            />
            <UButton
              v-if="group.roll"
              icon="i-lucide-dices"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :disabled="!randomizers"
              :aria-label="t('kwami.randomizeSection', { section: group.title })"
              :title="t('kwami.randomizeSection', { section: group.title })"
              @click="group.roll()"
            />
          </div>
        </div>
        <p v-if="group.description" class="-mt-1.5 text-[10px] text-dimmed">
          {{ group.description }}
        </p>

        <div v-for="knob in group.knobs" :key="knob.id" class="flex items-center gap-2">
          <span class="w-16 shrink-0 truncate text-[11px] text-muted">{{ knob.label }}</span>
          <USlider
            :model-value="knob.get()"
            :min="knob.limit.min"
            :max="knob.limit.max"
            :step="knob.limit.step"
            size="xs"
            class="min-w-0 flex-1"
            :aria-label="group.vector ? `${group.title} ${knob.label}` : knob.label"
            @update:model-value="(v: number | number[] | undefined) => onSlider(knob, v)"
          />
          <span class="w-11 shrink-0 text-right text-[11px] tabular-nums text-muted">
            {{ formatKnob(knob) }}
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
