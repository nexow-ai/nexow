<script setup lang="ts">
// The Kwami panel's body — a live blob from the npm `kwami` library on a dark stage,
// and one scroller of collapsible sections under it, laid out like kwami-app's
// avatar panel (components/panels/settings/avatar/BlobXyzSettings.vue):
//
//   Presets · Skin style · Color palette · Material · Size · Orientation ·
//   Deformation · Wave amplitude · Animation speed · Auto rotation · Idle breathing ·
//   Click actions · Hover · Drag · Touch physics · Cursor follow
//
// Every control is wired to the renderer — including the four kwami-app only stores
// (hover highlight, hover cursor, drag on/off, drag sensitivity), which here have
// their own handlers below because the library has no setters for them.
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
// and watchers push it at the renderer — the diff applier for the cheap setters,
// one each for the two fields that must only be applied when THEY change (resolution
// rebuilds the mesh, orientation resets the pose the spin has carried it to), and
// one for the click bindings. The renderer is read back only once: a drag's end
// pose, which becomes the saved orientation.
import type { Avatar, AvatarBlobPreset, BlobSkinType } from 'kwami'
import {
  applyBlobConfigDiff, applyBlobOrientation, blobConfigFromPreset, blobLook, fittedBlobScale, stagePixelRatio,
  orientationFromRadians, turnByDrag, BLOB_ACTIONS, DRAG_CLICK_SLOP_PX, BLOB_CAMERA, BLOB_CURSORS, BLOB_LIMITS, INTERACTION_LIMITS,
  type BlobAction, type BlobClickBinding, type KwamiBlobConfig, type KwamiInteraction, type Limit, type Vec3
} from '~/kwami/blobConfig'
import { PALETTE_ICONS, PALETTE_IDS, paletteSwatch, rollPalette, type PaletteId } from '~/kwami/palettes'
import { SKIN_FILTERS, orderSkins, presetIcon, skinFamily, skinSwatch, type SkinFilter } from '~/kwami/catalog'
import { startSoftwareBlob } from '~/kwami/softwareBlob'
import { displacementCap, throttleDisplacement } from '~/kwami/displacementThrottle'
import { isKwamiRenderer, sceneBackgroundConfig, KWAMI_RENDERERS, type KwamiRendererId } from '~/kwami/avatarConfig'
import { applyLookDiff, blackHolePose, blackHoleLookFromPreset, defaultLook, eyeLookFromPreset, type Look, type LookRendererId } from '~/kwami/looks'
import { avatarStateFor } from '~/kwami/voice/voiceMachine'
import { bandLevels } from '~/kwami/voice/bandLevels'
import { jarvisCommandsFor, jarvisHeard, type JarvisCommand } from '~/kwami/voice/jarvisFeed'
import type { LookPreset } from '~/components/kwami/LookSettings.vue'
import { usePersistedStringState } from '~/composables/ui-chrome/usePersistedState'

/** Maximized: kwami-app's own layout — the blob as the hero, the settings in a
 *  column beside it — instead of a short stage over a long scroller. */
const props = defineProps<{ expanded?: boolean }>()

// A wide column (page, maximized or dragged wide — usePanelWide): split in half,
// the stage on the left, settings / Live view on the right.
const wide = useIsPanelWide()
const split = computed(() => props.expanded || wide.value)

const { t } = useI18n({ useScope: 'global' })
const { blobConfig, setBlob, patchBlob, resetBlob } = useKwamiPanel()
const { avatarConfig, renderer, setRenderer, setLook, patchLook } = useKwamiAvatar()
const voice = useKwamiVoice()
/** What the column under (or beside) the stage shows: the settings, or the live tree of the
 *  conversation. A device-local choice, like the panel's other chrome prefs. */
const columnView = usePersistedStringState<'settings' | 'live'>(
  'nexow-kwami-column',
  'settings',
  (v): v is 'settings' | 'live' => v === 'settings' || v === 'live'
)

/** The panel's width transition (see PanelStack's PANEL_CLOSE_MS) plus a frame of slack. */
const PANEL_OPEN_MS = 280

/** A Detail drag would otherwise rebuild the mesh (~150ms) on every tick of the slider. */
const RESOLUTION_SETTLE_MS = 200

/** What the hover highlight adds to the rim glow (the shaders read glow / 2.5). */
const HOVER_GLOW = 1.5

const stageEl = ref<HTMLElement | null>(null)
const canvasEl = ref<HTMLCanvasElement | null>(null)
const status = ref<'loading' | 'ready' | 'failed'>('loading')
/** Which path is drawing: the library's WebGL renderer, or the CPU preview. */
const renderPath = ref<'gl' | 'cpu' | null>(null)
let stopSoftware: (() => void) | null = null
let resolutionTimer: ReturnType<typeof setTimeout> | null = null
let stageObserver: ResizeObserver | null = null
let pixelRatioQuery: MediaQueryList | null = null
/** Undoes the surface-rate cap (see ~/kwami/displacementThrottle). */
let stopThrottle: (() => void) | null = null
/** The analyser as kwami hands it out, unthrottled — for the mic guard (syncVoice) and the black hole's bands. */
let readAnalyser: (() => AnalyserNode | null) | null = null
/** Last measured stage, in CSS px — what the blob's drawn scale is fitted to. */
const stage = { width: 0, height: 0 }
/** What the renderer was last given (scale already fitted), for the diff applier. */
let applied: KwamiBlobConfig | null = null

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

/** The drawing-buffer density for the current stage (see stagePixelRatio). */
function renderPixelRatio(): number {
  const dpr = window.devicePixelRatio || 1
  // The 2x supersampling is the BLOB's fix (its thin rims alias). The other renderers
  // run full-screen bloom/post passes whose cost scales with the buffer — native density.
  if (liveRenderer.value !== 'blob-xyz') return Math.min(2, dpr)
  return stagePixelRatio(dpr, stage.width, stage.height)
}

/** Re-apply the density only when it moves: setPixelRatio reallocates the buffer. */
function applyPixelRatio() {
  const renderer = avatar.value?.getScene().renderer
  const ratio = renderPixelRatio()
  if (renderer && renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio)
}

// shallowRef: these are library objects, and deep-reactive proxies over a three.js
// scene graph are both pointless and expensive.
const avatar = shallowRef<Avatar | null>(null)
/** The renderer actually drawing (the picked one, unless this kwami build lacks it). */
const liveRenderer = ref<KwamiRendererId | null>(null)
/** A fresh <canvas> per renderer: kwami's switchRenderer drops the click callbacks and a
 *  GPU context restore brings back the CONSTRUCTOR's renderer, so a switch builds a new
 *  Avatar on a new element instead. */
const canvasKey = ref(0)
type KwamiModule = typeof import('kwami')
let kwamiMod: KwamiModule | null = null
/** Renderers this kwami build can draw (null until it loads). */
const supported = shallowRef<ReadonlySet<KwamiRendererId> | null>(null)
const lookPresets = shallowRef<Record<LookRendererId, LookPreset[]>>({ 'black-hole': [], 'eye-iris': [], 'particles-face': [], 'jarvis': [], 'eleven': [] })
/** What the non-blob renderer was last given, for the look diff. */
let appliedLook: Look | null = null
const presets = shallowRef<AvatarBlobPreset[]>([])
const skinLabels = shallowRef<Record<string, string>>({})

type BlobInstance = NonNullable<ReturnType<Avatar['getBlob']>>
type Three = typeof import('three')
let three: Three | null = null

/** Kept so the dice can call the library's own randomizers rather than this panel
 *  inventing ranges the library already owns. */
const randomizers = shallowRef<{
  colors: () => { x: string, y: string, z: string }
  scale: () => number
  spikes: (linked: boolean) => Vec3
  amplitude: (linked: boolean) => Vec3
  time: (linked: boolean) => Vec3
  rotation: (linked: boolean) => Vec3
  orientation: (linked: boolean) => Vec3
  breathing: () => number
  surface: () => { shininess: number, lightIntensity: number, opacity: number, wireframe: boolean }
  touch: () => { strength: number, duration: number, maxPoints: number }
} | null>(null)

