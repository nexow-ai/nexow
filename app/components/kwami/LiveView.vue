<script setup lang="ts">
// Kwami's conversation, live, as a tree you can orbit (~/kwami/chatTree): the spine of turns
// climbing down a helix, every action Kwami took fanning out from the answer that took it.
// New turns and steps grow in as they happen; a running step pulses; tap a node to read it.
//
// three.js is loaded here, behind a dynamic import (the panel's own rule — see KwamiBody's
// header: a static `three` import anywhere reachable would land in the entry chunk). Labels
// are plain HTML projected onto the scene each frame — crisp text in the app's own font, no
// extra renderer. The scene draws ONLY when something moves (a drag, a new node growing in,
// a running step's pulse, the camera following the newest node); otherwise the loop stops.
import type { CopilotMessage } from '~/copilot/copilotTypes'
import { buildChatTree, layoutChatTree, type ChatTreeNode, type Vec3 } from '~/kwami/chatTree'

const { t } = useI18n({ useScope: 'global' })
const voice = useKwamiVoice()
const copilot = useCopilot()

// Kwami's own thread; before its first spoken turn binds one, the thread on screen (the one a
// session would start in).
const conversationId = computed(() => voice.conversationId.value ?? copilot.activeId.value ?? null)
const messages = computed<CopilotMessage[]>(() => (conversationId.value ? copilot.messagesOf(conversationId.value) : []))
const nodes = computed(() => buildChatTree(messages.value))
const positions = computed(() => layoutChatTree(nodes.value))

const selectedId = ref<string | null>(null)
const selected = computed(() => nodes.value.find((n) => n.id === selectedId.value) ?? null)
const hoveredId = ref<string | null>(null)
/** Keep the newest node in view as the conversation grows. Dragging hands control back. */
const follow = ref(true)

const host = ref<HTMLElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
const labelEls = new Map<string, HTMLElement>()
function labelRef(id: string) {
  return (el: unknown) => {
    if (el instanceof HTMLElement) labelEls.set(id, el)
    else labelEls.delete(id)
  }
}

const reducedMotion = import.meta.client && typeof matchMedia === 'function'
  && matchMedia('(prefers-reduced-motion: reduce)').matches

// ---- three ---------------------------------------------------------------------------------
type Three = typeof import('three')
let THREE: Three | null = null
let renderer: import('three').WebGLRenderer | null = null
let scene: import('three').Scene | null = null
let camera: import('three').PerspectiveCamera | null = null
let edges: import('three').LineSegments | null = null
let sphere: import('three').SphereGeometry | null = null
const meshes = new Map<string, { mesh: import('three').Mesh; born: number }>()
const materials = new Map<string, import('three').MeshStandardMaterial>()
const failed = ref(false)

// Orbit state: the camera circles `target` at `radius`, angles `theta` (around Y) / `phi`.
const target = { x: 0, y: 0, z: 0 }
const aim = { x: 0, y: 0, z: 0 }
let theta = 0.9
let phi = 1.15
let radius = 14

let raf = 0
let lastFrame = 0
let dirty = true

/** A theme colour (any CSS syntax, oklch included) as something three can read. */
function cssColor(value: string, fallback: string): string {
  if (!import.meta.client) return fallback
  try {
    const c = document.createElement('canvas')
    c.width = c.height = 1
    const g = c.getContext('2d')
    if (!g) return fallback
    g.fillStyle = fallback
    g.fillStyle = value
    g.fillRect(0, 0, 1, 1)
    const [r, gg, b] = g.getImageData(0, 0, 1, 1).data
    return `rgb(${r}, ${gg}, ${b})`
  } catch {
    return fallback
  }
}

