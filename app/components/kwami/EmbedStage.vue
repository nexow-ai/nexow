<script setup lang="ts">
// Kwami's avatar with nothing around it — the stage of /embed/kwami, which the mobile app
// shows in a WebView. The same library renderers as the panel (KwamiBody), driven by props
// instead of the account's settings and the voice session: the page has neither.
//
// Like KwamiBody, this loads `kwami` and `three` behind a dynamic import (a static import
// anywhere reachable would put three.js in the entry chunk — see ~/kwami/blobConfig), and
// falls back to the CPU blob when there is no WebGL2.
//
// The audio the avatar reacts to is the level the app sends (~/kwami/embedBridge): the
// library is handed a stand-in analyser, never a real AudioContext stream.
import type { Avatar } from 'kwami'
import { applyBlobConfigDiff, applyBlobOrientation, blobConfigFromPreset, fittedBlobScale, stagePixelRatio, turnByDrag, BLOB_CAMERA, DRAG_CLICK_SLOP_PX, type KwamiBlobConfig } from '~/kwami/blobConfig'
import { isKwamiRenderer, sceneBackgroundConfig, SCENE_GRADIENTS, type KwamiAvatarConfig, type KwamiRendererId } from '~/kwami/avatarConfig'
import { applyLookDiff, blackHolePose, type Look, type LookRendererId } from '~/kwami/looks'
import { startSoftwareBlob } from '~/kwami/softwareBlob'
import { displacementCap, throttleDisplacement } from '~/kwami/displacementThrottle'
import { bandLevels } from '~/kwami/voice/bandLevels'
import { createLevelFollower, embedPresets, installLevelAnalyser, type EmbedPreset } from '~/kwami/embedBridge'
import type { AvatarVoiceState } from '~/kwami/voice/voiceMachine'

const props = defineProps<{
  blob: KwamiBlobConfig
  avatar: KwamiAvatarConfig
  state: AvatarVoiceState
  /** 0..1, from the app. */
  level: number
}>()

const emit = defineEmits<{
  ready: [renderer: KwamiRendererId, path: 'gl' | 'cpu']
  failed: [reason: string]
  tap: []
  /** The library's ready-made blobs, once it has loaded. */
  catalog: [presets: EmbedPreset[]]
}>()

const stageEl = ref<HTMLElement | null>(null)
const canvasEl = ref<HTMLCanvasElement | null>(null)
const status = ref<'loading' | 'ready' | 'failed'>('loading')
const renderPath = ref<'gl' | 'cpu' | null>(null)
const liveRenderer = ref<KwamiRendererId | null>(null)
/** A fresh <canvas> per renderer, for KwamiBody's reasons (see its canvasKey). */
const canvasKey = ref(0)
const avatar = shallowRef<Avatar | null>(null)

type KwamiModule = typeof import('kwami')
let kwamiMod: KwamiModule | null = null
let supported: Set<KwamiRendererId> | null = null
let applied: KwamiBlobConfig | null = null
let appliedLook: Look | null = null
let stopSoftware: (() => void) | null = null
let stopThrottle: (() => void) | null = null
let stageObserver: ResizeObserver | null = null
let bins: Uint8Array | null = null
let frame = 0
let unmounted = false
const stage = { width: 0, height: 0 }
const follower = createLevelFollower()

watch(() => props.level, (l) => follower.set(l), { immediate: true })

function webgl2Available(): boolean {
  try {
    const probe = document.createElement('canvas')
    const gl = probe.getContext('webgl2')
    if (!gl) return false
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return true
  } catch {
    return false
  }
}

function effectiveRenderer(): KwamiRendererId {
  const picked = props.avatar.renderer
  return isKwamiRenderer(picked) && (supported?.has(picked) ?? false) ? picked : 'blob-xyz'
}

function fail(reason: string) {
  status.value = 'failed'
  emit('failed', reason)
}