onMounted(async () => {
  try {
    const [kwami, threeModule] = await Promise.all([import('kwami'), import('three')])
    three = threeModule
    kwamiMod = kwami
    supported.value = detectRenderers(kwami)
    lookPresets.value = buildLookPresets(kwami)
    // The library logs at `info` by default, and BlobXyz.setScale alone writes two
    // lines per call — on every slider tick and every stage resize.
    kwami.logger.setLevel('warn')
    presets.value = kwami.avatarBlobPresets
    skinLabels.value = { ...kwami.BLOB_SKIN_LABELS }
    randomizers.value = {
      colors: kwami.randomBlobColors,
      scale: kwami.randomBlobScale,
      spikes: kwami.randomBlobSpikes,
      amplitude: kwami.randomBlobAmplitude,
      time: kwami.randomBlobTime,
      rotation: kwami.randomBlobRotation,
      orientation: kwami.randomBlobVector3Degrees,
      breathing: kwami.randomBlobBreathing,
      surface: kwami.randomBlobSurface,
      touch: kwami.randomBlobTouch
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
    createAvatar()
  }
  catch (error) {
    // A 503 on the chunk (dev server restart, stale deploy hash) or a context that
    // reported WebGL2 and then failed to build. The CPU preview still draws the
    // saved blob; only if that cannot start either do we leave the empty message.
    console.error('[kwami] renderer unavailable', error)
    mountSoftwareBlob()
  }
})

/** The renderers this kwami build ships (Jarvis arrived in 2.2, Eleven in 2.4). */
function detectRenderers(kwami: KwamiModule): Set<KwamiRendererId> {
  const set = new Set<KwamiRendererId>(KWAMI_RENDERERS.filter((id) => id !== 'jarvis' && id !== 'eleven'))
  if ('Jarvis' in kwami) set.add('jarvis')
  if ('Eleven' in kwami) set.add('eleven')
  return set
}

/** kwami's own presets, mapped onto Nexow's flat looks. */
function buildLookPresets(kwami: KwamiModule): Record<LookRendererId, LookPreset[]> {
  const bhBase = defaultLook('black-hole')
  const eyeBase = defaultLook('eye-iris')
  return {
    'black-hole': (kwami.avatarBlackHolePresets ?? []).map((p) => ({ id: p.id, name: p.name, look: blackHoleLookFromPreset(p.blackHole as never, bhBase) })),
    'eye-iris': (kwami.avatarEyeIrisPresets ?? []).map((p) => ({ id: p.id, name: p.name, look: eyeLookFromPreset(p.eyeIris as never, eyeBase) })),
    'particles-face': [],
    'jarvis': [],
    'eleven': []
  }
}

/** The settings follow what is DRAWN: a renderer synced from a device with a newer
 *  kwami (Jarvis on 2.1) falls back to the blob here, and so do its controls. */
const shownRenderer = computed<KwamiRendererId>(() =>
  supported.value && !supported.value.has(renderer.value) ? 'blob-xyz' : renderer.value
)

/** The picked renderer, or the blob when this build can't draw it. */
function effectiveRenderer(): KwamiRendererId {
  const picked = renderer.value
  return isKwamiRenderer(picked) && (supported.value?.has(picked) ?? (picked !== 'jarvis' && picked !== 'eleven')) ? picked : 'blob-xyz'
}

function createAvatar() {
  const kwami = kwamiMod
  const canvas = canvasEl.value
  if (!kwami || !canvas) return
  const id = effectiveRenderer()
  liveRenderer.value = id
  try {
    if (id !== 'blob-xyz') {
      createLookAvatar(kwami, canvas, id)
      return
    }
    const created = new kwami.Avatar(canvas, {
      renderer: 'blob-xyz',
      scene: {
        // No OrbitControls: they orbit the CAMERA on the same drag the blob's own
        // handler turns the MESH with, so one gesture did two rotations and threw
        // the stage fit off. The mesh drag below is the only one.
        enableControls: false,
        // Two directional lights with 4048² and 5048² shadow maps (~170MB of VRAM,
        // cleared every frame) that no blob skin samples — they are ShaderMaterials
        // with their own lighting.
        enableShadows: false,
        fov: BLOB_CAMERA.fov,
        cameraPosition: { x: 0, y: 0, z: BLOB_CAMERA.distance }
      },
      // The mesh is built once here, at the saved detail; later changes go through
      // the resolution watcher below.
      blob: { resolution: blobConfig.value.resolution }
    })
    avatar.value = created
    applyPixelRatio()
    // The surface re-shape is the main-thread cost of this panel (~11ms a frame at
    // 160 segments); cap it at 30Hz while the spin and the draw stay at the
    // display's rate — unless this kwami re-shapes in a worker, which lifts the cap.
    // See ~/kwami/displacementThrottle for the measurements.
    const createdBlob = created.getBlob()
    const createdAudio = created.getAudio()
    // Taken before the throttle wraps getAnalyser, which answers null between ticks.
    readAnalyser = createdAudio.getAnalyser.bind(createdAudio)
    stopThrottle = throttleDisplacement(createdAudio, () => displacementCap(createdBlob))
    renderPath.value = 'gl'
    // One code path for "make the blob look like the config": the constructor is
    // handed nothing but the renderer choice and the mesh size, and the watchers
    // below do the rest.
    pushConfig()
    pushOrientation()
    bindClicks()
    afterCreate()
  }
  catch (error) {
    console.error('[kwami] renderer unavailable', id, error)
    if (id === 'blob-xyz') mountSoftwareBlob()
    else status.value = 'failed'
  }
}

/** Black hole, eye, particle face, Jarvis: the library camera, the look via setters. */
function createLookAvatar(kwami: KwamiModule, canvas: HTMLCanvasElement, id: LookRendererId) {
  const created = new kwami.Avatar(canvas, {
    // Jarvis is not in 2.1's renderer union; the build check above guarantees support.
    renderer: id as never,
    scene: { enableControls: false, enableShadows: false },
    // 2.1 seeds 150k stars around the black hole — a heavy first frame for a panel.
    ...(id === 'black-hole' ? { blackHole: { stars: { count: 20_000 } } as never } : {})
  })
  avatar.value = created
  applyPixelRatio()
  const createdAudio = created.getAudio()
  readAnalyser = createdAudio.getAnalyser.bind(createdAudio)
  renderPath.value = 'gl'
  appliedLook = null
  pushLook()
  afterCreate()
}

function afterCreate() {
  pushScene()
  watchStage()
  watchPixelRatio()
  connectedStream = null
  syncVoice()
  status.value = 'ready'
}

function destroyAvatar() {
  stopThrottle?.()
  stopThrottle = null
  readAnalyser = null
  connectedStream = null
  if (bandsFrame) cancelAnimationFrame(bandsFrame)
  bandsFrame = 0
  avatar.value?.dispose()
  avatar.value = null
  applied = null
  appliedLook = null
}

// Switching avatars builds a new one on a fresh canvas (see canvasKey).
watch(renderer, async () => {
  if (!kwamiMod || renderPath.value !== 'gl') return
  if (effectiveRenderer() === liveRenderer.value) return
  destroyAvatar()
  status.value = 'loading'
  canvasKey.value++
  await nextTick()
  createAvatar()
})

// ---- looks + scene (non-blob renderers) ---------------------------------------

type LookTarget = object
function lookTarget(): LookTarget | null {
  const a = avatar.value as unknown as Record<string, (() => LookTarget | null) | undefined> | null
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
  const look = avatarConfig.value.looks[id]
  applyLookDiff(id, target, appliedLook, look)
  appliedLook = look
  // Its pose has no setter (see ~/kwami/looks): turn the group to it here.
  const group = turnable()
  if (id === 'black-hole' && group) applyBlobOrientation(group, blackHolePose(look))
}

watch(() => avatarConfig.value.looks, pushLook, { deep: true })

function pushScene() {
  const sc = avatar.value?.getScene() as unknown as Record<string, ((arg: unknown) => void) | undefined> | undefined
  if (!sc) return
  const s = avatarConfig.value.scene
  const bg = sceneBackgroundConfig(s)
  if (bg) sc.setBackground?.call(sc, bg)
  sc.setStarFieldEnabled?.call(sc, s.stars)
  if (s.stars) sc.setStarFieldConfig?.call(sc, { count: s.starCount, twinkleSpeed: s.twinkle })
}

watch(() => avatarConfig.value.scene, pushScene, { deep: true })

// ---- voice -------------------------------------------------------------------
//
// The voice session lives outside this panel (useKwamiVoice) so it survives a switch to
// the Chat tab. Here the avatar only FOLLOWS it: its state (listening / thinking /
// speaking) and its audio — your mic while you talk, Kwami's voice while it answers.

let connectedStream: MediaStream | null = null

function syncVoice() {
  const a = avatar.value
  if (!a) return
  const live = voice.active.value
  const phase = voice.phase.value
  const state = live ? avatarStateFor(phase) : 'idle'
  if (liveRenderer.value === 'blob-xyz') {
    // The blob's library "listening" shape damps the surface (see the note in git
    // history on the old mic mode); the voice stream alone makes it bristle. Thinking
    // keeps its swirl.
    const b = blob()
    if (b) {
      if (state === 'thinking' && !b.isThinking) b.startThinking()
      else if (state !== 'thinking' && b.isThinking && live) b.stopThinking()
    }
  }
  else {
    a.setState(state)
  }
  const want = !live ? null : (phase === 'listening' || phase === 'hearing') ? voice.micStream.value : voice.outputStream.value
  if (want === connectedStream) return
  const audio = a.getAudio()
  if (connectedStream) {
    try {
      audio.disconnectMediaStream()
    }
    catch {}
  }
  connectedStream = want
  if (!want) return
  // The analyser is a tap, never a hop to the speakers (kwami ≥2.3), so connecting the
  // mic or Kwami's voice to it plays nothing back.
  void audio.connectMediaStream(want)
    .catch((err: unknown) => console.warn('[kwami] voice stream not connected', err))
  if (liveRenderer.value === 'black-hole' && !bandsFrame) bandsFrame = requestAnimationFrame(pumpBands)
}

watch([voice.phase, voice.micStream, voice.outputStream, voice.active], syncVoice)

// The black hole never reads the analyser itself (kwami ≤2.3) — push its bands.
let bandsFrame = 0
let bandBins = new Uint8Array(1024)
function pumpBands() {
  bandsFrame = 0
  if (liveRenderer.value !== 'black-hole' || !voice.active.value) return
  const bh = lookTarget() as { setAudioLevels?: (b: number, m: number, h: number) => void } | null
  const analyser = readAnalyser?.()
  if (bh?.setAudioLevels && analyser) {
    if (bandBins.length !== analyser.frequencyBinCount) bandBins = new Uint8Array(analyser.frequencyBinCount)
    analyser.getByteFrequencyData(bandBins)
    const l = bandLevels(bandBins)
    bh.setAudioLevels(l.bass, l.mid, l.high)
  }
  bandsFrame = requestAnimationFrame(pumpBands)
}

// Jarvis (kwami ≥2.3) has a HUD of its own: the Copilot's steps and what it heard.
let jarvisSeen: Map<string, string> = new Map()
function runJarvis(cmds: JarvisCommand[]) {
  if (liveRenderer.value !== 'jarvis' || !cmds.length) return
  const j = lookTarget() as Record<string, ((...args: unknown[]) => void) | undefined> | null
  if (!j) return
  for (const c of cmds) {
    if (c.kind === 'signal') j.signal?.call(j, c.signal, c.label)
    else if (c.kind === 'log') j.log?.call(j, c.text)
    else j.setStatus?.call(j, c.key, c.value)
  }
}
watch(
  () => voice.followedEvents.value.map(e => (e.type === 'tool' ? `${e.id}:${e.status}` : '')).join('|'),
  () => {
    const { commands, seen } = jarvisCommandsFor(voice.followedEvents.value, jarvisSeen)
    jarvisSeen = seen
    runJarvis(commands)
  }
)
watch(voice.heardFinal, (h) => {
  if (h) runJarvis([jarvisHeard(h.text)])
})

/** Space (push-to-talk) and Esc (interrupt) while the stage has focus. */
function onStageKey(e: KeyboardEvent, down: boolean) {
  if (e.key === 'Escape' && down && voice.active.value) {
    e.stopPropagation()
    voice.interrupt()
    return
  }
  if (e.code === 'Space' && voice.active.value) {
    e.preventDefault()
    if (e.repeat) return
    if (down) voice.pressStart()
    else voice.pressEnd()
  }
}

/** Every avatar but the blob (whose bindings are configurable): double-click = talk. */
function onStageDoubleClick() {
  if (liveRenderer.value && liveRenderer.value !== 'blob-xyz') voice.toggle()
}

function mountSoftwareBlob() {
  const canvas = canvasEl.value
  if (!canvas) return
  try {
    stopSoftware?.()
    stopSoftware = startSoftwareBlob(canvas, () => blobConfig.value)
    renderPath.value = 'cpu'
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
    const { clientWidth: width, clientHeight: height } = el
    if (width <= 0 || height <= 0) return
    stage.width = width
    stage.height = height
    resizeScene()
  })
  stageObserver.observe(el)
}

