// The one registry of native (device) capabilities the app can reach from a PWA.
//
// Every native feature in Nexow feature-detects through here rather than probing
// `navigator` at the call site, for three reasons:
//   1. Support is wildly uneven — iOS Safari has push (installed only) and badging
//      but no vibration, NFC or contacts; Chromium desktop has the file pickers but
//      not the sensors. A single registry is what lets Settings → Device tell the
//      user the truth about THEIR browser instead of showing dead switches.
//   2. Detection must never throw and must be safe on the server (SSR renders the
//      settings panel), so each probe is wrapped once, here.
//   3. `supported` is not `permitted`. A capability can exist and still be denied;
//      the Permissions API name lives alongside the probe so useNativeCapabilities
//      can report the live permission state for the ones that expose it.
//
// Adding a capability means adding a row here AND a real use of it — the Device tab
// renders this list, so a row with no feature behind it reads as a broken promise.

export type NativeGroup = 'alerts' | 'sensors' | 'capture' | 'data' | 'system'

export type NativeCapabilityId =
  | 'push'
  | 'badge'
  | 'haptics'
  | 'motion'
  | 'geolocation'
  | 'orientationLock'
  | 'nfc'
  | 'camera'
  | 'microphone'
  | 'displayCapture'
  | 'barcode'
  | 'speech'
  | 'fileSystem'
  | 'share'
  | 'shareFiles'
  | 'clipboard'
  | 'contacts'
  | 'storagePersist'
  | 'wakeLock'
  | 'idle'
  | 'network'
  | 'backgroundSync'
  | 'periodicSync'

export interface NativeCapabilityDef {
  id: NativeCapabilityId
  group: NativeGroup
  icon: string
  /** Permissions API name, when the browser exposes one. Queried for live status. */
  permission?: string
  /** Does this browser expose the API at all? Never throws; false on the server. */
  detect: () => boolean
}

/** Feature probes run against a possibly-absent DOM, so every read goes through this. */
function probe(fn: () => boolean): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false
  try {
    return fn()
  } catch {
    // A cross-origin iframe or a hardened browser can throw on plain property
    // reads. An unreadable capability is an unusable one.
    return false
  }
}

