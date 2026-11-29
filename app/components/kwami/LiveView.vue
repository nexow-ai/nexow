<script setup lang="ts">
// Kwami's conversation, live, as a tree you can orbit (~/kwami/chatTree): the spine of turns
// climbing down a helix, every action Kwami took fanning out from the answer that took it.
// New turns and steps grow in as they happen; a running step pulses; tap a node to read it.
//
// Each EXCHANGE (a question, its answer and every action it took) folds into ONE node you can
// open. The wheel TRAVELS: it slides the camera down the helix through the history and never
// touches the view angle, so the 3D perspective holds (Ctrl+wheel / pinch zooms, drag orbits).
// Hovering a node floats a glass card with what it holds.
//
// three.js is loaded here, behind a dynamic import (the panel's own rule — see KwamiBody's
// header: a static `three` import anywhere reachable would land in the entry chunk). Labels
// are plain HTML projected onto the scene each frame — crisp text in the app's own font, no
// extra renderer. The scene draws ONLY when something moves (a drag, a new node growing in,
// a running step's pulse, the camera following the newest node); otherwise the loop stops.
import type { CopilotMessage } from '~/copilot/copilotTypes'
import {
  SCROLL_PER_PX, buildChatTree, clampScroll, groupAnchor, groupChatTree, layoutChatTree, travelAim, wheelPixels,
  type ChatGroup, type ChatNodeKind, type ChatNodeStatus, type ChatTreeNode, type Vec3
} from '~/kwami/chatTree'

const { t } = useI18n({ useScope: 'global' })
const voice = useKwamiVoice()
const copilot = useCopilot()

// Kwami's own thread: the call's, else the one it last talked in (still in History, whatever
// Copilot has opened since; before that was remembered, the newest thread with a spoken turn),
// else the thread on screen (the one a call would start in).
const conversationId = computed(() => {
  const saved = copilot.conversations.value
  const last = voice.lastConversationId.value
  const kept = last && saved.some((c) => c.id === last)
    ? last
    : saved.find((c) => c.messages?.some((m) => m.via === 'voice'))?.id ?? null
  return voice.conversationId.value ?? kept ?? copilot.activeId.value ?? null
})
// A thread this tab hasn't opened has no transcript in memory yet: load it (not on screen).
watch(conversationId, (id) => { if (id) void copilot.sessionFor(id) }, { immediate: true })
const messages = computed<CopilotMessage[]>(() => (conversationId.value ? copilot.messagesOf(conversationId.value) : []))
const nodes = computed(() => buildChatTree(messages.value))
const positions = computed(() => layoutChatTree(nodes.value))
const groups = computed(() => groupChatTree(nodes.value))

// ---- What the scene shows: one node per exchange, or its own nodes once opened ----------------
/** Exchanges the user opened / folded by hand. The newest one is open unless folded. */
const openIds = ref<Set<string>>(new Set())
const closedIds = ref<Set<string>>(new Set())
const newestGroupId = computed(() => groups.value[groups.value.length - 1]?.id ?? null)
function isOpen(g: ChatGroup): boolean {
  return openIds.value.has(g.id) || (g.id === newestGroupId.value && !closedIds.value.has(g.id))
}

interface SceneItem {
  id: string
  kind: ChatNodeKind | 'group'
  status?: ChatNodeStatus
  pos: Vec3
  label: string
  node?: ChatTreeNode
  group?: ChatGroup
  /** Collapsed groups: what the badge counts. */
  extra: number
}
const items = computed<SceneItem[]>(() => {
  const byId = new Map(nodes.value.map((n) => [n.id, n]))
  const out: SceneItem[] = []
  for (const g of groups.value) {
    if (isOpen(g)) {
      for (const id of g.nodeIds) {
        const n = byId.get(id)
        const pos = positions.value.get(id)
        if (n && pos) out.push({ id, kind: n.kind, status: n.status, pos, label: n.label, node: n, extra: 0 })
      }
    } else {
      out.push({
        id: g.id,
        kind: 'group',
        status: g.status,
        pos: groupAnchor(g),
        label: g.label,
        group: g,
        extra: g.actionIds.length
      })
    }
  }
  return out
})
const groupOfNode = computed(() => {
  const m = new Map<string, ChatGroup>()
  for (const g of groups.value) for (const id of g.nodeIds) m.set(id, g)
  return m
})
/** The exchange the selected node belongs to (the detail panel can fold it). */
const selectedGroup = computed(() => (selected.value ? groupOfNode.value.get(selected.value.id) ?? null : null))
/** Every node's stand-in in the scene: itself when open, its group when folded. */
const repOf = computed(() => {
  const m = new Map<string, string>()
  for (const g of groups.value) {
    const folded = !isOpen(g)
    for (const id of g.nodeIds) m.set(id, folded ? g.id : id)
  }
  return m
})