function resizeScene() {
  const a = avatar.value
  if (!a || stage.width <= 0) return
  // A bigger stage (maximized) gets a lower supersampling factor — see stagePixelRatio.
  applyPixelRatio()
  a.getScene().resize(stage.width, stage.height)
  // The blob's screen-space anchor is computed from the canvas size.
  a.getBlob()?.position.refresh()
  // A new stage shape can change how big the blob may be drawn.
  pushConfig()
}

/** Browser zoom and a move to another monitor change the device pixel ratio; the
 *  renderer's was set once, so re-apply it or the blob goes soft. A resolution
 *  media query fires once per change, so it is re-armed for the new ratio. */
function watchPixelRatio() {
  pixelRatioQuery?.removeEventListener('change', onPixelRatioChange)
  pixelRatioQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
  pixelRatioQuery.addEventListener('change', onPixelRatioChange)
}

function onPixelRatioChange() {
  resizeScene()
  watchPixelRatio()
}

onBeforeUnmount(() => {
  // Drops the rAF loop, the GL context, the geometry, every skin material and the
  // library's ResizeObserver (Avatar.dispose → BlobXyz.dispose → stopAnimation).
  stageObserver?.disconnect()
  stageObserver = null
  pixelRatioQuery?.removeEventListener('change', onPixelRatioChange)
  pixelRatioQuery = null
  stopThrottle?.()
  stopThrottle = null
  readAnalyser = null
  if (bandsFrame) cancelAnimationFrame(bandsFrame)
  if (resolutionTimer) clearTimeout(resolutionTimer)
  if (thinkingTimer) clearTimeout(thinkingTimer)
  if (hoverFrame) cancelAnimationFrame(hoverFrame)
  if (glowFrame) cancelAnimationFrame(glowFrame)
  stopSoftware?.()
  stopSoftware = null
  avatar.value?.dispose()
  avatar.value = null
  applied = null
})

function blob(): BlobInstance | null {
  return avatar.value?.getBlob() ?? null
}

function pushConfig() {
  const b = blob()
  if (!b) return
  const config = blobConfig.value
  const next = { ...config, scale: fittedBlobScale(config.scale, stage.width, stage.height) }
  applyBlobConfigDiff(b, applied, next)
  applied = next
  // A config write during a hover would otherwise leave the glow at its base.
  if (glowMix > 0) b.setLightIntensity(hoverGlowValue())
}

function pushOrientation() {
  const mesh = blob()?.getMesh()
  if (mesh) applyBlobOrientation(mesh, blobConfig.value.orientation)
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
    blob()?.setResolution(resolution)
  }, RESOLUTION_SETTLE_MS)
})

// ---- click actions -------------------------------------------------------------

const thinking = ref(false)
let thinkingTimer: ReturnType<typeof setTimeout> | null = null

/** The library's thinking swirl, as a toggle; it ends itself after thinkingDuration. */
function toggleThinking() {
  const b = blob()
  if (!b) return
  if (thinkingTimer) clearTimeout(thinkingTimer)
  if (thinking.value) {
    b.stopThinking()
    thinking.value = false
    return
  }
  b.startThinking()
  thinking.value = true
  thinkingTimer = setTimeout(() => { thinking.value = false }, b.thinkingDuration)
}

function runAction(action: BlobAction) {
  switch (action) {
    case 'pulse': blob()?.triggerPulse(); break
    case 'toggleListening': voice.toggle(); break
    case 'think': toggleThinking(); break
    case 'randomize': randomize(); break
    case 'none': break
  }
}

const noop = () => {}

/**
 * Hand the four bindings to the library's raycast-gated handlers (they fire only on
 * the mesh, never on the stage around it). Every slot gets SOMETHING: an unset
 * onDoubleClick makes the library start its own damped listening mode, and an unset
 * onClick its own poke — which is exactly what `pulse` wants, so pulse leaves it
 * unset and the dent lands where you clicked instead of at the centre.
 */
