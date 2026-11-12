// THE PICTURE OF THE VERSION BEING PUBLISHED, as both publish doors show and ship it.
//
// A door opens at once, so the picture has to arrive in steps, each better than the last:
//
//   stored    the preview this device already has for the widget (or library entry). Instant,
//             but it may be of an older version: it is whatever was last captured.
//   hosted    the picture uploaded for exactly this version (~/widgets/versionThumbs). A
//             network read, and a 404 for a version its author never rendered.
//   capture   a fresh picture of this version: the live widget on the canvas, or an off-screen
//             mount for a library entry. Seconds, and the only step that can be repeated
//             (Retake), because the widget may have been caught mid-load. A Retake that
//             lands also replaces the uploaded picture (onRetake), or every other reader
//             of the version would keep the shot the author just rejected.
//
// A better step replaces a worse one and never the reverse, so a slow uploaded picture can't
// paint over a capture that beat it; among captures, the most recently STARTED one wins, so an
// old capture landing late can't undo a Retake.
//
// What is shown is what ships: the door publishes `settled()`, which waits for any step still
// running and returns the picture on screen. Every step yields a data URL, because that is
// the only shape the publish boundary accepts.
//
// The object is markRaw: it rides inside a request held in useState, and a reactive proxy
// around it would unwrap `src` into a plain string behind the type's back.

import { markRaw, ref, type Ref } from 'vue'

/** Same cap as the publish boundary (sanitize_widget_artifact, sanitizePostArtifact), which
 *  drops a larger picture whole. One that could never ship is not offered. */
export const MAX_PICTURE_CHARS = 200_000

const RANK = { stored: 1, hosted: 2, capture: 3 } as const
type PictureSource = keyof typeof RANK

export interface VersionPicture {
  /** The picture on screen, and the one that ships. Always a data URL. */
  src: Ref<string | null>
  /** A step is still running (an upload being read, a capture being taken). */
  pending: Ref<boolean>
  /** The rail's number for this version (`v{n}`). */
  version: number | null
  /** There is a way to take a new picture of it. */
  canRetake: boolean
  /** Take a new picture; it replaces the one shown when it lands. */
  retake: () => void
  /** The picture to ship: waits for whatever is still running, then answers what is shown. */
  settled: () => Promise<string | null>
}

export interface VersionPictureOptions {
  stored?: string | null
  /** Reads the version's uploaded picture as a data URL, or null. */
  hosted?: (() => Promise<string | null>) | null
  /** Takes a fresh picture of the version, or null when it couldn't. */
  capture?: (() => Promise<string | null>) | null
  /**
   * When to capture without being asked: `always` (a live widget: the best picture there is),
   * `when-missing` (an off-screen mount: only when neither the stored nor the uploaded
   * picture exists), `never` (Retake only).
   */
  autoCapture?: 'always' | 'when-missing' | 'never'
  version?: number | null
  /**
   * A Retake landed and is now the picture: the author looked at the old one and asked for
   * a better one, so it should replace the version's uploaded picture too. Never called for
   * an automatic capture, nor for a Retake overtaken by a later one.
   */
  onRetake?: ((picture: string) => void) | null
}

function usable(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.startsWith('data:image/') && value.length <= MAX_PICTURE_CHARS
}

export function versionPicture(opts: VersionPictureOptions): VersionPicture {
  const stored = usable(opts.stored) ? opts.stored : null
  const src = ref<string | null>(stored)
  const pending = ref(false)
  let rank = stored ? RANK.stored : 0
  let captureSeq = 0
  const running = new Set<Promise<unknown>>()

  function offer(value: string | null | undefined, source: PictureSource): value is string {
    if (!usable(value) || RANK[source] < rank) return false
    rank = RANK[source]
    src.value = value
    return true
  }

  function track<T>(work: Promise<T>): Promise<T> {
    running.add(work)
    pending.value = true
    const done = () => {
      running.delete(work)
      pending.value = running.size > 0
    }
    work.then(done, done)
    return work
  }

  function capture(retake = false): Promise<void> {
    const take = opts.capture
    if (!take) return Promise.resolve()
    const seq = ++captureSeq
    return track(
      take()
        .catch(() => null)
        .then((value) => {
          // A capture started before a later Retake describes what the author replaced.
          if (seq === captureSeq && offer(value, 'capture') && retake) opts.onRetake?.(value)
        })
    )
  }

  const hosted = opts.hosted
    ? track(opts.hosted().catch(() => null).then((value) => offer(value, 'hosted')))
    : Promise.resolve()

  const auto = opts.autoCapture ?? 'never'
  if (auto === 'always') void capture()
  else if (auto === 'when-missing' && opts.capture) {
    void track(hosted.then(() => (src.value ? undefined : capture())))
  }

  return markRaw({
    src,
    pending,
    version: typeof opts.version === 'number' ? opts.version : null,
    canRetake: !!opts.capture,
    retake: () => { void capture(true) },
    settled: async () => {
      while (running.size) await Promise.allSettled([...running])
      return src.value
    }
  })
}

/** How long the uploaded picture may take before the door stops waiting for it. */
const HOSTED_TIMEOUT_MS = 4000

/**
 * Read an uploaded version picture into a data URL. Null for a 404 (its author's browser
 * never rendered that version), anything that isn't an image, a timeout, or a picture
 * too big to ship.
 */
export async function loadHostedPicture(url: string, timeoutMs = HOSTED_TIMEOUT_MS): Promise<string | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: controller.signal })
    if (!res.ok) return null
    const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
    if (!/^image\/[a-z0-9.+-]+$/.test(type)) return null
    const bytes = new Uint8Array(await res.arrayBuffer())
    // base64 grows by 4/3: anything bigger could never ship, so it isn't encoded at all.
    if (!bytes.length || bytes.length * 4 / 3 > MAX_PICTURE_CHARS) return null
    let binary = ''
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    }
    const dataUrl = `data:${type};base64,${btoa(binary)}`
    return usable(dataUrl) ? dataUrl : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
