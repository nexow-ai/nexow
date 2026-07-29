// Web NFC: tap two phones together to hand over a link.
//
// Chrome on Android only — no iOS (Apple keeps NFC for its own apps and Core NFC
// native code), no desktop. Where it exists it is the fastest possible handoff
// for the thing this app does constantly: "look at my dashboard" / "here's my
// profile", in person, without either party typing a URL or scanning anything.
//
// Two directions, both here:
//   write — put a URL on a blank tag or beam it to a reading device
//   scan  — read a tag someone else wrote
//
// Both need the page to be visible and a user gesture; the browser shows its own
// "hold your phone near the tag" sheet, so this composable deliberately has no UI
// of its own beyond reporting state.

export type NfcError = 'denied' | 'unsupported' | 'notReadable' | 'unknown'

function classifyNfcError(e: unknown): NfcError {
  const name = e instanceof DOMException ? e.name : ''
  if (name === 'NotAllowedError') return 'denied'
  if (name === 'NotSupportedError') return 'unsupported'
  if (name === 'NotReadableError') return 'notReadable'
  return 'unknown'
}

export function useNfcShare() {
  const { isSupported } = useNativeCapabilities()
  const { haptic } = useHaptics()

  const nfcSupported = computed(() => isSupported('nfc'))
  const nfcBusy = ref(false)
  const nfcError = ref<NfcError | null>(null)
  const lastNfcRead = ref<string | null>(null)

  // One controller per scan so stopNfcScan() can cancel a read the browser would
  // otherwise keep open until the tab is hidden.
  let scanController: AbortController | null = null

  /** Write a URL to a tag. Resolves once the tag is written (the browser's own
   *  sheet handles the "hold it near" part). */
  async function writeNfcUrl(url: string): Promise<boolean> {
    if (!import.meta.client || !nfcSupported.value) {
      nfcError.value = 'unsupported'
      return false
    }
    nfcBusy.value = true
    nfcError.value = null
    try {
      const writer = new NDEFReader()
      await writer.write({ records: [{ recordType: 'url', data: url }] })
      haptic('success')
      return true
    } catch (e) {
      nfcError.value = classifyNfcError(e)
      return false
    } finally {
      nfcBusy.value = false
    }
  }

  /** Read tags until stopNfcScan(). `onUrl` fires per tag with the first URL
   *  record it carries. */
  async function startNfcScan(onUrl: (url: string) => void): Promise<boolean> {
    if (!import.meta.client || !nfcSupported.value) {
      nfcError.value = 'unsupported'
      return false
    }
    stopNfcScan()
    nfcError.value = null
    try {
      const reader = new NDEFReader()
      scanController = new AbortController()
      await reader.scan({ signal: scanController.signal })
      reader.onreading = (event) => {
        for (const record of event.message.records) {
          if (record.recordType !== 'url' && record.recordType !== 'absolute-url') continue
          // Records carry raw bytes; the encoding for a URL record is UTF-8.
          const text = new TextDecoder(record.encoding ?? 'utf-8').decode(record.data)
          if (!text) continue
          lastNfcRead.value = text
          haptic('success')
          onUrl(text)
          return
        }
      }
      return true
    } catch (e) {
      nfcError.value = classifyNfcError(e)
      scanController = null
      return false
    }
  }

  function stopNfcScan(): void {
    scanController?.abort()
    scanController = null
  }

  onBeforeUnmount(stopNfcScan)

  return { nfcSupported, nfcBusy, nfcError, lastNfcRead, writeNfcUrl, startNfcScan, stopNfcScan }
}
