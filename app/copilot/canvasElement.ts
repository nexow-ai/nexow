// Typed canvas inserts shared by the browser and server Copilot executors.
// Board kinds, styles and placement stay on the manual annotation contract.
import {
  BOARD_ELEMENT_DIRS,
  BOARD_ELEMENT_KINDS,
  BOARD_ELEMENT_SIZES,
  BOARD_FONT_SIZES,
  BOARD_THICKNESS,
  boardElementDefaults,
  isBoardMediaKind,
  type BoardElement,
  type BoardElementDir,
  type BoardElementKind
} from '~/utils/dashboard/boardElement'
import { dropGeometry, type Bounds, type FracGeom } from '~/utils/dashboard/layout'
import { clampCanvasZoom } from '~/utils/dashboard/zoom'

// Keep annotations and tool payloads bounded without silently truncating text.
export const CANVAS_ELEMENT_CONTENT_MAX = 10_000
export const CANVAS_ELEMENT_URL_MAX = 4096

export interface CanvasElementInput {
  kind: BoardElementKind
  content?: string
  src?: string
  color?: string
  fontSize?: number
  thickness?: number
  filled?: boolean
  dir?: BoardElementDir
  above?: boolean
  geometry?: FracGeom
}

function numberInRange(value: unknown, name: string, min: number, max: number, exclusiveMin = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || (exclusiveMin ? value <= min : value < min) || value > max) {
    throw new Error(`${name} must be a finite number ${exclusiveMin ? 'greater than' : 'from'} ${min} to ${max}.`)
  }
  return value
}

function privateIpv4(host: string): boolean {
  if (!/^\d+(?:\.\d+){3}$/.test(host)) return false
  const [a, b] = host.split('.').map(Number) as [number, number, number, number]
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127)
}

function privateIpv6(host: string): boolean {
  if (!host.includes(':')) return false
  // URL has already validated and normalized the literal (including mapped IPv4).
  const [head = '', tail = ''] = host.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const groups = host.includes('::') ? [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right] : left
  const parts = groups.map(group => Number.parseInt(group, 16))
  const first = parts[0]!
  if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xffc0) === 0xfec0 || (first & 0xff00) === 0xff00) return true
  if (!parts.slice(0, 5).every(part => part === 0) || (parts[5] !== 0 && parts[5] !== 0xffff)) return false
  const high = parts[6]!
  const low = parts[7]!
  if (high === 0 && (low === 0 || low === 1)) return true
  return privateIpv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`)
}

function mediaUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > CANVAS_ELEMENT_URL_MAX) {
    throw new Error(`src must be a public HTTP(S) media URL of at most ${CANVAS_ELEMENT_URL_MAX} characters.`)
  }
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new Error('src must be a public HTTP(S) media URL.')
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('src must be a public HTTP(S) media URL without credentials.')
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  // This validates the literal URL only; insertion never fetches or proxies it.
  if ((!host.includes('.') && !host.includes(':')) || /(?:^|\.)(?:localhost|local|internal|home|lan)$/.test(host) || privateIpv4(host) || privateIpv6(host)) {
    throw new Error('src cannot target a local or private host.')
  }
  return url.href
}

/** Reject malformed values before either executor takes an undo snapshot or writes. */
export function parseCanvasElementInput(input: Record<string, unknown>): CanvasElementInput {
  if (typeof input.kind !== 'string' || !(BOARD_ELEMENT_KINDS as readonly string[]).includes(input.kind)) {
    throw new Error(`kind must be one of: ${BOARD_ELEMENT_KINDS.join(', ')}.`)
  }
  const out: CanvasElementInput = { kind: input.kind as BoardElementKind }
  if (input.content !== undefined) {
    if (typeof input.content !== 'string' || input.content.length > CANVAS_ELEMENT_CONTENT_MAX) {
      throw new Error(`content must be text of at most ${CANVAS_ELEMENT_CONTENT_MAX} characters.`)
    }
    out.content = input.content
  }
  if (input.src !== undefined) out.src = mediaUrl(input.src)
  if (isBoardMediaKind(out.kind) && !out.src) throw new Error('Image and video inserts need a public media URL in src. Local files must be selected in the canvas menu.')
  if (input.color !== undefined) {
    if (typeof input.color !== 'string' || (input.color !== '' && !/^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i.test(input.color))) {
      throw new Error('color must be a hex color (#rgb, #rrggbb or #rrggbbaa), or empty to follow the theme.')
    }
    out.color = input.color
  }
  if (input.fontSize !== undefined) out.fontSize = numberInRange(input.fontSize, 'fontSize', BOARD_FONT_SIZES.min, BOARD_FONT_SIZES.max)
  if (input.thickness !== undefined) out.thickness = numberInRange(input.thickness, 'thickness', BOARD_THICKNESS.min, BOARD_THICKNESS.max)
  for (const key of ['above', 'filled'] as const) {
    if (input[key] === undefined) continue
    if (typeof input[key] !== 'boolean') throw new Error(`${key} must be a boolean.`)
    out[key] = input[key]
  }
  if (input.dir !== undefined) {
    if (typeof input.dir !== 'string' || !(BOARD_ELEMENT_DIRS as readonly string[]).includes(input.dir)) throw new Error(`dir must be one of: ${BOARD_ELEMENT_DIRS.join(', ')}.`)
    out.dir = input.dir as BoardElementDir
  }
  if (input.geometry !== undefined) {
    if (!input.geometry || typeof input.geometry !== 'object' || Array.isArray(input.geometry)) throw new Error('geometry needs fx, fy, fw and fh as canvas fractions.')
    const g = input.geometry as Record<string, unknown>
    // A scrolling canvas can extend beyond one viewport; cap accidental huge layouts.
    out.geometry = {
      fx: numberInRange(g.fx, 'geometry.fx', 0, 100),
      fy: numberInRange(g.fy, 'geometry.fy', 0, 100),
      fw: numberInRange(g.fw, 'geometry.fw', 0, 10, true),
      fh: numberInRange(g.fh, 'geometry.fh', 0, 10, true)
    }
  }
  return out
}

/** Patches an already inserted element as part of that same undo step. */
export function canvasElementPatch(input: CanvasElementInput): Partial<Omit<BoardElement, 'id' | 'kind'>> {
  const { kind: _kind, geometry, ...style } = input
  return { ...style, ...geometry }
}

/** Same centred, zoom-aware drop placement as useDashboards.addBoardElement. */
export function createCanvasElement(input: CanvasElementInput, id: string, bounds: Bounds, zoom = 1): BoardElement {
  const z = clampCanvasZoom(zoom)
  const view = { w: bounds.w / z, h: bounds.h / z }
  const geom = dropGeometry({ x: view.w / 2, y: view.h / 2 }, view, BOARD_ELEMENT_SIZES[input.kind])
  return {
    id,
    ...boardElementDefaults(input.kind),
    fx: geom.fx / z,
    fy: geom.fy / z,
    fw: geom.fw / z,
    fh: geom.fh / z,
    ...canvasElementPatch(input)
  }
}