onMounted(async () => {
  try {
    if (!webgl2Available()) {
      mountSoftwareBlob()
      return
    }
    const kwami = await import('kwami')
    if (unmounted) return
    kwamiMod = kwami
    kwami.logger.setLevel('warn')
    emit('catalog', embedPresets(kwami.avatarBlobPresets, blobConfigFromPreset))
    supported = new Set<KwamiRendererId>(['blob-xyz', 'black-hole', 'eye-iris', 'particles-face'])
    if ('Jarvis' in kwami) supported.add('jarvis')
    if ('Eleven' in kwami) supported.add('eleven')
    createAvatar()
  } catch (error) {
    console.error('[kwami-embed] renderer unavailable', error)
    mountSoftwareBlob()
  }
})

function createAvatar() {
  const kwami = kwamiMod
  const canvas = canvasEl.value
  if (!kwami || !canvas) return
  const id = effectiveRenderer()
  liveRenderer.value = id
  try {
    const created = id === 'blob-xyz'
      ? new kwami.Avatar(canvas, {
          renderer: 'blob-xyz',
          scene: { enableControls: false, enableShadows: false, fov: BLOB_CAMERA.fov, cameraPosition: { x: 0, y: 0, z: BLOB_CAMERA.distance } },
          blob: { resolution: props.blob.resolution }
        })
      : new kwami.Avatar(canvas, {
          renderer: id as never,
          scene: { enableControls: false, enableShadows: false },
          ...(id === 'black-hole' ? { blackHole: { stars: { count: 8_000 } } as never } : {})
        })
    avatar.value = created
    const audio = created.getAudio()
    // The stand-in analyser goes in first; the displacement throttle wraps it.
    bins = installLevelAnalyser(audio as never, () => follower.value)
    if (id === 'blob-xyz') {
      const b = created.getBlob()
      stopThrottle = throttleDisplacement(audio, () => displacementCap(b))
      // A double tap is "talk" (the app's call); the library's own listening mode stays off.
      if (b) {
        b.onDoubleClick = () => {}
        b.setRightClickCallback(() => {})
        b.setDoubleRightClickCallback(() => {})
      }
    }
    renderPath.value = 'gl'
    applied = null
    appliedLook = null
    measure()
    applyPixelRatio()
    pushBlob()
    pushOrientation()
    pushLook()
    pushScene()
    pushState()
    watchStage()
    if (!frame) frame = requestAnimationFrame(tick)
    status.value = 'ready'
    emit('ready', id, 'gl')
  } catch (error) {
    console.error('[kwami-embed] renderer unavailable', id, error)
    destroyAvatar()
    if (id === 'blob-xyz') mountSoftwareBlob()
    else fail('renderer')
  }
}

function destroyAvatar() {
  stopThrottle?.()
  stopThrottle = null
  bins = null
  try {
    avatar.value?.dispose()
  } catch {}
  avatar.value = null
  applied = null
  appliedLook = null
}

function mountSoftwareBlob() {
  const canvas = canvasEl.value
  if (!canvas) return
  try {
    stopSoftware?.()
    stopSoftware = startSoftwareBlob(canvas, () => props.blob)
    liveRenderer.value = 'blob-xyz'
    renderPath.value = 'cpu'
    status.value = 'ready'
    emit('ready', 'blob-xyz', 'cpu')
  } catch (error) {
    console.error('[kwami-embed] software blob unavailable', error)
    fail('unsupported')
  }
}

/** Every frame: move the level on, and push the black hole its bands (it never reads audio itself). */
function tick() {
  frame = 0
  if (unmounted) return
  follower.step()
  if (liveRenderer.value === 'black-hole' && bins) {
    const target = lookTarget() as { setAudioLevels?: (b: number, m: number, h: number) => void } | null
    const data = avatar.value?.getAudio().getFrequencyData() ?? bins
    const l = bandLevels(data)
    target?.setAudioLevels?.(l.bass, l.mid, l.high)
  }
  frame = requestAnimationFrame(tick)
}

function measure() {
  const el = stageEl.value
  if (!el) return
  stage.width = el.clientWidth
  stage.height = el.clientHeight
}

function applyPixelRatio() {
  const renderer = avatar.value?.getScene().renderer
  if (!renderer) return
  const dpr = window.devicePixelRatio || 1
  const ratio = liveRenderer.value === 'blob-xyz' ? stagePixelRatio(dpr, stage.width, stage.height) : Math.min(2, dpr)
  if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio)
}