export const NATIVE_CAPABILITIES: NativeCapabilityDef[] = [
  // --- Alerts -------------------------------------------------------------
  {
    id: 'push',
    group: 'alerts',
    icon: 'i-lucide-bell-ring',
    permission: 'notifications',
    // All three halves are needed: the SW receives it, PushManager subscribes,
    // Notification displays it. iOS 16.4+ has all three ONLY in an installed PWA.
    detect: () => probe(() => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)
  },
  {
    id: 'badge',
    group: 'alerts',
    icon: 'i-lucide-circle-dot',
    detect: () => probe(() => typeof navigator.setAppBadge === 'function')
  },

  // --- Sensors ------------------------------------------------------------
  {
    id: 'haptics',
    group: 'sensors',
    icon: 'i-lucide-vibrate',
    detect: () => probe(() => typeof navigator.vibrate === 'function')
  },
  {
    id: 'motion',
    group: 'sensors',
    icon: 'i-lucide-move-3d',
    detect: () => probe(() => 'DeviceMotionEvent' in window)
  },
  {
    id: 'geolocation',
    group: 'sensors',
    icon: 'i-lucide-map-pin',
    permission: 'geolocation',
    detect: () => probe(() => 'geolocation' in navigator)
  },
  {
    id: 'orientationLock',
    group: 'sensors',
    icon: 'i-lucide-rotate-ccw-square',
    detect: () => probe(() => typeof screen !== 'undefined' && typeof screen.orientation?.lock === 'function')
  },
  {
    id: 'nfc',
    group: 'sensors',
    icon: 'i-lucide-nfc',
    permission: 'nfc',
    detect: () => probe(() => 'NDEFReader' in window)
  },

  // --- Capture ------------------------------------------------------------
  {
    id: 'camera',
    group: 'capture',
    icon: 'i-lucide-camera',
    permission: 'camera',
    detect: () => probe(() => typeof navigator.mediaDevices?.getUserMedia === 'function')
  },
  {
    id: 'microphone',
    group: 'capture',
    icon: 'i-lucide-mic',
    permission: 'microphone',
    detect: () => probe(() => typeof navigator.mediaDevices?.getUserMedia === 'function')
  },
  {
    // Screen recording. Deliberately has no `permission` name: getDisplayMedia
    // prompts per call and is never persistently granted, so there is nothing
    // for navigator.permissions.query to report — unlike camera/microphone.
    id: 'displayCapture',
    group: 'capture',
    icon: 'i-lucide-monitor-play',
    detect: () => probe(() =>
      typeof navigator.mediaDevices?.getDisplayMedia === 'function'
      && typeof MediaRecorder !== 'undefined'
    )
  },
  {
    id: 'barcode',
    group: 'capture',
    icon: 'i-lucide-scan-line',
    detect: () => probe(() => 'BarcodeDetector' in window)
  },
  {
    id: 'speech',
    group: 'capture',
    icon: 'i-lucide-audio-lines',
    permission: 'microphone',
    detect: () => probe(() => 'SpeechRecognition' in window || 'webkitSpeechRecognition' in window)
  },

  // --- Data ---------------------------------------------------------------
  {
    id: 'fileSystem',
    group: 'data',
    icon: 'i-lucide-folder-open',
    detect: () => probe(() => typeof window.showSaveFilePicker === 'function')
  },
  {
    id: 'share',
    group: 'data',
    icon: 'i-lucide-share-2',
    detect: () => probe(() => typeof navigator.share === 'function')
  },
  {
    id: 'shareFiles',
    group: 'data',
    icon: 'i-lucide-file-up',
    // canShare({ files }) is the only honest probe: Android Chrome has share()
    // without file support on some builds, and it rejects at call time.
    detect: () => probe(() => typeof navigator.canShare === 'function' && navigator.canShare({ files: [new File([], 'p.txt', { type: 'text/plain' })] }))
  },
  {
    id: 'clipboard',
    group: 'data',
    icon: 'i-lucide-clipboard',
    detect: () => probe(() => typeof navigator.clipboard?.writeText === 'function')
  },
  {
    id: 'contacts',
    group: 'data',
    icon: 'i-lucide-contact',
    detect: () => probe(() => typeof navigator.contacts?.select === 'function')
  },
  {
    id: 'storagePersist',
    group: 'data',
    icon: 'i-lucide-hard-drive',
    permission: 'persistent-storage',
    detect: () => probe(() => typeof navigator.storage?.persist === 'function')
  },

  // --- System -------------------------------------------------------------
  {
    id: 'wakeLock',
    group: 'system',
    icon: 'i-lucide-coffee',
    detect: () => probe(() => 'wakeLock' in navigator)
  },
  {
    id: 'idle',
    group: 'system',
    icon: 'i-lucide-hourglass',
    permission: 'idle-detection',
    detect: () => probe(() => 'IdleDetector' in window)
  },
  {
    id: 'network',
    group: 'system',
    icon: 'i-lucide-signal',
    detect: () => probe(() => 'connection' in navigator)
  },
  {
    id: 'backgroundSync',
    group: 'system',
    icon: 'i-lucide-refresh-cw',
    permission: 'background-sync',
    detect: () => probe(() => 'serviceWorker' in navigator && 'SyncManager' in window)
  },
  {
    id: 'periodicSync',
    group: 'system',
    icon: 'i-lucide-timer',
    permission: 'periodic-background-sync',
    detect: () => probe(() => 'serviceWorker' in navigator && 'PeriodicSyncManager' in window)
  }
]

const BY_ID = new Map(NATIVE_CAPABILITIES.map(c => [c.id, c]))

export function nativeCapability(id: NativeCapabilityId): NativeCapabilityDef | undefined {
  return BY_ID.get(id)
}

/** One-shot probe of a single capability. */
export function supportsNative(id: NativeCapabilityId): boolean {
  return BY_ID.get(id)?.detect() ?? false
}

/** Probe everything at once — what the Device tab and useNativeCapabilities render. */
export function detectNativeSupport(): Record<NativeCapabilityId, boolean> {
  const out = {} as Record<NativeCapabilityId, boolean>
  for (const cap of NATIVE_CAPABILITIES) out[cap.id] = cap.detect()
  return out
}

/** The groups, in display order, with their members. Empty groups are impossible
 *  (every group has at least one row), so callers can render this directly. */
export const NATIVE_GROUP_ORDER: NativeGroup[] = ['alerts', 'capture', 'sensors', 'data', 'system']

export function nativeCapabilitiesByGroup(group: NativeGroup): NativeCapabilityDef[] {
  return NATIVE_CAPABILITIES.filter(c => c.group === group)
}

/**
 * Is the app running as an installed PWA? Several capabilities (push on iOS,
 * badging on iOS) exist ONLY here, so the UI needs to distinguish "your browser
 * can't" from "install it first".
 */
export function isStandalonePwa(): boolean {
  return probe(() => {
    if (window.matchMedia?.('(display-mode: standalone)').matches) return true
    if (window.matchMedia?.('(display-mode: window-controls-overlay)').matches) return true
    // iOS Safari never implemented display-mode; it sets navigator.standalone.
    return (navigator as Navigator & { standalone?: boolean }).standalone === true
  })
}

/** iOS gates several APIs behind "installed to home screen" specifically. */
export function isIos(): boolean {
  return probe(() => {
    const ua = navigator.userAgent
    if (/iPad|iPhone|iPod/.test(ua)) return true
    // iPadOS 13+ reports as a Mac; the touch points give it away.
    return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
  })
}