function bindClicks() {
  const b = blob()
  if (!b) return
  const i = blobConfig.value.interaction
  const handler = (binding: BlobClickBinding) =>
    binding.enabled && binding.action !== 'none' ? () => runAction(binding.action) : noop
  b.onClick = i.click.enabled && i.click.action === 'pulse' ? undefined : handler(i.click)
  b.onDoubleClick = handler(i.doubleClick)
  b.setRightClickCallback(handler(i.rightClick))
  b.setDoubleRightClickCallback(handler(i.doubleRightClick))
}

watch(() => blobConfig.value.interaction, bindClicks, { deep: true })

// ---- drag and hover ------------------------------------------------------------
//
// The library binds a mouse-only drag on the canvas with a fixed speed, and offers
// no way to turn it off on its own (it comes and goes with click handling). So its
// mousedown never reaches the canvas — the stage swallows it in the capture phase —
// and this pointer-events drag does the turning instead: it honours the drag toggle
// and sensitivity, works with touch and pens, and keeps the pose you leave it at.
// The black hole has no drag of its own, so it gets the same one (always on).

interface DragState { id: number, x: number, y: number, travel: number }
let drag: DragState | null = null
let swallowClick = false
const dragging = ref(false)
const overBlob = ref(false)
let hoverFrame = 0
let lastPointer: { x: number, y: number } | null = null

function onStageMouseDown(e: MouseEvent) {
  // Only the blob's own drag is replaced by ours; the other renderers keep theirs.
  if (e.button === 0 && renderPath.value === 'gl' && liveRenderer.value === 'blob-xyz') e.stopPropagation()
}

/** What a drag turns: the blob's mesh, or the black hole's group. */
function turnable() {
  if (liveRenderer.value === 'black-hole') return avatar.value?.getBlackHole()?.getGroup() ?? null
  return blob()?.getMesh() ?? null
}

/** The blob's drag settings; the black hole has none of its own. */
function dragSettings() {
  return liveRenderer.value === 'blob-xyz' ? blobConfig.value.interaction.drag : { enabled: true, sensitivity: 1 }
}

function onPointerDown(e: PointerEvent) {
  if (e.button !== 0 || !turnable()) return
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, travel: 0 }
  canvasEl.value?.setPointerCapture?.(e.pointerId)
}

function onPointerMove(e: PointerEvent) {
  lastPointer = { x: e.clientX, y: e.clientY }
  if (drag && e.pointerId === drag.id) {
    const dx = e.clientX - drag.x
    const dy = e.clientY - drag.y
    drag.x = e.clientX
    drag.y = e.clientY
    drag.travel += Math.abs(dx) + Math.abs(dy)
    const { enabled, sensitivity } = dragSettings()
    const target = turnable()
    if (enabled && target && drag.travel > DRAG_CLICK_SLOP_PX) {
      dragging.value = true
      turnByDrag(target.rotation, dx, dy, sensitivity)
    }
    return
  }
  scheduleHover()
}

function onPointerUp(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id) return
  const moved = drag.travel > DRAG_CLICK_SLOP_PX
  drag = null
  dragging.value = false
  canvasEl.value?.releasePointerCapture?.(e.pointerId)
  if (!moved) return
  // The click that ends a drag is not a poke.
  swallowClick = true
  setTimeout(() => { swallowClick = false }, 0)
  const target = turnable()
  if (!target || !dragSettings().enabled) return
  // The pose you turned it to is the pose it reopens at.
  const pose = orientationFromRadians(target.rotation)
  if (liveRenderer.value === 'black-hole') patchLook('black-hole', { orientX: pose.x, orientY: pose.y, orientZ: pose.z })
  else patchBlob({ orientation: pose })
}

function onStageClick(e: MouseEvent) {
  if (!swallowClick) return
  swallowClick = false
  e.stopPropagation()
}

function onPointerLeave() {
  lastPointer = null
  setHover(false)
}

function scheduleHover() {
  if (hoverFrame) return
  hoverFrame = requestAnimationFrame(() => {
    hoverFrame = 0
    setHover(!!lastPointer && blobConfig.value.interaction.hover.enabled && hitsBlob(lastPointer.x, lastPointer.y))
  })
}

const raycast = { caster: null as InstanceType<Three['Raycaster']> | null, ndc: null as InstanceType<Three['Vector2']> | null }

/** The same test the library's click handler runs: does the pointer ray hit the mesh? */
function hitsBlob(x: number, y: number): boolean {
  const a = avatar.value
  const b = blob()
  const canvas = canvasEl.value
  if (!a || !b || !canvas || !three) return false
  raycast.caster ??= new three.Raycaster()
  raycast.ndc ??= new three.Vector2()
  const r = canvas.getBoundingClientRect()
  raycast.ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1)
  raycast.caster.setFromCamera(raycast.ndc, a.getScene().camera)
  return raycast.caster.intersectObject(b.getMesh()).length > 0
}

// The hover highlight eases the rim glow up and back down over ~150ms, on top of
// the saved glow — it never writes the config.
let glowMix = 0
let glowFrame = 0

function hoverGlowValue(): number {
  const base = applied?.lightIntensity ?? blobConfig.value.lightIntensity
  return Math.min(BLOB_LIMITS.lightIntensity.max, base + HOVER_GLOW * glowMix)
}

function setHover(on: boolean) {
  if (overBlob.value === on) return
  overBlob.value = on
  if (!blobConfig.value.interaction.hover.highlight && glowMix === 0) return
  if (glowFrame) cancelAnimationFrame(glowFrame)
  const target = on && blobConfig.value.interaction.hover.highlight ? 1 : 0
  const step = () => {
    glowMix += Math.sign(target - glowMix) * 0.12
    if (Math.abs(target - glowMix) < 0.12) glowMix = target
    blob()?.setLightIntensity(hoverGlowValue())
    glowFrame = glowMix === target ? 0 : requestAnimationFrame(step)
  }
  glowFrame = requestAnimationFrame(step)
}

// Switching the highlight off mid-hover drops the extra glow at once.
watch(() => blobConfig.value.interaction.hover.highlight, (on) => {
  if (on || glowMix === 0) return
  if (glowFrame) cancelAnimationFrame(glowFrame)
  glowFrame = 0
  glowMix = 0
  blob()?.setLightIntensity(hoverGlowValue())
})

const stageCursor = computed(() => {
  if (renderPath.value !== 'gl') return 'default'
  const { hover } = blobConfig.value.interaction
  if (dragging.value) return 'grabbing'
  if (overBlob.value && hover.enabled) return hover.cursor
  return dragSettings().enabled ? 'grab' : 'default'
})

// ---- stage -------------------------------------------------------------------

/** kwami-app's scene: a near-black radial ground with two soft orbs — here tinted
 *  with the blob's own X and Z colors, so the light around it reads as its glow. */
const stageBackground = computed(() => {
  const bg = avatarConfig.value.scene.background
  if (bg === 'transparent') return 'transparent'
  if (bg !== 'stage') return '#000'
  if (liveRenderer.value && liveRenderer.value !== 'blob-xyz') {
    return 'radial-gradient(120% 100% at 50% 45%, #0e0e18 0%, #07070b 55%, #000 100%)'
  }
  const { x, z } = blobConfig.value.colors
  return [
    `radial-gradient(55% 50% at 26% 24%, ${x}2e, transparent 70%)`,
    `radial-gradient(50% 48% at 76% 74%, ${z}33, transparent 70%)`,
    'radial-gradient(120% 100% at 50% 45%, #0e0e18 0%, #07070b 55%, #000 100%)'
  ].join(', ')
})

const actionLabel = (a: BlobAction) => t(`kwami.actions.${a}`)

/** The stage hint says what the gestures actually do with the current bindings. */
const stageHint = computed(() => {
  if (renderPath.value !== 'gl') return t('kwami.cpuHint')
  if (liveRenderer.value && liveRenderer.value !== 'blob-xyz') return t('kwami.hintTalk')
  const i = blobConfig.value.interaction
  const parts: string[] = []
  if (i.click.enabled && i.click.action !== 'none') parts.push(t('kwami.hintClick', { action: actionLabel(i.click.action) }))
  if (i.drag.enabled) parts.push(t('kwami.hintDrag'))
  if (i.doubleClick.enabled && i.doubleClick.action !== 'none') parts.push(t('kwami.hintDoubleClick', { action: actionLabel(i.doubleClick.action) }))
  return parts.join(' · ')
})