const selectedId = ref<string | null>(null)
const selected = computed(() => nodes.value.find((n) => n.id === selectedId.value) ?? null)
const hoveredId = ref<string | null>(null)
/** Keep the newest exchange in view as the conversation grows. Scrolling away hands control back. */
const follow = ref(true)
/** Where the camera is along the exchanges (fractional; the newest is `groups.length - 1`). */
const scroll = ref(0)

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
const DEFAULT_RADIUS = 14
let radius = DEFAULT_RADIUS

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

function kindColor(kind: SceneItem['kind'], status?: ChatNodeStatus): string {
  if (status === 'error' || kind === 'error') return '#ef4444'
  if (kind === 'group') return status === 'running' ? '#f59e0b' : '#818cf8'
  switch (kind) {
    case 'user': return cssColor(getComputedStyle(document.documentElement).getPropertyValue('--ui-primary').trim() || '#22c55e', '#22c55e')
    case 'assistant': return '#a78bfa'
    case 'search': return '#38bdf8'
    case 'summary': return '#94a3b8'
    default: return '#f59e0b'
  }
}

function materialFor(n: SceneItem): import('three').MeshStandardMaterial {
  const key = `${n.kind}:${n.kind === 'group' ? n.status : n.status === 'error' ? 'error' : 'ok'}`
  let m = materials.get(key)
  if (!m && THREE) {
    const color = new THREE.Color(kindColor(n.kind, n.status))
    m = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.55, roughness: 0.35, metalness: 0.1 })
    materials.set(key, m)
  }
  return m!
}