function kindColor(kind: ChatTreeNode['kind'], status?: ChatTreeNode['status']): string {
  if (status === 'error' || kind === 'error') return '#ef4444'
  switch (kind) {
    case 'user': return cssColor(getComputedStyle(document.documentElement).getPropertyValue('--ui-primary').trim() || '#22c55e', '#22c55e')
    case 'assistant': return '#a78bfa'
    case 'search': return '#38bdf8'
    case 'summary': return '#94a3b8'
    default: return '#f59e0b'
  }
}

function materialFor(n: ChatTreeNode): import('three').MeshStandardMaterial {
  const key = `${n.kind}:${n.status === 'error' ? 'error' : 'ok'}`
  let m = materials.get(key)
  if (!m && THREE) {
    const color = new THREE.Color(kindColor(n.kind, n.status))
    m = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.55, roughness: 0.35, metalness: 0.1 })
    materials.set(key, m)
  }
  return m!
}

function nodeScale(n: ChatTreeNode): number {
  if (n.kind === 'user' || n.kind === 'assistant' || n.kind === 'summary') return 0.34
  return 0.22
}

function wake(): void {
  dirty = true
  if (!raf && renderer) raf = requestAnimationFrame(frame)
}

/** Bring the scene in line with the tree: add new nodes, refresh changed ones, drop gone ones. */
function syncScene(): void {
  if (!THREE || !scene || !sphere) return
  const now = performance.now()
  const seen = new Set<string>()
  for (const n of nodes.value) {
    seen.add(n.id)
    const p = positions.value.get(n.id)
    if (!p) continue
    let entry = meshes.get(n.id)
    if (!entry) {
      const mesh = new THREE.Mesh(sphere, materialFor(n))
      mesh.userData.id = n.id
      mesh.position.set(p.x, p.y, p.z)
      mesh.scale.setScalar(reducedMotion ? nodeScale(n) : 0.001)
      scene.add(mesh)
      entry = { mesh, born: now }
      meshes.set(n.id, entry)
    } else {
      entry.mesh.material = materialFor(n)
      entry.mesh.position.set(p.x, p.y, p.z)
    }
  }
  for (const [id, entry] of meshes) {
    if (seen.has(id)) continue
    scene.remove(entry.mesh)
    meshes.delete(id)
  }
  // The branches: one segment per parent→child.
  const pts: number[] = []
  for (const n of nodes.value) {
    if (!n.parentId) continue
    const a = positions.value.get(n.parentId)
    const b = positions.value.get(n.id)
    if (a && b) pts.push(a.x, a.y, a.z, b.x, b.y, b.z)
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
  if (edges) {
    edges.geometry.dispose()
    edges.geometry = geo
  } else {
    edges = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x8b93a7, transparent: true, opacity: 0.45 }))
    scene.add(edges)
  }
  wake()
}

function newestPosition(): Vec3 | null {
  const last = nodes.value[nodes.value.length - 1]
  return last ? positions.value.get(last.id) ?? null : null
}

function placeCamera(): void {
  if (!camera) return
  camera.position.set(
    target.x + radius * Math.sin(phi) * Math.cos(theta),
    target.y + radius * Math.cos(phi),
    target.z + radius * Math.sin(phi) * Math.sin(theta)
  )
  camera.lookAt(target.x, target.y, target.z)
}

/** One frame: ease the camera, grow/pulse nodes, project labels, draw. */
function frame(ts: number): void {
  raf = 0
  if (!renderer || !scene || !camera || !THREE) return
  const dt = Math.min(64, ts - (lastFrame || ts))
  lastFrame = ts
  let moving = false

  // Ease the orbit target toward its aim (following the newest node).
  const k = reducedMotion ? 1 : 1 - Math.pow(0.001, dt / 1000)
  for (const axis of ['x', 'y', 'z'] as const) {
    const d = aim[axis] - target[axis]
    if (Math.abs(d) > 0.001) {
      target[axis] += d * k
      moving = true
    } else {
      target[axis] = aim[axis]
    }
  }
  placeCamera()

  const now = performance.now()
  for (const n of nodes.value) {
    const entry = meshes.get(n.id)
    if (!entry) continue
    const base = nodeScale(n) * (n.id === hoveredId.value || n.id === selectedId.value ? 1.35 : 1)
    let s = base
    if (!reducedMotion) {
      const grow = Math.min(1, (now - entry.born) / 450)
      if (grow < 1) moving = true
      s = base * (1 - Math.pow(1 - grow, 3))
      if (n.status === 'running') {
        s *= 1 + 0.18 * Math.sin(now / 160)
        moving = true
      }
    }
    entry.mesh.scale.setScalar(s)
  }

  renderer.render(scene, camera)
  projectLabels()

  if (moving || dirty) {
    dirty = false
    raf = requestAnimationFrame(frame)
  }
}