// ---- controls ---------------------------------------------------------------

type VectorField = 'spikes' | 'amplitude' | 'time' | 'rotation' | 'orientation'
type ScalarField = 'scale' | 'resolution' | 'shininess' | 'lightIntensity' | 'opacity' | 'breathing'

/** Per-section "move X, Y and Z together". Panel-local on purpose: it is a way of
 *  dragging, not part of how the blob looks, so it neither persists nor syncs. */
const linked = reactive<Record<VectorField, boolean>>({
  spikes: false,
  amplitude: false,
  time: false,
  rotation: false,
  orientation: false
})

const AXES = ['x', 'y', 'z'] as const

function setScalar(field: ScalarField, v: number) {
  patchBlob({ [field]: v })
}

function setAxis(field: VectorField, axis: 'x' | 'y' | 'z', v: number) {
  patchBlob({ [field]: linked[field] ? { x: v, y: v, z: v } : { ...blobConfig.value[field], [axis]: v } })
}

function toggleLink(field: VectorField) {
  linked[field] = !linked[field]
  // Linking snaps Y and Z to X, so the one slider left shows the truth.
  if (linked[field]) {
    const x = blobConfig.value[field].x
    patchBlob({ [field]: { x, y: x, z: x } })
  }
}

interface VectorSection {
  field: VectorField
  id: string
  icon: string
  title: string
  description: string
  unit?: string
}

const vectorSections = computed<VectorSection[]>(() => [
  { field: 'orientation', id: 'orientation', icon: 'i-lucide-compass', title: t('kwami.orientation'), description: t('kwami.orientationDesc'), unit: '°' },
  { field: 'spikes', id: 'deformation', icon: 'i-lucide-asterisk', title: t('kwami.spikes'), description: t('kwami.spikesDesc') },
  { field: 'amplitude', id: 'amplitude', icon: 'i-lucide-audio-waveform', title: t('kwami.amplitude'), description: t('kwami.amplitudeDesc') },
  { field: 'time', id: 'speed', icon: 'i-lucide-timer', title: t('kwami.flow'), description: t('kwami.flowDesc') },
  { field: 'rotation', id: 'rotation', icon: 'i-lucide-refresh-cw', title: t('kwami.spin'), description: t('kwami.spinDesc') }
])

function rollVector(field: VectorField) {
  const r = randomizers.value
  if (r) patchBlob({ [field]: r[field](linked[field]) })
}

function interactionPatch<K extends keyof KwamiInteraction>(key: K, patch: Partial<KwamiInteraction[K]>) {
  const i = blobConfig.value.interaction
  patchBlob({ interaction: { ...i, [key]: { ...i[key], ...patch } } })
}

// Presets

/** Applied as a LOOK over the current config, so the interaction settings stay —
 *  and so does the mesh detail. Presets ship their own (RGB Pulse 200, Ice 280→220),
 *  but detail is a performance setting, not a look: at panel size 200 segments draw
 *  no smoother than 160 and cost ~1.5× the main-thread time every frame. */
function applyPreset(preset: AvatarBlobPreset) {
  setBlob({ ...blobConfig.value, ...blobConfigFromPreset(preset), resolution: blobConfig.value.resolution })
}

/** A look, minus the mesh detail (which presets no longer carry — see applyPreset). */
function presetKey(look: ReturnType<typeof blobLook>): string {
  return JSON.stringify({ ...look, resolution: 0 })
}

/** Highlights the preset whose look matches the live one, so the grid still reads
 *  as "this is the one you are on" after a reload. */
const activePresetId = computed(() => {
  const current = presetKey(blobLook(blobConfig.value))
  return presets.value.find(p => presetKey(blobConfigFromPreset(p)) === current)?.id ?? null
})

/** A tiny lit sphere in the preset's colors. */
function presetSwatch(preset: AvatarBlobPreset): string {
  const c = preset.blob.skin?.colors ?? blobConfig.value.colors
  return `radial-gradient(circle at 32% 28%, rgb(255 255 255 / 0.5), transparent 46%), `
    + `linear-gradient(135deg, ${c.x} 0%, ${c.y} 50%, ${c.z} 100%)`
}

/** Everything that shapes the look except the size and the mesh detail —
 *  kwami-app's randomizeBlobState leaves the size alone too, and a new detail would
 *  rebuild the mesh on every roll. The interaction settings are not a look. */
function randomize() {
  const r = randomizers.value
  if (!r) return
  const surface = r.surface()
  const pool = orderedSkins.value
  setBlob({
    ...blobConfig.value,
    skin: (pool[Math.floor(Math.random() * pool.length)] ?? blobConfig.value.skin) as BlobSkinType,
    colors: r.colors(),
    spikes: r.spikes(false),
    amplitude: r.amplitude(false),
    time: r.time(false),
    rotation: r.rotation(false),
    orientation: r.orientation(false),
    breathing: r.breathing(),
    shininess: surface.shininess,
    lightIntensity: surface.lightIntensity,
    opacity: surface.opacity,
    wireframe: surface.wireframe
  })
}

// Skins

const skinFilter = ref<SkinFilter>('all')
const orderedSkins = computed(() => orderSkins(Object.keys(skinLabels.value)))
const visibleSkins = computed(() =>
  skinFilter.value === 'all' ? orderedSkins.value : orderedSkins.value.filter(s => skinFamily(s) === skinFilter.value)
)
function skinCount(filter: SkinFilter): number {
  return filter === 'all' ? orderedSkins.value.length : orderedSkins.value.filter(s => skinFamily(s) === filter).length
}
const skinName = (skin: string) => skinLabels.value[skin] ?? skin

/** The dice picks inside the family you are looking at. */
function rollSkin() {
  const pool = visibleSkins.value.length ? visibleSkins.value : orderedSkins.value
  const others = pool.filter(s => s !== blobConfig.value.skin)
  const pick = (others.length ? others : pool)[Math.floor(Math.random() * (others.length || pool.length))]
  if (pick) patchBlob({ skin: pick as BlobSkinType })
}

// Colors

function setColor(axis: 'x' | 'y' | 'z', value: string | null) {
  if (value) patchBlob({ colors: { ...blobConfig.value.colors, [axis]: value } })
}

function applyPalette(id: PaletteId) {
  patchBlob({ colors: rollPalette(id) })
}

function paletteStyle(id: PaletteId): string {
  const c = paletteSwatch(id)
  return `linear-gradient(135deg, ${c.x} 0%, ${c.y} 50%, ${c.z} 100%)`
}

// Interactions

const clickRows = computed<{ key: 'click' | 'doubleClick' | 'rightClick' | 'doubleRightClick', icon: string, label: string }[]>(() => [
  { key: 'click', icon: 'i-lucide-mouse-pointer-click', label: t('kwami.clickSingle') },
  { key: 'doubleClick', icon: 'i-lucide-pointer', label: t('kwami.clickDouble') },
  { key: 'rightClick', icon: 'i-lucide-mouse-pointer-2', label: t('kwami.clickRight') },
  { key: 'doubleRightClick', icon: 'i-lucide-mouse', label: t('kwami.clickDoubleRight') }
])

const actionItems = computed(() => BLOB_ACTIONS.map(a => ({ value: a, label: actionLabel(a) })))
const cursorItems = computed(() => BLOB_CURSORS.map(c => ({ value: c, label: t(`kwami.cursors.${c}`) })))

function rollTouch() {
  const r = randomizers.value
  if (r) interactionPatch('touch', r.touch())
}

/** kwami-app's follow dice: on about two times in three, at a moderate pull. */
function rollFollow() {
  interactionPatch('cursorFollow', {
    enabled: Math.random() > 0.35,
    sensitivity: Number((0.6 + Math.random() * 1.1).toFixed(2))
  })
}

const L: Record<ScalarField | VectorField, Limit> = BLOB_LIMITS
</script>

