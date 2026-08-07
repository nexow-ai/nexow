// Ambient declarations for the device APIs the native layer uses.
//
// These are all real, shipped web platform APIs, but they sit outside the
// TypeScript DOM lib — either because they are single-engine (BarcodeDetector,
// NDEFReader, IdleDetector, contacts) or because lib.dom lags the spec
// (setAppBadge, SpeechRecognition). Declaring them here keeps the call sites
// free of `as any`, and keeps the "is this thing real" question in ONE file:
// capabilities.ts feature-detects everything declared below before use.

export {}

declare global {
  // --- Badging API (Safari 16.4+ installed, Chromium desktop) ---
  interface Navigator {
    setAppBadge?: (contents?: number) => Promise<void>
    clearAppBadge?: () => Promise<void>
  }

  // --- Contact Picker API (Chrome Android) ---
  interface ContactInfo {
    name?: string[]
    email?: string[]
    tel?: string[]
    address?: unknown[]
    icon?: Blob[]
  }
  interface ContactsManager {
    select: (properties: string[], options?: { multiple?: boolean }) => Promise<ContactInfo[]>
    getProperties: () => Promise<string[]>
  }
  interface Navigator {
    contacts?: ContactsManager
  }

  // --- Network Information API (Chromium) ---
  interface NetworkInformation extends EventTarget {
    readonly effectiveType?: 'slow-2g' | '2g' | '3g' | '4g'
    readonly downlink?: number
    readonly rtt?: number
    readonly saveData?: boolean
    onchange?: ((this: NetworkInformation, ev: Event) => unknown) | null
  }
  interface Navigator {
    connection?: NetworkInformation
  }

  // --- Shape Detection API: barcodes + QR (Chromium, macOS/Android) ---
  interface DetectedBarcode {
    rawValue: string
    format: string
    boundingBox: DOMRectReadOnly
    cornerPoints: { x: number, y: number }[]
  }
  interface BarcodeDetectorOptions {
    formats?: string[]
  }
  class BarcodeDetector {
    constructor(options?: BarcodeDetectorOptions)
    static getSupportedFormats: () => Promise<string[]>
    detect: (source: ImageBitmapSource) => Promise<DetectedBarcode[]>
  }

  // --- Web NFC (Chrome Android) ---
  interface NDEFRecordInit {
    recordType: string
    mediaType?: string
    id?: string
    data?: unknown
    encoding?: string
    lang?: string
  }
  interface NDEFMessageInit {
    records: NDEFRecordInit[]
  }
  interface NDEFRecord {
    recordType: string
    mediaType?: string
    id?: string
    data?: DataView
    encoding?: string
    lang?: string
  }
  interface NDEFMessage {
    records: NDEFRecord[]
  }
  interface NDEFReadingEvent extends Event {
    serialNumber: string
    message: NDEFMessage
  }
  class NDEFReader extends EventTarget {
    constructor()
    scan: (options?: { signal?: AbortSignal }) => Promise<void>
    write: (message: string | NDEFMessageInit, options?: { signal?: AbortSignal, overwrite?: boolean }) => Promise<void>
    onreading: ((this: NDEFReader, ev: NDEFReadingEvent) => unknown) | null
    onreadingerror: ((this: NDEFReader, ev: Event) => unknown) | null
  }

  // --- Idle Detection API (Chromium, requires the 'idle-detection' permission) ---
  class IdleDetector extends EventTarget {
    constructor()
    static requestPermission: () => Promise<PermissionState>
    readonly userState: 'active' | 'idle' | null
    readonly screenState: 'locked' | 'unlocked' | null
    start: (options?: { threshold?: number, signal?: AbortSignal }) => Promise<void>
    onchange: ((this: IdleDetector, ev: Event) => unknown) | null
  }

  // --- Web Speech API: recognition half is prefixed on Safari/Chrome ---
  interface SpeechRecognitionAlternative {
    readonly transcript: string
    readonly confidence: number
  }
  interface SpeechRecognitionResult {
    readonly isFinal: boolean
    readonly length: number
    item: (index: number) => SpeechRecognitionAlternative
    [index: number]: SpeechRecognitionAlternative
  }
  interface SpeechRecognitionResultList {
    readonly length: number
    item: (index: number) => SpeechRecognitionResult
    [index: number]: SpeechRecognitionResult
  }
  interface SpeechRecognitionEvent extends Event {
    readonly resultIndex: number
    readonly results: SpeechRecognitionResultList
  }
  interface SpeechRecognitionErrorEvent extends Event {
    readonly error: string
    readonly message: string
  }
  class SpeechRecognition extends EventTarget {
    constructor()
    lang: string
    continuous: boolean
    interimResults: boolean
    maxAlternatives: number
    start: () => void
    stop: () => void
    abort: () => void
    onresult: ((this: SpeechRecognition, ev: SpeechRecognitionEvent) => unknown) | null
    onerror: ((this: SpeechRecognition, ev: SpeechRecognitionErrorEvent) => unknown) | null
    onend: ((this: SpeechRecognition, ev: Event) => unknown) | null
    onstart: ((this: SpeechRecognition, ev: Event) => unknown) | null
  }
  interface Window {
    SpeechRecognition?: typeof SpeechRecognition
    webkitSpeechRecognition?: typeof SpeechRecognition
    BarcodeDetector?: typeof BarcodeDetector
    NDEFReader?: typeof NDEFReader
    IdleDetector?: typeof IdleDetector
  }

  // --- DeviceMotion/DeviceOrientation permission gate (iOS 13+) ---
  interface DeviceMotionEventConstructor {
    requestPermission?: () => Promise<'granted' | 'denied' | 'prompt'>
  }
  interface DeviceOrientationEventConstructor {
    requestPermission?: () => Promise<'granted' | 'denied' | 'prompt'>
  }

  // --- File System Access API (desktop Chromium) ---
  interface FilePickerAcceptType {
    description?: string
    accept: Record<string, string | string[]>
  }
  interface SaveFilePickerOptions {
    suggestedName?: string
    types?: FilePickerAcceptType[]
    excludeAcceptAllOption?: boolean
    id?: string
  }
  interface OpenFilePickerOptions {
    multiple?: boolean
    types?: FilePickerAcceptType[]
    excludeAcceptAllOption?: boolean
    id?: string
  }
  interface Window {
    showSaveFilePicker?: (options?: SaveFilePickerOptions) => Promise<FileSystemFileHandle>
    showOpenFilePicker?: (options?: OpenFilePickerOptions) => Promise<FileSystemFileHandle[]>
  }

  // --- Screen Capture: options lib.dom still lacks, plus Region Capture ---
  // `monitorTypeSurfaces: 'exclude'` is the one that matters: it takes whole
  // screens out of the picker, which is the surface that OOM-killed Chrome when
  // this app last tried getDisplayMedia. Engines that don't know these keys
  // ignore them, so they are safe to always pass — EXCEPT that the spec forbids
  // pairing `monitorTypeSurfaces: 'exclude'` with `displaySurface: 'monitor'`
  // (getDisplayMedia throws TypeError), so never set both.
  interface DisplayMediaStreamOptions {
    preferCurrentTab?: boolean
    monitorTypeSurfaces?: 'include' | 'exclude'
    selfBrowserSurface?: 'include' | 'exclude'
    surfaceSwitching?: 'include' | 'exclude'
    systemAudio?: 'include' | 'exclude'
    controller?: CaptureController
  }

  // Chromium 109+. Lets the capture start without stealing focus.
  interface CaptureController {
    setFocusBehavior: (behavior: 'focus-captured-surface' | 'no-focus-change') => void
  }
  const CaptureController: {
    prototype: CaptureController
    new (): CaptureController
  }

  // Region Capture (Chromium 104+, desktop). Crops a self-capture track to the
  // area a DOM element occupies, and keeps following it as the element moves.
  interface CropTarget {
    readonly __brand?: 'CropTarget'
  }
  const CropTarget: {
    prototype: CropTarget
    fromElement: (element: Element) => Promise<CropTarget>
  }

  interface MediaStreamTrack {
    /** Present only on tracks from getDisplayMedia in Chromium. */
    cropTo?: (target: CropTarget | null) => Promise<void>
  }

  // requestVideoFrameCallback: one callback per decoded frame, which is a far
  // better clock for a compositor than rAF (it tracks the source, not the
  // display refresh).
  interface HTMLVideoElement {
    requestVideoFrameCallback?: (callback: (now: number, metadata: unknown) => void) => number
    cancelVideoFrameCallback?: (handle: number) => void
  }

  // --- Background Sync / Periodic Background Sync (Chromium) ---
  interface SyncManager {
    register: (tag: string) => Promise<void>
    getTags: () => Promise<string[]>
  }
  interface PeriodicSyncManager {
    register: (tag: string, options?: { minInterval?: number }) => Promise<void>
    unregister: (tag: string) => Promise<void>
    getTags: () => Promise<string[]>
  }
  interface ServiceWorkerRegistration {
    sync?: SyncManager
    periodicSync?: PeriodicSyncManager
  }
}