function nodeScale(n: SceneItem): number {
  if (n.kind === 'group') return 0.5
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
  for (const n of items.value) {
    seen.add(n.id)
    const p = n.pos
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
  // Every parent→child link, drawn between what is on screen for each end (a folded exchange
  // stands in for all its nodes; links inside it vanish).
  const pts: number[] = []
  const at = new Map(items.value.map((i) => [i.id, i.pos]))
  const drawn = new Set<string>()
  for (const n of nodes.value) {
    if (!n.parentId) continue
    const from = repOf.value.get(n.parentId)
    const to = repOf.value.get(n.id)
    if (!from || !to || from === to) continue
    const key = `${from}>${to}`
    if (drawn.has(key)) continue
    drawn.add(key)
    const a = at.get(from)
    const b = at.get(to)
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

/** Aim the camera at the point `scroll` stands for along the exchanges. */
function aimAtScroll(): void {
  const p = travelAim(scroll.value, groups.value)
  if (p) Object.assign(aim, p)
  wake()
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
  for (const n of items.value) {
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
  for (const n of items.value) {
    const el = labelEls.get(n.id)
    const p = n.pos
    if (!el) continue
    tmp.v.set(p.x, p.y, p.z).project(camera)
    const behind = tmp.v.z > 1
    const x = (tmp.v.x * 0.5 + 0.5) * w
    const y = (-tmp.v.y * 0.5 + 0.5) * h
    const off = behind || x < -80 || x > w + 80 || y < -40 || y > h + 40
    el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, 14px)`
    // Farther nodes fade; actions only show their caption up close or when picked.
    const cam = camera.position
    const rel = Math.hypot(p.x - cam.x, p.y - cam.y, p.z - cam.z) / radius
    const depth = Math.min(1, Math.max(0, (rel - 1.15) / 1.3))
    const spine = n.kind !== 'action' && n.kind !== 'search' && n.kind !== 'error'
    const focus = n.id === hoveredId.value || n.id === selectedId.value
    el.style.opacity = off ? '0' : String(focus ? 1 : Math.max(0.15, (spine ? 1 : 0.8) - depth))
  }
  placeCard(w, h)
}

/** The glass card rides the hovered node: under it (or over it), clamped to stay in the stage. */
function placeCard(w: number, h: number): void {
  const el = cardEl.value
  const item = hovered.value
  if (!el || !item || !camera || !THREE) return
  tmp.v ??= new THREE.Vector3()
  tmp.v.set(item.pos.x, item.pos.y, item.pos.z).project(camera)
  const x = (tmp.v.x * 0.5 + 0.5) * w
  const y = (-tmp.v.y * 0.5 + 0.5) * h
  const cw = el.offsetWidth
  const ch = el.offsetHeight
  // Below the node (past its caption), or above when there is no room: never over it.
  let top = y + 40
  if (top + ch > h - 8) top = y - 20 - ch
  top = Math.max(8, Math.min(h - ch - 8, top))
  const left = Math.max(8, Math.min(w - cw - 8, x - cw / 2))
  el.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`
}

// ---- Interaction ---------------------------------------------------------------------------
let dragging = false
let dragMoved = false
let lastX = 0
let lastY = 0
const pointers = new Map<number, { x: number; y: number }>()
let pinchStart = 0
let pinchRadius = 0
/** True while dragging / travelling: the glass card steps aside. */
const busy = ref(false)
let busyTimer: ReturnType<typeof setTimeout> | undefined
let snapTimer: ReturnType<typeof setTimeout> | undefined

function onPointerDown(e: PointerEvent): void {
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()]
    pinchStart = Math.hypot(a!.x - b!.x, a!.y - b!.y)
    pinchRadius = radius
    dragMoved = true
  } else {
    dragMoved = false
  }
  dragging = true
  lastX = e.clientX
  lastY = e.clientY
  ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
}

function onPointerMove(e: PointerEvent): void {
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  if (pointers.size >= 2) {
    // Two fingers: pinch zooms, nothing orbits.
    const [a, b] = [...pointers.values()]
    const d = Math.hypot(a!.x - b!.x, a!.y - b!.y)
    if (pinchStart > 0 && d > 0) radius = Math.min(60, Math.max(4, pinchRadius * (pinchStart / d)))
    busy.value = true
    wake()
    return
  }
  if (dragging) {
    const dx = e.clientX - lastX
    const dy = e.clientY - lastY
    if (Math.abs(dx) + Math.abs(dy) > 2) dragMoved = true
    lastX = e.clientX
    lastY = e.clientY
    theta += dx * 0.008
    phi = Math.min(Math.PI - 0.15, Math.max(0.15, phi - dy * 0.008))
    if (dragMoved) busy.value = true
    wake()
    return
  }
  hoveredId.value = pick(e)
  wake()
}

function onPointerUp(e: PointerEvent): void {
  const wasPinch = pointers.size >= 2
  pointers.delete(e.pointerId)
  if (!dragging) return
  if (pointers.size === 0) dragging = false
  busy.value = false
  if (wasPinch || dragMoved) { wake(); return }
  const id = pick(e)
  const item = items.value.find((i) => i.id === id)
  if (item?.group) {
    // Touch has no hover: the first tap shows the card, the second opens the exchange.
    if (e.pointerType === 'touch' && hoveredId.value !== id) hoveredId.value = id
    else toggleGroup(item.group)
  } else {
    selectedId.value = id
    if (e.pointerType === 'touch') hoveredId.value = id
  }
  wake()
}

function onPointerLeave(e: PointerEvent): void {
  if (e.pointerType !== 'touch') hoveredId.value = null
}

/** Travel `by` exchanges (fractional), glide there, and settle on the nearest exchange. */
function travelBy(by: number): void {
  const count = groups.value.length
  if (!count) return
  scroll.value = clampScroll(scroll.value + by, count)
  follow.value = scroll.value >= count - 1 - 0.001
  busy.value = true
  aimAtScroll()
  clearTimeout(snapTimer)
  snapTimer = setTimeout(() => {
    scroll.value = clampScroll(Math.round(scroll.value), groups.value.length)
    follow.value = scroll.value >= groups.value.length - 1
    aimAtScroll()
  }, 160)
  clearTimeout(busyTimer)
  busyTimer = setTimeout(() => { busy.value = false; wake() }, 320)
}

function onWheel(e: WheelEvent): void {
  e.preventDefault()
  // A trackpad pinch arrives as ctrl+wheel: that, and Ctrl+wheel, zoom. Plain wheel travels.
  if (e.ctrlKey) {
    radius = Math.min(60, Math.max(4, radius * Math.exp(wheelPixels(e) * 0.004)))
    wake()
    return
  }
  travelBy(wheelPixels(e) * SCROLL_PER_PX)
}

function onKeydown(e: KeyboardEvent): void {
  const by = e.key === 'ArrowDown' || e.key === 'PageDown' ? 1 : e.key === 'ArrowUp' || e.key === 'PageUp' ? -1 : 0
  if (!by) return
  e.preventDefault()
  scroll.value = Math.round(scroll.value)
  travelBy(by)
}

/** The scrub rail: press anywhere on it to jump to that point in the conversation. */
function onRail(e: PointerEvent): void {
  const count = groups.value.length
  if (count < 2) return
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const f = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))
  scroll.value = Math.round(f * (count - 1))
  follow.value = scroll.value >= count - 1
  aimAtScroll()
}