<template>
  <div class="flex min-h-0 min-w-0" :class="split ? 'flex-row' : 'flex-col'">
    <!-- Stage. Outside the scroller, so the blob stays in view while you drag a
         slider four sections down: a share of the column's height in the side
         panel, everything left of the settings when maximized. Dark in both color
         modes (it is a 3D viewport, like kwami-app's scene) — the `dark` class
         scopes Nuxt UI's tokens so the buttons and text on it match. Right-click
         belongs to the blob here, not to the panel's info menu. -->
    <div
      ref="stageEl"
      class="dark relative overflow-hidden"
      :class="split ? 'h-full min-w-0 flex-1' : 'shrink-0 border-b border-default'"
      :style="{ height: split ? undefined : 'clamp(15rem, 46%, 36rem)', background: stageBackground }"
      tabindex="0"
      :aria-label="t('kwami.stageLabel')"
      @contextmenu.stop.prevent
      @mousedown.capture="onStageMouseDown"
      @click.capture="onStageClick"
      @dblclick="onStageDoubleClick"
      @keydown="(e: KeyboardEvent) => onStageKey(e, true)"
      @keyup="(e: KeyboardEvent) => onStageKey(e, false)"
    >
      <canvas
        :key="canvasKey"
        ref="canvasEl"
        class="block size-full touch-none"
        :class="status === 'ready' ? '' : 'invisible'"
        :style="{ cursor: stageCursor }"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @pointerleave="onPointerLeave"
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

      <!-- The CPU preview is a stand-in, and says so: without this it read as "the
           blob is just ugly" rather than "this browser has no GPU access". -->
      <UTooltip v-if="renderPath === 'cpu'" :text="t('kwami.cpuTooltip')">
        <span class="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-medium text-warning ring-1 ring-warning/30">
          <UIcon name="i-lucide-cpu" class="size-3" />
          {{ t('kwami.cpuBadge') }}
        </span>
      </UTooltip>

      <!-- Talk to the Copilot: captions on top, the controls at the bottom. The voice
           session itself lives outside this panel (useKwamiVoice). -->
      <KwamiCaptions />
      <KwamiVoiceDock :hint="status === 'ready' ? stageHint : ''" />
    </div>

    <!-- The column beside / under the stage: Kwami's settings, or — Live view — the
         conversation as a tree you can orbit, every action a node (components/kwami/LiveView). -->
    <div
      class="flex min-h-0 min-w-0 flex-col"
      :class="wide ? 'w-1/2 shrink-0 border-l border-default' : expanded ? 'w-96 shrink-0 border-l border-default' : 'flex-1'"
    >
    <header class="kwami-column-head flex shrink-0 items-center gap-2 border-b border-default px-3 py-2" data-testid="kwami-column-head">
      <UIcon :name="columnView === 'live' ? 'i-lucide-git-branch' : 'i-lucide-settings-2'" class="size-4 shrink-0 text-primary" />
      <h3 class="min-w-0 flex-1 truncate text-sm font-semibold text-highlighted">
        {{ columnView === 'live' ? t('kwami.live.title') : t('kwami.settingsTitle') }}
      </h3>
      <UButton
        size="xs"
        :color="columnView === 'live' ? 'neutral' : 'primary'"
        variant="soft"
        :icon="columnView === 'live' ? 'i-lucide-settings-2' : 'i-lucide-radio'"
        :label="columnView === 'live' ? t('kwami.settingsTitle') : t('kwami.live.open')"
        data-testid="kwami-column-toggle"
        @click="columnView = columnView === 'live' ? 'settings' : 'live'"
      />
    </header>

    <LazyKwamiLiveView v-if="columnView === 'live'" />

    <div
      v-else
      class="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto"
    >
      <!-- ============ AVATAR ============ -->
      <KwamiSection id="avatar" icon="i-lucide-orbit" :title="t('kwami.avatar')" :description="t('kwami.avatarDesc')" default-open>
        <KwamiRendererPicker :model-value="renderer" :supported="supported" @update:model-value="setRenderer" />
      </KwamiSection>

      <!-- ============ VOICE · SOUL ============ -->
      <KwamiVoiceSettings />
      <KwamiSoulSettings />

      <!-- ============ NON-BLOB LOOKS ============ -->
      <KwamiLookSettings
        v-if="shownRenderer !== 'blob-xyz'"
        :key="shownRenderer"
        :renderer="shownRenderer"
        :look="avatarConfig.looks[shownRenderer]"
        :presets="lookPresets[shownRenderer]"
        @set="(l: Look) => setLook(shownRenderer as LookRendererId, l)"
      />

      <!-- ============ BLOB ============ -->
      <template v-else>
      <!-- ============ PRESETS ============ -->
      <KwamiSection id="presets" icon="i-lucide-wand-sparkles" :title="t('kwami.presets')" :description="t('kwami.presetsDesc')" default-open>
        <div class="grid grid-cols-3 gap-1.5">
          <button
            v-for="preset in presets"
            :key="preset.id"
            type="button"
            class="group/preset flex flex-col items-center gap-1.5 rounded-lg border px-1 pb-2 pt-2.5 transition-all hover:-translate-y-px"
            :class="activePresetId === preset.id
              ? 'border-primary bg-primary/10 shadow-[0_4px_16px_-6px] shadow-primary/50'
              : 'border-transparent bg-elevated/60 hover:border-primary/50 hover:bg-elevated'"
            :aria-pressed="activePresetId === preset.id"
            @click="applyPreset(preset)"
          >
            <span
              class="relative grid size-8 place-items-center rounded-full shadow-md ring-1 ring-inset ring-black/15"
              :style="{ background: presetSwatch(preset) }"
              aria-hidden="true"
            >
              <UIcon :name="presetIcon(preset.icon)" class="size-3.5 text-white drop-shadow-[0_1px_2px_rgb(0_0_0/0.6)]" />
            </span>
            <span
              class="w-full truncate text-center text-[10px] font-medium"
              :class="activePresetId === preset.id ? 'text-highlighted' : 'text-muted group-hover/preset:text-default'"
            >{{ preset.name }}</span>
          </button>
        </div>
        <div class="flex gap-2 border-t border-default/60 pt-3">
          <UButton
            icon="i-lucide-dices"
            color="neutral"
            variant="outline"
            size="sm"
            block
            class="flex-1"
            :disabled="!randomizers"
            :title="t('kwami.randomizeAll')"
            @click="randomize()"
          >
            {{ t('kwami.randomize') }}
          </UButton>
          <UButton
            icon="i-lucide-rotate-ccw"
            color="neutral"
            variant="outline"
            size="sm"
            block
            class="flex-1"
            :title="t('kwami.resetTitle')"
            @click="resetBlob()"
          >
            {{ t('kwami.reset') }}
          </UButton>
        </div>
      </KwamiSection>

      <!-- ============ SKIN STYLE ============ -->
      <KwamiSection id="skin" icon="i-lucide-paintbrush" :title="t('kwami.skin')" :description="t('kwami.skinDesc')" default-open>
        <template #actions>
          <UButton
            icon="i-lucide-dices"
            color="neutral"
            variant="outline"
            size="3xs"
            square
            class="kwami-tool"
            :disabled="!orderedSkins.length"
            :aria-label="t('kwami.randomizeSection', { section: t('kwami.skin') })"
            :title="t('kwami.randomizeSection', { section: t('kwami.skin') })"
            @click="rollSkin()"
          />
        </template>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="filter in SKIN_FILTERS"
            :key="filter"
            type="button"
            class="rounded-full border px-2.5 py-0.5 text-[10px] font-medium transition-colors"
            :class="skinFilter === filter
              ? 'border-primary bg-primary/10 text-primary'
              : 'border-default text-muted hover:border-accented hover:text-default'"
            :aria-pressed="skinFilter === filter"
            @click="skinFilter = filter"
          >
            {{ t(`kwami.families.${filter}`) }} <span class="opacity-60">{{ skinCount(filter) }}</span>
          </button>
        </div>
        <p class="-mt-1 text-[10px] text-dimmed">
          {{ t('kwami.currentSkin', { name: skinName(blobConfig.skin) }) }}
        </p>
        <div class="grid grid-cols-3 gap-1.5">
          <button
            v-for="skin in visibleSkins"
            :key="skin"
            type="button"
            class="group/skin flex flex-col items-center gap-1.5 rounded-lg border px-1 pb-2 pt-2.5 transition-all hover:-translate-y-px"
            :class="blobConfig.skin === skin
              ? 'border-primary bg-primary/10 shadow-[0_4px_16px_-6px] shadow-primary/50'
              : 'border-transparent bg-elevated/60 hover:border-primary/50 hover:bg-elevated'"
            :aria-pressed="blobConfig.skin === skin"
            @click="patchBlob({ skin: skin as BlobSkinType })"
          >
            <span
              class="size-8 rounded-full shadow-md ring-1 ring-inset ring-black/15"
              :style="{ background: skinSwatch(skin, blobConfig.colors) }"
              aria-hidden="true"
            />
            <span
              class="w-full truncate text-center text-[10px] font-medium"
              :class="blobConfig.skin === skin ? 'text-highlighted' : 'text-muted group-hover/skin:text-default'"
            >{{ skinName(skin) }}</span>
          </button>
        </div>
      </KwamiSection>

      <!-- ============ COLOR PALETTE ============ -->
      <KwamiSection id="colors" icon="i-lucide-palette" :title="t('kwami.colors')" :description="t('kwami.colorsDesc')" default-open>
        <template #actions>
          <UButton
            icon="i-lucide-dices"
            color="neutral"
            variant="outline"
            size="3xs"
            square
            class="kwami-tool"
            :disabled="!randomizers"
            :aria-label="t('kwami.randomizeSection', { section: t('kwami.colors') })"
            :title="t('kwami.randomizeSection', { section: t('kwami.colors') })"
            @click="randomizers && patchBlob({ colors: randomizers.colors() })"
          />
        </template>
        <div class="grid grid-cols-3 gap-2">
          <div
            v-for="axis in AXES"
            :key="axis"
            class="flex items-center gap-2 rounded-lg bg-elevated/60 p-1.5"
          >
            <ThemesColorPopover
              :model-value="blobConfig.colors[axis]"
              swatch-class="size-7 rounded-md shadow-md"
              @update:model-value="(v: string | null) => setColor(axis, v)"
            />
            <div class="flex min-w-0 flex-col leading-tight">
              <span class="text-[10px] font-semibold uppercase text-muted">{{ axis }}</span>
              <span class="truncate font-mono text-[10px] uppercase text-dimmed">{{ blobConfig.colors[axis] }}</span>
            </div>
          </div>
        </div>
        <div class="flex flex-col gap-2 border-t border-default/60 pt-3">
          <span class="text-[10px] text-dimmed">{{ t('kwami.quickPalettes') }}</span>
          <div class="grid grid-cols-6 gap-1.5">
            <button
              v-for="id in PALETTE_IDS"
              :key="id"
              type="button"
              class="group/pal relative grid aspect-square place-items-center overflow-hidden rounded-md ring-1 ring-inset ring-black/20 transition-transform hover:scale-110"
              :style="{ background: paletteStyle(id) }"
              :title="t(`kwami.palettes.${id}`)"
              :aria-label="t(`kwami.palettes.${id}`)"
              @click="applyPalette(id)"
            >
              <UIcon :name="PALETTE_ICONS[id]" class="size-3.5 text-white drop-shadow-[0_1px_2px_rgb(0_0_0/0.7)]" />
            </button>
          </div>
        </div>
      </KwamiSection>

      <!-- ============ MATERIAL ============ -->
      <KwamiSection id="material" icon="i-lucide-shapes" :title="t('kwami.material')" :description="t('kwami.materialDesc')">
        <template #actions>
          <UButton
            icon="i-lucide-dices"
            color="neutral"
            variant="outline"
            size="3xs"
            square
            class="kwami-tool"
            :disabled="!randomizers"
            :aria-label="t('kwami.randomizeSection', { section: t('kwami.material') })"
            :title="t('kwami.randomizeSection', { section: t('kwami.material') })"
            @click="randomizers && patchBlob(randomizers.surface())"
          />
        </template>
        <KwamiSlider :label="t('kwami.opacity')" :model-value="blobConfig.opacity" :limit="L.opacity" @update:model-value="v => setScalar('opacity', v)" />
        <KwamiSlider :label="t('kwami.shininess')" :model-value="blobConfig.shininess" :limit="L.shininess" @update:model-value="v => setScalar('shininess', v)" />
        <KwamiSlider :label="t('kwami.glow')" :model-value="blobConfig.lightIntensity" :limit="L.lightIntensity" @update:model-value="v => setScalar('lightIntensity', v)" />
        <KwamiSlider :label="t('kwami.detail')" :model-value="blobConfig.resolution" :limit="L.resolution" @update:model-value="v => setScalar('resolution', v)" />
        <label class="flex items-center justify-between gap-2 rounded-lg bg-elevated/60 px-2.5 py-2">
          <span class="text-[11px] font-medium text-default">{{ t('kwami.wireframe') }}</span>
          <USwitch :model-value="blobConfig.wireframe" size="sm" @update:model-value="(v: boolean) => patchBlob({ wireframe: v })" />
        </label>
      </KwamiSection>

      <!-- ============ SIZE ============ -->
      <KwamiSection id="size" icon="i-lucide-scaling" :title="t('kwami.size')" :description="t('kwami.sizeDesc')">
        <template #actions>
          <UButton
            icon="i-lucide-dices"
            color="neutral"
            variant="outline"
            size="3xs"
            square
            class="kwami-tool"
            :disabled="!randomizers"
            :aria-label="t('kwami.randomizeSection', { section: t('kwami.size') })"
            :title="t('kwami.randomizeSection', { section: t('kwami.size') })"
            @click="randomizers && patchBlob({ scale: randomizers.scale() })"
          />
        </template>
        <KwamiSlider :label="t('kwami.scale')" :model-value="blobConfig.scale" :limit="L.scale" @update:model-value="v => setScalar('scale', v)" />
      </KwamiSection>

      <!-- ============ ORIENTATION · DEFORMATION · AMPLITUDE · SPEED · ROTATION ============ -->
      <KwamiSection
        v-for="sec in vectorSections"
        :id="sec.id"
        :key="sec.id"
        :icon="sec.icon"
        :title="sec.title"
        :description="sec.description"
      >
        <template #actions>
          <UButton
            :icon="linked[sec.field] ? 'i-lucide-link' : 'i-lucide-unlink'"
            :color="linked[sec.field] ? 'primary' : 'neutral'"
            :variant="linked[sec.field] ? 'soft' : 'outline'"
            size="3xs"
            square
            :aria-pressed="linked[sec.field]"
            :aria-label="t('kwami.link')"
            :title="t('kwami.link')"
            @click="toggleLink(sec.field)"
          />
          <UButton
            icon="i-lucide-dices"
            color="neutral"
            variant="outline"
            size="3xs"
            square
            class="kwami-tool"
            :disabled="!randomizers"
            :aria-label="t('kwami.randomizeSection', { section: sec.title })"
            :title="t('kwami.randomizeSection', { section: sec.title })"
            @click="rollVector(sec.field)"
          />
        </template>
        <div
          class="flex flex-col gap-3"
          :class="linked[sec.field] ? 'rounded-lg border border-primary/25 bg-primary/5 p-2.5' : ''"
        >
          <template v-if="linked[sec.field]">
            <KwamiSlider
              :label="t('kwami.axesLinked')"
              :model-value="blobConfig[sec.field].x"
              :limit="L[sec.field]"
              :unit="sec.unit"
              :aria-label="`${sec.title} ${t('kwami.axesLinked')}`"
              @update:model-value="v => setAxis(sec.field, 'x', v)"
            />
          </template>
          <template v-else>
            <KwamiSlider
              v-for="axis in AXES"
              :key="axis"
              :label="t('kwami.axis', { axis: axis.toUpperCase() })"
              :model-value="blobConfig[sec.field][axis]"
              :limit="L[sec.field]"
              :unit="sec.unit"
              :aria-label="`${sec.title} ${axis.toUpperCase()}`"
              @update:model-value="v => setAxis(sec.field, axis, v)"
            />
          </template>
        </div>
      </KwamiSection>

      <!-- ============ IDLE BREATHING ============ -->
      <KwamiSection id="breathing" icon="i-lucide-wind" :title="t('kwami.breathing')" :description="t('kwami.breathingDesc')">
        <template #actions>
          <UButton
            icon="i-lucide-dices"
            color="neutral"
            variant="outline"
            size="3xs"
            square
            class="kwami-tool"
            :disabled="!randomizers"
            :aria-label="t('kwami.randomizeSection', { section: t('kwami.breathing') })"
            :title="t('kwami.randomizeSection', { section: t('kwami.breathing') })"
            @click="randomizers && patchBlob({ breathing: randomizers.breathing() })"
          />
        </template>
        <KwamiSlider :label="t('kwami.breathingIntensity')" :model-value="blobConfig.breathing" :limit="L.breathing" @update:model-value="v => setScalar('breathing', v)" />
      </KwamiSection>

      <!-- ============ CLICK ACTIONS ============ -->
      <KwamiSection id="clicks" icon="i-lucide-mouse-pointer-click" :title="t('kwami.clickActions')" :description="t('kwami.clickActionsDesc')">
        <div
          v-for="row in clickRows"
          :key="row.key"
          class="flex flex-col gap-2 rounded-lg bg-elevated/60 p-2.5"
        >
          <label class="flex items-center gap-2">
            <UIcon :name="row.icon" class="size-4 shrink-0 text-primary" />
            <span class="flex-1 text-[11px] font-medium text-default">{{ row.label }}</span>
            <USwitch
              :model-value="blobConfig.interaction[row.key].enabled"
              size="sm"
              @update:model-value="(v: boolean) => interactionPatch(row.key, { enabled: v })"
            />
          </label>
          <div v-if="blobConfig.interaction[row.key].enabled" class="flex items-center gap-1.5 border-t border-default/60 pt-2">
            <USelect
              :model-value="blobConfig.interaction[row.key].action"
              :items="actionItems"
              value-key="value"
              size="xs"
              class="min-w-0 flex-1"
              :aria-label="t('kwami.actionFor', { gesture: row.label })"
              @update:model-value="(v: BlobAction) => interactionPatch(row.key, { action: v })"
            />
            <UButton
              icon="i-lucide-play"
              color="primary"
              variant="soft"
              size="xs"
              square
              :disabled="!avatar || blobConfig.interaction[row.key].action === 'none'"
              :aria-label="t('kwami.testAction')"
              :title="t('kwami.testAction')"
              @click="runAction(blobConfig.interaction[row.key].action)"
            />
          </div>
        </div>
      </KwamiSection>

      <!-- ============ HOVER ============ -->
      <KwamiSection id="hover" icon="i-lucide-mouse-pointer" :title="t('kwami.hover')" :description="t('kwami.hoverDesc')">
        <div class="flex flex-col gap-2 rounded-lg bg-elevated/60 p-2.5">
          <label class="flex items-center gap-2">
            <UIcon name="i-lucide-mouse-pointer" class="size-4 shrink-0 text-primary" />
            <span class="flex-1 text-[11px] font-medium text-default">{{ t('kwami.hoverEnable') }}</span>
            <USwitch
              :model-value="blobConfig.interaction.hover.enabled"
              size="sm"
              @update:model-value="(v: boolean) => interactionPatch('hover', { enabled: v })"
            />
          </label>
          <div v-if="blobConfig.interaction.hover.enabled" class="flex flex-col gap-2 border-t border-default/60 pt-2">
            <label class="flex items-center justify-between gap-2">
              <span class="text-[11px] text-muted">{{ t('kwami.hoverHighlight') }}</span>
              <USwitch
                :model-value="blobConfig.interaction.hover.highlight"
                size="sm"
                @update:model-value="(v: boolean) => interactionPatch('hover', { highlight: v })"
              />
            </label>
            <div class="flex items-center justify-between gap-2">
              <span class="text-[11px] text-muted">{{ t('kwami.hoverCursor') }}</span>
              <USelect
                :model-value="blobConfig.interaction.hover.cursor"
                :items="cursorItems"
                value-key="value"
                size="xs"
                class="w-32"
                :aria-label="t('kwami.hoverCursor')"
                @update:model-value="(v: typeof BLOB_CURSORS[number]) => interactionPatch('hover', { cursor: v })"
              />
            </div>
          </div>
        </div>
      </KwamiSection>

      <!-- ============ DRAG ============ -->
      <KwamiSection id="drag" icon="i-lucide-hand-grab" :title="t('kwami.drag')" :description="t('kwami.dragDesc')">
        <div class="flex flex-col gap-2 rounded-lg bg-elevated/60 p-2.5">
          <label class="flex items-center gap-2">
            <UIcon name="i-lucide-hand-grab" class="size-4 shrink-0 text-primary" />
            <span class="flex-1 text-[11px] font-medium text-default">{{ t('kwami.dragEnable') }}</span>
            <USwitch
              :model-value="blobConfig.interaction.drag.enabled"
              size="sm"
              @update:model-value="(v: boolean) => interactionPatch('drag', { enabled: v })"
            />
          </label>
          <div v-if="blobConfig.interaction.drag.enabled" class="border-t border-default/60 pt-2">
            <KwamiSlider
              :label="t('kwami.sensitivity')"
              :model-value="blobConfig.interaction.drag.sensitivity"
              :limit="INTERACTION_LIMITS.dragSensitivity"
              @update:model-value="v => interactionPatch('drag', { sensitivity: v })"
            />
          </div>
        </div>
      </KwamiSection>

      <!-- ============ TOUCH PHYSICS ============ -->
      <KwamiSection id="touch" icon="i-lucide-pointer" :title="t('kwami.touch')" :description="t('kwami.touchDesc')">
        <template #actions>
          <UButton
            icon="i-lucide-dices"
            color="neutral"
            variant="outline"
            size="3xs"
            square
            class="kwami-tool"
            :disabled="!randomizers"
            :aria-label="t('kwami.randomizeSection', { section: t('kwami.touch') })"
            :title="t('kwami.randomizeSection', { section: t('kwami.touch') })"
            @click="rollTouch()"
          />
        </template>
        <KwamiSlider
          :label="t('kwami.touchStrength')"
          :model-value="blobConfig.interaction.touch.strength"
          :limit="INTERACTION_LIMITS.touchStrength"
          @update:model-value="v => interactionPatch('touch', { strength: v })"
        />
        <KwamiSlider
          :label="t('kwami.touchDuration')"
          :model-value="blobConfig.interaction.touch.duration"
          :limit="INTERACTION_LIMITS.touchDuration"
          unit=" ms"
          @update:model-value="v => interactionPatch('touch', { duration: v })"
        />
        <KwamiSlider
          :label="t('kwami.touchPoints')"
          :model-value="blobConfig.interaction.touch.maxPoints"
          :limit="INTERACTION_LIMITS.touchPoints"
          @update:model-value="v => interactionPatch('touch', { maxPoints: v })"
        />
      </KwamiSection>

      <!-- ============ CURSOR FOLLOW ============ -->
      <KwamiSection id="follow" icon="i-lucide-locate" :title="t('kwami.follow')" :description="t('kwami.followDesc')">
        <template #actions>
          <UButton
            icon="i-lucide-dices"
            color="neutral"
            variant="outline"
            size="3xs"
            square
            class="kwami-tool"
            :aria-label="t('kwami.randomizeSection', { section: t('kwami.follow') })"
            :title="t('kwami.randomizeSection', { section: t('kwami.follow') })"
            @click="rollFollow()"
          />
        </template>
        <div class="flex flex-col gap-2 rounded-lg bg-elevated/60 p-2.5">
          <label class="flex items-center gap-2">
            <UIcon name="i-lucide-locate" class="size-4 shrink-0 text-primary" />
            <span class="flex-1 text-[11px] font-medium text-default">{{ t('kwami.followEnable') }}</span>
            <USwitch
              :model-value="blobConfig.interaction.cursorFollow.enabled"
              size="sm"
              @update:model-value="(v: boolean) => interactionPatch('cursorFollow', { enabled: v })"
            />
          </label>
          <div v-if="blobConfig.interaction.cursorFollow.enabled" class="border-t border-default/60 pt-2">
            <KwamiSlider
              :label="t('kwami.sensitivity')"
              :model-value="blobConfig.interaction.cursorFollow.sensitivity"
              :limit="INTERACTION_LIMITS.followSensitivity"
              @update:model-value="v => interactionPatch('cursorFollow', { sensitivity: v })"
            />
          </div>
        </div>
      </KwamiSection>
      </template>

      <!-- ============ SCENE · METRICS ============ -->
      <KwamiSceneSettings />
      <KwamiMetrics />
    </div>
    </div>
  </div>
</template>

<style scoped>
/* kwami-app's dice: a little twist on hover, so a re-roll feels like a throw. */
.kwami-tool {
  transition: transform 150ms ease, color 150ms ease, border-color 150ms ease;
}
.kwami-tool:not(:disabled):hover {
  transform: rotate(15deg) scale(1.1);
  color: var(--ui-primary);
  border-color: color-mix(in oklab, var(--ui-primary) 60%, transparent);
}
</style>