function watchStage() {
  const el = stageEl.value
  if (!el || typeof ResizeObserver === 'undefined') return
  stageObserver?.disconnect()
  stageObserver = new ResizeObserver(() => {
    if (el.clientWidth <= 0 || el.clientHeight <= 0) return
    measure()
    const a = avatar.value
    if (!a) return
    applyPixelRatio()
    a.getScene().resize(stage.width, stage.height)
    a.getBlob()?.position.refresh()
    pushBlob()
  })
  stageObserver.observe(el)
}

function pushBlob() {
  const b = avatar.value?.getBlob()
  if (!b || liveRenderer.value !== 'blob-xyz') return
  const next = { ...props.blob, scale: fittedBlobScale(props.blob.scale, stage.width, stage.height) }
  applyBlobConfigDiff(b, applied, next)
  applied = next
}

function pushOrientation() {
  const mesh = avatar.value?.getBlob()?.getMesh()
  if (mesh && liveRenderer.value === 'blob-xyz') applyBlobOrientation(mesh, props.blob.orientation)
}

function lookTarget(): object | null {
  const a = avatar.value as unknown as Record<string, (() => object | null) | undefined> | null
  if (!a) return null
  switch (liveRenderer.value) {
    case 'black-hole': return a.getBlackHole?.() ?? null
    case 'eye-iris': return a.getEyeIris?.() ?? null
    case 'particles-face': return a.getParticlesFace?.() ?? null
    case 'jarvis': return a.getJarvis?.() ?? null
    case 'eleven': return a.getEleven?.() ?? null
    default: return null
  }
}

function pushLook() {
  const id = liveRenderer.value
  if (!id || id === 'blob-xyz') return
  const target = lookTarget()
  if (!target) return
  const look = props.avatar.looks[id as LookRendererId]
  const prev = appliedLook
  applyLookDiff(id as LookRendererId, target, prev, look)
  appliedLook = look
  // Its pose has no setter (see ~/kwami/looks). Only when it changes: a turn made here
  // isn't saved, so an unrelated look update must not snap it back.
  const group = turnable()
  const pose = blackHolePose(look)
  if (id === 'black-hole' && group && (!prev || JSON.stringify(blackHolePose(prev)) !== JSON.stringify(pose))) applyBlobOrientation(group, pose)
}

function pushScene() {
  const sc = avatar.value?.getScene() as unknown as Record<string, ((arg: unknown) => void) | undefined> | undefined
  if (!sc) return
  const s = props.avatar.scene
  const bg = sceneBackgroundConfig(s)
  if (bg) sc.setBackground?.call(sc, bg)
  sc.setStarFieldEnabled?.call(sc, s.stars)
  if (s.stars) sc.setStarFieldConfig?.call(sc, { count: Math.min(s.starCount, 1500), twinkleSpeed: s.twinkle })
}

function pushState() {
  const a = avatar.value
  if (!a) return
  if (liveRenderer.value === 'blob-xyz') {
    const b = a.getBlob()
    if (!b) return
    if (props.state === 'thinking' && !b.isThinking) b.startThinking()
    else if (props.state !== 'thinking' && b.isThinking) b.stopThinking()
    return
  }
  a.setState(props.state)
}

watch(() => props.blob, () => {
  pushBlob()
}, { deep: true })
watch(() => `${props.blob.orientation.x},${props.blob.orientation.y},${props.blob.orientation.z}`, pushOrientation)
watch(() => props.blob.resolution, (resolution) => avatar.value?.getBlob()?.setResolution(resolution))
watch(() => props.avatar.looks, pushLook, { deep: true })
watch(() => props.avatar.scene, pushScene, { deep: true })
watch(() => props.state, pushState)

// Another avatar: a new one on a fresh canvas.
watch(() => props.avatar.renderer, async () => {
  if (!kwamiMod || renderPath.value !== 'gl') return
  if (effectiveRenderer() === liveRenderer.value) return
  destroyAvatar()
  status.value = 'loading'
  canvasKey.value++
  await nextTick()
  createAvatar()
})

// A double tap is the avatar's one gesture ("talk"). Timed here: a WebView does not
// reliably turn two touches into a `dblclick`.
const DOUBLE_TAP_MS = 320
const DOUBLE_TAP_PX = 28
let lastTap: { at: number, x: number, y: number } | null = null