function toggleGroup(g: ChatGroup): void {
  const open = isOpen(g)
  if (open) {
    const o = new Set(openIds.value)
    o.delete(g.id)
    openIds.value = o
    closedIds.value = new Set(closedIds.value).add(g.id)
  } else {
    // One exchange open at a time: its fan would otherwise sit on top of the next one's.
    openIds.value = new Set([g.id])
    closedIds.value = newestGroupId.value && newestGroupId.value !== g.id ? new Set([newestGroupId.value]) : new Set()
  }
  hoveredId.value = null
  if (selected.value && groupOfNode.value.get(selected.value.id)?.id === g.id) selectedId.value = null
  const i = groups.value.findIndex((x) => x.id === g.id)
  if (i >= 0) {
    scroll.value = i
    follow.value = i >= groups.value.length - 1
    aimAtScroll()
  }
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

/** Back to the newest exchange, and keep following it. */
function recenter(): void {
  follow.value = true
  radius = DEFAULT_RADIUS
  scroll.value = Math.max(0, groups.value.length - 1)
  aimAtScroll()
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
  scroll.value = Math.max(0, groups.value.length - 1)
  const p = travelAim(scroll.value, groups.value)
  if (p) {
    Object.assign(aim, p)
    Object.assign(target, p)
  }
  syncScene()
  resize()
  resizeObserver = new ResizeObserver(resize)
  resizeObserver.observe(host.value)
})

watch(items, () => {
  syncScene()
  if (follow.value) {
    scroll.value = Math.max(0, groups.value.length - 1)
    aimAtScroll()
  }
})
watch([selectedId, hoveredId], () => wake())
// Labels mount after the node list changes; project them on the next frame.
watch(() => items.value.length, () => nextTick(wake))

// ---- The hover card -------------------------------------------------------------------------
const cardEl = ref<HTMLElement | null>(null)
const hovered = computed(() => items.value.find((i) => i.id === hoveredId.value) ?? null)
/** A beat before the card shows, so sweeping the mouse across the scene doesn't flicker it. */
const cardShown = ref(false)
let cardTimer: ReturnType<typeof setTimeout> | undefined
watch(hoveredId, (id) => {
  clearTimeout(cardTimer)
  if (!id) { cardShown.value = false; return }
  cardTimer = setTimeout(() => { cardShown.value = true; nextTick(wake) }, cardShown.value ? 0 : 120)
})
const showCard = computed(() => cardShown.value && !busy.value && !!hovered.value)
watch(showCard, () => nextTick(wake))

function timeOf(at?: number): string {
  return at ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''
}