const tmp = { v: null as import('three').Vector3 | null }
function projectLabels(): void {
  if (!camera || !THREE || !canvas.value) return
  const w = canvas.value.clientWidth
  const h = canvas.value.clientHeight
  tmp.v ??= new THREE.Vector3()
  for (const n of nodes.value) {
    const el = labelEls.get(n.id)
    const p = positions.value.get(n.id)
    if (!el || !p) continue
    tmp.v.set(p.x, p.y, p.z).project(camera)
    const behind = tmp.v.z > 1
    const x = (tmp.v.x * 0.5 + 0.5) * w
    const y = (-tmp.v.y * 0.5 + 0.5) * h
    const off = behind || x < -80 || x > w + 80 || y < -40 || y > h + 40
    el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, 14px)`
    // Farther nodes fade; actions only show their caption up close or when picked.
    const depth = Math.min(1, Math.max(0, (tmp.v.z - 0.9) * 10))
    const spine = n.kind !== 'action' && n.kind !== 'search' && n.kind !== 'error'
    const focus = n.id === hoveredId.value || n.id === selectedId.value
    el.style.opacity = off ? '0' : String(focus ? 1 : Math.max(0.15, (spine ? 1 : 0.8) - depth))
  }
}

// ---- Interaction ---------------------------------------------------------------------------
let dragging = false
let dragMoved = false
let lastX = 0
let lastY = 0

function onPointerDown(e: PointerEvent): void {
  dragging = true
  dragMoved = false
  lastX = e.clientX
  lastY = e.clientY
  ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
}

function onPointerMove(e: PointerEvent): void {
  if (dragging) {
    const dx = e.clientX - lastX
    const dy = e.clientY - lastY
    if (Math.abs(dx) + Math.abs(dy) > 2) dragMoved = true
    lastX = e.clientX
    lastY = e.clientY
    theta += dx * 0.008
    phi = Math.min(Math.PI - 0.15, Math.max(0.15, phi - dy * 0.008))
    if (dragMoved) follow.value = false
    wake()
    return
  }
  hoveredId.value = pick(e)
  wake()
}

function onPointerUp(e: PointerEvent): void {
  if (!dragging) return
  dragging = false
  if (!dragMoved) selectedId.value = pick(e)
  wake()
}

function onWheel(e: WheelEvent): void {
  e.preventDefault()
  radius = Math.min(60, Math.max(4, radius * Math.exp(e.deltaY * 0.0012)))
  wake()
}

let raycaster: import('three').Raycaster | null = null
function pick(e: PointerEvent): string | null {
  if (!THREE || !camera || !canvas.value) return null
  const r = canvas.value.getBoundingClientRect()
  const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1)
  raycaster ??= new THREE.Raycaster()
  raycaster.setFromCamera(ndc, camera)
  const hit = raycaster.intersectObjects([...meshes.values()].map((m) => m.mesh), false)[0]
  return (hit?.object.userData.id as string | undefined) ?? null
}

/** Back to the newest node, and keep following it. */
function recenter(): void {
  follow.value = true
  const p = newestPosition()
  if (p) Object.assign(aim, p)
  wake()
}

function focusNode(id: string): void {
  const p = positions.value.get(id)
  if (!p) return
  follow.value = false
  Object.assign(aim, p)
  selectedId.value = id
  wake()
}

// ---- Lifecycle -----------------------------------------------------------------------------
let resizeObserver: ResizeObserver | null = null

function resize(): void {
  if (!renderer || !camera || !host.value) return
  const { clientWidth: w, clientHeight: h } = host.value
  if (!w || !h) return
  renderer.setSize(w, h, false)
  camera.aspect = w / h
  camera.updateProjectionMatrix()
  wake()
}

onMounted(async () => {
  try {
    THREE = await import('three')
  } catch {
    failed.value = true
    return
  }
  if (!canvas.value || !host.value) return
  try {
    renderer = new THREE.WebGLRenderer({ canvas: canvas.value, antialias: true, alpha: true })
  } catch {
    failed.value = true
    return
  }
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
  scene = new THREE.Scene()
  camera = new THREE.PerspectiveCamera(45, 1, 0.1, 400)
  scene.add(new THREE.AmbientLight(0xffffff, 0.55))
  const key = new THREE.DirectionalLight(0xffffff, 1.1)
  key.position.set(6, 10, 8)
  scene.add(key)
  sphere = new THREE.SphereGeometry(1, 24, 16)
  const p = newestPosition()
  if (p) {
    Object.assign(aim, p)
    Object.assign(target, p)
  }
  syncScene()
  resize()
  resizeObserver = new ResizeObserver(resize)
  resizeObserver.observe(host.value)
})

watch([nodes, positions], () => {
  syncScene()
  if (follow.value) {
    const p = newestPosition()
    if (p) Object.assign(aim, p)
  }
})
watch([selectedId, hoveredId], () => wake())
// Labels mount after the node list changes; project them on the next frame.
watch(() => nodes.value.length, () => nextTick(wake))

onBeforeUnmount(() => {
  if (raf) cancelAnimationFrame(raf)
  resizeObserver?.disconnect()
  edges?.geometry.dispose()
  ;(edges?.material as import('three').Material | undefined)?.dispose()
  sphere?.dispose()
  for (const m of materials.values()) m.dispose()
  renderer?.dispose()
  meshes.clear()
  renderer = null
})

function kindLabel(n: ChatTreeNode): string {
  return t(`kwami.live.kind.${n.kind}`)
}
</script>

<template>
  <div class="kwami-live relative flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="kwami-live-view">
    <div ref="host" class="kwami-live-stage relative min-h-0 flex-1 overflow-hidden">
      <canvas
        ref="canvas"
        class="block size-full touch-none"
        :class="hoveredId ? 'cursor-pointer' : 'cursor-grab'"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointerleave="hoveredId = null"
        @wheel="onWheel"
      />

      <!-- Labels, projected onto the scene each frame. -->
      <div class="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <span
          v-for="n in nodes"
          :key="n.id"
          :ref="labelRef(n.id)"
          class="kwami-live-label absolute left-0 top-0 max-w-44 truncate rounded-full px-2 py-0.5 text-[10px] font-medium"
          :class="[`kwami-live-label--${n.kind}`, n.status === 'running' ? 'is-running' : '']"
          style="opacity: 0"
        >{{ n.label || kindLabel(n) }}</span>
      </div>

      <!-- Nothing to draw yet. -->
      <div v-if="!nodes.length || failed" class="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center">
        <UIcon :name="failed ? 'i-lucide-triangle-alert' : 'i-lucide-git-branch'" class="size-6 text-white/50" />
        <p class="max-w-64 text-xs text-white/70">{{ failed ? t('kwami.live.failed') : t('kwami.live.empty') }}</p>
      </div>

      <!-- Controls: back to the newest node; a legend of what the colours mean. -->
      <div v-if="nodes.length" class="absolute right-2 top-2 flex items-center gap-1">
        <UButton
          size="xs"
          color="neutral"
          variant="soft"
          :icon="follow ? 'i-lucide-locate-fixed' : 'i-lucide-locate'"
          :label="follow ? t('kwami.live.following') : t('kwami.live.follow')"
          data-testid="kwami-live-follow"
          @click="recenter"
        />
      </div>
      <div v-if="nodes.length" class="kwami-live-legend absolute bottom-2 left-2 flex flex-wrap gap-x-2.5 gap-y-1 text-[10px] text-white/70">
        <span v-for="k in ['user', 'assistant', 'action', 'search', 'error'] as const" :key="k" class="flex items-center gap-1">
          <span class="size-2 rounded-full" :class="`kwami-live-dot--${k}`" />{{ t(`kwami.live.kind.${k}`) }}
        </span>
      </div>
    </div>

    <!-- The node you tapped: everything it says or did. -->
    <div v-if="selected" class="kwami-live-detail shrink-0 border-t border-default bg-default/95 p-3" data-testid="kwami-live-detail">
      <div class="flex items-center gap-2">
        <UIcon :name="selected.icon" class="size-4 shrink-0 text-primary" />
        <span class="min-w-0 flex-1 truncate text-xs font-semibold text-highlighted">{{ selected.label || kindLabel(selected) }}</span>
        <UBadge v-if="selected.status" size="sm" variant="subtle" :color="selected.status === 'error' ? 'error' : selected.status === 'running' ? 'warning' : 'success'" :label="t(`kwami.live.status.${selected.status}`)" />
        <UButton size="3xs" color="neutral" variant="ghost" icon="i-lucide-crosshair" :aria-label="t('kwami.live.focus')" @click="focusNode(selected.id)" />
        <UButton size="3xs" color="neutral" variant="ghost" icon="i-lucide-x" :aria-label="t('kwami.live.close')" @click="selectedId = null" />
      </div>
      <p class="mt-1 text-[10px] uppercase tracking-wide text-dimmed">
        {{ kindLabel(selected) }}<template v-if="selected.voice"> · {{ t('kwami.live.spoken') }}</template><template v-if="selected.detail?.durationMs"> · {{ Math.round(selected.detail.durationMs / 100) / 10 }}s</template>
      </p>
      <div class="mt-1.5 max-h-36 overflow-y-auto text-xs leading-relaxed text-default">
        <p v-if="selected.text" class="whitespace-pre-wrap break-words">{{ selected.text }}</p>
        <template v-if="selected.detail?.input">
          <p class="mt-1.5 text-[10px] font-semibold uppercase tracking-wide text-dimmed">{{ t('kwami.live.input') }}</p>
          <pre class="mt-0.5 whitespace-pre-wrap break-all rounded bg-elevated p-1.5 font-mono text-[10px]">{{ selected.detail.input }}</pre>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.kwami-live-stage {
  background:
    radial-gradient(120% 80% at 50% 0%, color-mix(in oklch, var(--ui-primary) 18%, #0b0f1a) 0%, #070a12 60%);
}
.kwami-live-label {
  color: #e5e7eb;
  background: rgb(15 23 42 / 0.72);
  box-shadow: 0 0 0 1px rgb(255 255 255 / 0.08);
  transition: opacity 0.2s ease;
  will-change: transform;
}
.kwami-live-label--user { color: color-mix(in oklch, var(--ui-primary) 70%, white); }
.kwami-live-label--assistant { color: #ddd6fe; }
.kwami-live-label--action { color: #fde68a; }
.kwami-live-label--search { color: #bae6fd; }
.kwami-live-label--error { color: #fecaca; }
.kwami-live-label.is-running { box-shadow: 0 0 0 1px rgb(245 158 11 / 0.6); }
.kwami-live-dot--user { background: var(--ui-primary); }
.kwami-live-dot--assistant { background: #a78bfa; }
.kwami-live-dot--action { background: #f59e0b; }
.kwami-live-dot--search { background: #38bdf8; }
.kwami-live-dot--error { background: #ef4444; }
</style>