// A one-finger drag turns the blob or the black hole, as in the panel (KwamiBody): the
// library's own blob drag is mouse-only, so a finger did nothing. Not saved — the app
// owns the config.
let drag: { id: number, x: number, y: number, travel: number } | null = null

/** What a drag turns: the blob's mesh, or the black hole's group. */
function turnable() {
  if (liveRenderer.value === 'black-hole') return avatar.value?.getBlackHole()?.getGroup() ?? null
  if (liveRenderer.value === 'blob-xyz') return avatar.value?.getBlob()?.getMesh() ?? null
  return null
}

function onStageMouseDown(e: MouseEvent) {
  // The library's mouse drag would turn the blob a second time.
  if (e.button === 0 && liveRenderer.value === 'blob-xyz') e.stopPropagation()
}

function onPointerDown(e: PointerEvent) {
  if (e.button !== 0 || !turnable()) return
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, travel: 0 }
  // On the canvas, not the stage: capture retargets the click, and the library listens on the canvas.
  canvasEl.value?.setPointerCapture?.(e.pointerId)
}

function onPointerMove(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id) return
  const dx = e.clientX - drag.x
  const dy = e.clientY - drag.y
  drag.x = e.clientX
  drag.y = e.clientY
  drag.travel += Math.abs(dx) + Math.abs(dy)
  const { enabled, sensitivity } = liveRenderer.value === 'blob-xyz' ? props.blob.interaction.drag : { enabled: true, sensitivity: 1 }
  const target = turnable()
  if (enabled && target && drag.travel > DRAG_CLICK_SLOP_PX) turnByDrag(target.rotation, dx, dy, sensitivity)
}

function onPointerCancel() {
  drag = null
}

function onPointerUp(e: PointerEvent) {
  const dragged = !!drag && drag.id === e.pointerId && drag.travel > DRAG_CLICK_SLOP_PX
  if (drag?.id === e.pointerId) drag = null
  // The end of a turn is not half of a double tap.
  if (dragged) {
    lastTap = null
    return
  }
  const now = performance.now()
  const prev = lastTap
  if (prev && now - prev.at <= DOUBLE_TAP_MS && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) <= DOUBLE_TAP_PX) {
    lastTap = null
    emit('tap')
    return
  }
  lastTap = { at: now, x: e.clientX, y: e.clientY }
}

/** The page behind a transparent scene: nothing for `transparent` (the app's own surface
 *  shows through), the chosen gradient, or Nexow's dark stage. */
const background = computed(() => {
  const s = props.avatar.scene
  if (s.background === 'transparent') return 'transparent'
  if (renderPath.value === 'cpu' && s.background === 'gradient') {
    const [a, b, c] = SCENE_GRADIENTS[s.gradient]
    return `radial-gradient(circle at 50% 45%, ${a}, ${b} 55%, ${c})`
  }
  return 'radial-gradient(circle at 50% 42%, #1b1b2b 0%, #0b0b12 62%, #050508 100%)'
})

onBeforeUnmount(() => {
  unmounted = true
  if (frame) cancelAnimationFrame(frame)
  frame = 0
  stageObserver?.disconnect()
  stageObserver = null
  stopSoftware?.()
  stopSoftware = null
  destroyAvatar()
})
</script>

<template>
  <div
    ref="stageEl"
    class="kwami-embed-stage"
    :style="{ background }"
    :data-status="status"
    :data-renderer="liveRenderer ?? undefined"
    :data-path="renderPath ?? undefined"
    @contextmenu.prevent
    @mousedown.capture="onStageMouseDown"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerCancel"
  >
    <canvas :key="canvasKey" ref="canvasEl" class="kwami-embed-canvas" :class="{ 'kwami-embed-hidden': status !== 'ready' }" />
  </div>
</template>

<style scoped>
.kwami-embed-stage {
  position: absolute;
  inset: 0;
  overflow: hidden;
  touch-action: none;
  -webkit-user-select: none;
  user-select: none;
  -webkit-touch-callout: none;
}
.kwami-embed-canvas {
  display: block;
  width: 100%;
  height: 100%;
  touch-action: none;
}
.kwami-embed-hidden {
  visibility: hidden;
}
</style>