onBeforeUnmount(() => {
  clearTimeout(snapTimer)
  clearTimeout(busyTimer)
  clearTimeout(cardTimer)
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

function kindLabel(n: { kind: SceneItem['kind'] }): string {
  return t(`kwami.live.kind.${n.kind}`)
}
</script>

<template>
  <div class="kwami-live relative flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="kwami-live-view">
    <div ref="host" class="kwami-live-stage relative min-h-0 flex-1 overflow-hidden" data-no-ui-zoom>
      <canvas
        ref="canvas"
        class="block size-full touch-none"
        :class="hoveredId ? 'cursor-pointer' : 'cursor-grab'"
        tabindex="0"
        :aria-label="t('kwami.live.scrub')"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @pointerleave="onPointerLeave"
        @wheel="onWheel"
        @keydown="onKeydown"
      />

      <!-- Labels, projected onto the scene each frame. -->
      <div class="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <span
          v-for="n in items"
          :key="n.id"
          :ref="labelRef(n.id)"
          class="kwami-live-label absolute left-0 top-0 max-w-44 truncate rounded-full px-2 py-0.5 text-[10px] font-medium"
          :class="[`kwami-live-label--${n.kind}`, n.status === 'running' ? 'is-running' : '']"
          style="opacity: 0"
        >{{ n.label || kindLabel(n) }}<b v-if="n.extra" class="kwami-live-badge">+{{ n.extra }}</b></span>

        <!-- Glass card for the hovered node: what it holds, at a glance. -->
        <div
          v-if="showCard && hovered"
          ref="cardEl"
          class="kwami-live-card absolute left-0 top-0 w-64 max-w-[80%] rounded-xl p-3 text-xs"
          data-testid="kwami-live-card"
        >
          <template v-if="hovered.group">
            <div class="flex items-center gap-1.5">
              <UIcon :name="hovered.group.kind === 'summary' ? 'i-lucide-archive' : hovered.group.voice ? 'i-lucide-mic' : 'i-lucide-messages-square'" class="size-3.5 shrink-0 text-white/80" />
              <span class="min-w-0 flex-1 truncate text-[10px] font-semibold uppercase tracking-wide text-white/60">{{ kindLabel(hovered) }}</span>
              <span v-if="hovered.group.at" class="text-[10px] text-white/50">{{ timeOf(hovered.group.at) }}</span>
              <span class="kwami-live-pill" :class="`is-${hovered.group.status}`">{{ t(`kwami.live.status.${hovered.group.status}`) }}</span>
            </div>
            <p v-if="hovered.group.label" class="mt-2 line-clamp-2 break-words text-[11px] font-medium text-white">{{ hovered.group.label }}</p>
            <p v-if="hovered.group.preview" class="mt-1 line-clamp-4 whitespace-pre-wrap break-words leading-relaxed text-white/75">{{ hovered.group.preview }}</p>
            <div v-if="hovered.group.actionIds.length" class="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-white/70">
              <span v-if="hovered.group.counts.action" class="flex items-center gap-1"><i class="kwami-live-dot kwami-live-dot--action" />{{ t('kwami.live.group.actions', hovered.group.counts.action) }}</span>
              <span v-if="hovered.group.counts.search" class="flex items-center gap-1"><i class="kwami-live-dot kwami-live-dot--search" />{{ t('kwami.live.group.searches', hovered.group.counts.search) }}</span>
              <span v-if="hovered.group.counts.error" class="flex items-center gap-1"><i class="kwami-live-dot kwami-live-dot--error" />{{ t('kwami.live.group.errors', hovered.group.counts.error) }}</span>
              <span v-if="hovered.group.durationMs" class="text-white/50">{{ t('kwami.live.group.took', { seconds: Math.round(hovered.group.durationMs / 100) / 10 }) }}</span>
            </div>
            <p class="mt-2 text-[10px] text-white/40">{{ isOpen(hovered.group) ? t('kwami.live.group.collapse') : t('kwami.live.group.expand') }}</p>
          </template>
          <template v-else-if="hovered.node">
            <div class="flex items-center gap-1.5">
              <UIcon :name="hovered.node.icon" class="size-3.5 shrink-0 text-white/80" />
              <span class="min-w-0 flex-1 truncate text-[10px] font-semibold uppercase tracking-wide text-white/60">{{ kindLabel(hovered) }}<template v-if="hovered.node.voice"> · {{ t('kwami.live.spoken') }}</template></span>
              <span v-if="hovered.node.status" class="kwami-live-pill" :class="`is-${hovered.node.status}`">{{ t(`kwami.live.status.${hovered.node.status}`) }}</span>
            </div>
            <p class="mt-2 line-clamp-1 break-words text-[11px] font-medium text-white">{{ hovered.node.label || kindLabel(hovered) }}</p>
            <p v-if="hovered.node.text && hovered.node.text !== hovered.node.label" class="mt-1 line-clamp-4 whitespace-pre-wrap break-words leading-relaxed text-white/75">{{ hovered.node.text }}</p>
            <p v-if="hovered.node.detail?.durationMs" class="mt-2 text-[10px] text-white/50">{{ Math.round(hovered.node.detail.durationMs / 100) / 10 }}s</p>
          </template>
        </div>
      </div>

      <!-- Scrub rail: where you are in the conversation; press to jump. -->
      <div
        v-if="groups.length > 1"
        class="kwami-live-rail absolute bottom-16 left-2 top-10 w-3 cursor-pointer"
        data-testid="kwami-live-rail"
        @pointerdown.stop="onRail"
      >
        <span class="kwami-live-rail-track" />
        <span class="kwami-live-rail-thumb" :style="{ top: `${(scroll / (groups.length - 1)) * 100}%` }" />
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
      <div v-if="nodes.length" class="kwami-live-legend absolute bottom-2 left-2 right-2 flex flex-col gap-1 text-[10px] text-white/70">
        <div class="flex flex-wrap gap-x-2.5 gap-y-1">
          <span v-for="k in ['group', 'action', 'search', 'error'] as const" :key="k" class="flex items-center gap-1">
            <span class="size-2 rounded-full" :class="`kwami-live-dot--${k}`" />{{ t(`kwami.live.kind.${k}`) }}
          </span>
        </div>
        <span class="text-white/40">{{ t('kwami.live.hint') }}</span>
      </div>
    </div>

    <!-- The node you tapped: everything it says or did. -->
    <div v-if="selected" class="kwami-live-detail shrink-0 border-t border-default bg-default/95 p-3" data-testid="kwami-live-detail">
      <div class="flex items-center gap-2">
        <UIcon :name="selected.icon" class="size-4 shrink-0 text-primary" />
        <span class="min-w-0 flex-1 truncate text-xs font-semibold text-highlighted">{{ selected.label || kindLabel(selected) }}</span>
        <UBadge v-if="selected.status" size="sm" variant="subtle" :color="selected.status === 'error' ? 'error' : selected.status === 'running' ? 'warning' : 'success'" :label="t(`kwami.live.status.${selected.status}`)" />
        <UButton v-if="selectedGroup && selectedGroup.nodeIds.length > 1" size="3xs" color="neutral" variant="ghost" icon="i-lucide-chevrons-down-up" :aria-label="t('kwami.live.group.fold')" data-testid="kwami-live-fold" @click="toggleGroup(selectedGroup)" />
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
.kwami-live-label--group { color: #e0e7ff; font-weight: 600; }
.kwami-live-badge {
  margin-left: 0.35rem;
  padding: 0 0.3rem;
  border-radius: 9999px;
  background: rgb(129 140 248 / 0.35);
  font-weight: 600;
}
.kwami-live-card {
  z-index: 2;
  pointer-events: none;
  color: #fff;
  background: linear-gradient(145deg, rgb(255 255 255 / 0.16), rgb(255 255 255 / 0.05));
  backdrop-filter: blur(16px) saturate(1.5);
  -webkit-backdrop-filter: blur(16px) saturate(1.5);
  box-shadow:
    inset 0 0 0 1px rgb(255 255 255 / 0.18),
    inset 0 1px 0 rgb(255 255 255 / 0.25),
    0 12px 32px rgb(0 0 0 / 0.45);
  animation: kwami-live-card-in 0.14s ease-out;
  will-change: transform;
}
@keyframes kwami-live-card-in { from { opacity: 0; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .kwami-live-card { animation: none; } }
.kwami-live-pill {
  padding: 0 0.4rem;
  border-radius: 9999px;
  font-size: 10px;
  background: rgb(255 255 255 / 0.12);
}
.kwami-live-pill.is-running { background: rgb(245 158 11 / 0.3); color: #fde68a; }
.kwami-live-pill.is-error { background: rgb(239 68 68 / 0.3); color: #fecaca; }
.kwami-live-pill.is-done { background: rgb(34 197 94 / 0.25); color: #bbf7d0; }
.kwami-live-dot { display: inline-block; width: 0.5rem; height: 0.5rem; border-radius: 9999px; }
.kwami-live-rail-track {
  position: absolute; left: 50%; top: 0; bottom: 0; width: 2px; margin-left: -1px;
  border-radius: 9999px; background: rgb(255 255 255 / 0.14);
}
.kwami-live-rail-thumb {
  position: absolute; left: 50%; width: 10px; height: 10px; margin: -5px 0 0 -5px;
  border-radius: 9999px; background: #c7d2fe; box-shadow: 0 0 0 3px rgb(129 140 248 / 0.35);
  transition: top 0.2s ease;
}
.kwami-live-dot--group { background: #818cf8; }
.kwami-live-dot--user { background: var(--ui-primary); }
.kwami-live-dot--assistant { background: #a78bfa; }
.kwami-live-dot--action { background: #f59e0b; }
.kwami-live-dot--search { background: #38bdf8; }
.kwami-live-dot--error { background: #ef4444; }
</style>
