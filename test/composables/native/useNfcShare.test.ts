// @vitest-environment nuxt
//
// Web NFC exists on exactly one browser (Chrome on Android), so the branch that
// runs for almost every user is the one where nothing is there at all — it has to
// report 'unsupported' and return false rather than throwing on `new NDEFReader()`.
//
// Where it does exist the two things worth protecting are:
//   * the error taxonomy — 'denied' (the user dismissed the sheet), 'notReadable'
//     (a tag that can't be written) and 'unsupported' need different wording, and
//     they only differ by DOMException.name;
//   * scan lifetime — a scan the browser keeps open until the tab hides is a
//     radio left on, so stopNfcScan()/a new scan/unmount must all abort the
//     controller. The composable keeps ONE controller for that reason.
//
// Reading is also asserted on the record level: a tag can carry several records
// and only URL ones are ours, decoded from raw bytes.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import { useNfcShare, type NfcError } from '~/composables/native/useNfcShare'
import { useNativeCapabilities } from '~/composables/native/useNativeCapabilities'

type Api = ReturnType<typeof useNfcShare>

/** Track what we bolt onto the happy-dom globals so each test can undo it. */
const added: { target: Record<string, unknown>, key: string }[] = []

function stub(target: object, key: string, value: unknown) {
  added.push({ target: target as Record<string, unknown>, key })
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
}

/** Class globals are referenced bare (`new NDEFReader()`) AND probed via
 *  `'NDEFReader' in window`; under vitest those are not always the same object. */
function stubGlobalClass(key: string, value: unknown) {
  stub(window, key, value)
  if ((globalThis as unknown as object) !== (window as unknown as object)) stub(globalThis, key, value)
}

// --- the fake radio -------------------------------------------------------

let writeError: unknown = null
let scanError: unknown = null
/** Resolve manually to observe nfcBusy mid-flight. */
let pendingWrite: { resolve: () => void } | null = null

class FakeReader {
  static instances: FakeReader[] = []
  onreading: ((event: NDEFReadingEvent) => unknown) | null = null
  onreadingerror: ((event: Event) => unknown) | null = null
  signal: AbortSignal | null = null

  write = vi.fn(async (_message: unknown, _options?: unknown) => {
    if (writeError) throw writeError
    if (pendingWrite) await new Promise<void>((resolve) => { pendingWrite = { resolve } })
  })

  scan = vi.fn(async (options?: { signal?: AbortSignal }) => {
    this.signal = options?.signal ?? null
    if (scanError) throw scanError
  })

  constructor() {
    FakeReader.instances.push(this)
  }
}

function withNfcRadio() {
  stubGlobalClass('NDEFReader', FakeReader)
}

const vibrate = vi.fn((_pattern: number | number[]) => true)

/** A URL record as the platform delivers it: raw bytes, not a string. */
function urlRecord(url: string, recordType = 'url'): NDEFRecord {
  const bytes = new TextEncoder().encode(url)
  return { recordType, data: new DataView(bytes.buffer) } as NDEFRecord
}

function reading(records: NDEFRecord[]): NDEFReadingEvent {
  return { serialNumber: 'aa:bb', message: { records } } as unknown as NDEFReadingEvent
}

function lastReader(): FakeReader {
  return FakeReader.instances[FakeReader.instances.length - 1]!
}

// --- harness --------------------------------------------------------------

let wrapper: VueWrapper | null = null

async function withNfc(): Promise<Api> {
  let api!: Api
  wrapper = await mountSuspended(defineComponent({
    setup() {
      // Re-probe so the shared capability cache reflects this test's stubs.
      useNativeCapabilities().refresh()
      api = useNfcShare()
      return () => null
    }
  }))
  return api
}

beforeEach(() => {
  FakeReader.instances = []
  writeError = null
  scanError = null
  pendingWrite = null
  vibrate.mockClear()
  localStorage.clear()
  stub(navigator, 'vibrate', vibrate)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  while (added.length) {
    const { target, key } = added.pop()!
    delete target[key]
  }
})

describe('a browser without Web NFC', () => {
  it('reports no support and never constructs a reader', async () => {
    const api = await withNfc()
    expect(api.nfcSupported.value).toBe(false)

    await expect(api.writeNfcUrl('https://nexow.ai')).resolves.toBe(false)
    expect(api.nfcError.value).toBe<NfcError>('unsupported')
    expect(FakeReader.instances).toHaveLength(0)
  })

  it('refuses to scan, and says why', async () => {
    const api = await withNfc()
    const onUrl = vi.fn((_url: string) => {})

    await expect(api.startNfcScan(onUrl)).resolves.toBe(false)
    expect(api.nfcError.value).toBe<NfcError>('unsupported')
    expect(onUrl).not.toHaveBeenCalled()
  })
})

/** DOMException.name is the ONLY thing separating these; the UI wording for each
 *  is completely different. */
const errorCases: [string, NfcError][] = [
  ['NotAllowedError', 'denied'],
  ['NotSupportedError', 'unsupported'],
  ['NotReadableError', 'notReadable']
]

describe('writing a tag', () => {
  it('writes a URL record and buzzes on success', async () => {
    withNfcRadio()
    const api = await withNfc()

    await expect(api.writeNfcUrl('https://nexow.ai/?w=abc')).resolves.toBe(true)

    expect(lastReader().write).toHaveBeenCalledWith({
      records: [{ recordType: 'url', data: 'https://nexow.ai/?w=abc' }]
    })
    expect(api.nfcError.value).toBeNull()
    expect(vibrate).toHaveBeenCalled()
  })

  it('flags itself busy while the browser sheet is up, and clears it after', async () => {
    // The button spins off nfcBusy; a flag left stuck on is a dead button.
    withNfcRadio()
    pendingWrite = { resolve: () => {} }
    const api = await withNfc()

    const done = api.writeNfcUrl('https://nexow.ai')
    await Promise.resolve()
    expect(api.nfcBusy.value).toBe(true)

    pendingWrite!.resolve()
    await done
    expect(api.nfcBusy.value).toBe(false)
  })

  it('clears the busy flag even when the write fails', async () => {
    withNfcRadio()
    writeError = new DOMException('nope', 'NotAllowedError')
    const api = await withNfc()

    await expect(api.writeNfcUrl('https://nexow.ai')).resolves.toBe(false)
    expect(api.nfcBusy.value).toBe(false)
    expect(vibrate).not.toHaveBeenCalled()
  })

  it.each(errorCases)('reports a %s as %s', async (name, expected) => {
    withNfcRadio()
    writeError = new DOMException('nope', name)
    const api = await withNfc()

    await api.writeNfcUrl('https://nexow.ai')
    expect(api.nfcError.value).toBe(expected)
  })

  it('falls back to "unknown" for anything that is not a DOMException', async () => {
    withNfcRadio()
    writeError = new TypeError('the radio exploded')
    const api = await withNfc()

    await api.writeNfcUrl('https://nexow.ai')
    expect(api.nfcError.value).toBe<NfcError>('unknown')
  })
})

describe('scanning tags', () => {
  it('starts a scan wired to an abort signal', async () => {
    withNfcRadio()
    const api = await withNfc()

    await expect(api.startNfcScan(vi.fn((_url: string) => {}))).resolves.toBe(true)

    const signal = lastReader().signal
    expect(signal).not.toBeNull()
    expect(signal!.aborted).toBe(false)
  })

  it('hands over the first URL record on the tag and buzzes', async () => {
    withNfcRadio()
    const api = await withNfc()
    const onUrl = vi.fn((_url: string) => {})
    await api.startNfcScan(onUrl)

    lastReader().onreading!(reading([urlRecord('https://nexow.ai/?market=42')]))

    expect(onUrl).toHaveBeenCalledWith('https://nexow.ai/?market=42')
    expect(api.lastNfcRead.value).toBe('https://nexow.ai/?market=42')
    expect(vibrate).toHaveBeenCalled()
  })

  it('skips records that are not URLs, and stops at the first one that is', async () => {
    // A real tag carries a text record and an app record alongside the URL, and
    // handing a composer the raw bytes of either would be nonsense.
    withNfcRadio()
    const api = await withNfc()
    const onUrl = vi.fn((_url: string) => {})
    await api.startNfcScan(onUrl)

    lastReader().onreading!(reading([
      { recordType: 'text', data: new DataView(new TextEncoder().encode('hello').buffer) } as NDEFRecord,
      urlRecord('https://first.example', 'absolute-url'),
      urlRecord('https://second.example')
    ]))

    expect(onUrl).toHaveBeenCalledTimes(1)
    expect(onUrl).toHaveBeenCalledWith('https://first.example')
  })

  it('ignores a URL record that decodes to nothing', async () => {
    withNfcRadio()
    const api = await withNfc()
    const onUrl = vi.fn((_url: string) => {})
    await api.startNfcScan(onUrl)

    lastReader().onreading!(reading([urlRecord('')]))

    expect(onUrl).not.toHaveBeenCalled()
    expect(api.lastNfcRead.value).toBeNull()
  })

  it('aborts the open scan on stopNfcScan', async () => {
    // Without this the browser holds the read until the tab hides — a radio left
    // on with no UI saying so.
    withNfcRadio()
    const api = await withNfc()
    await api.startNfcScan(vi.fn((_url: string) => {}))
    const signal = lastReader().signal!

    api.stopNfcScan()

    expect(signal.aborted).toBe(true)
  })

  it('cancels the previous scan when a new one starts', async () => {
    withNfcRadio()
    const api = await withNfc()
    await api.startNfcScan(vi.fn((_url: string) => {}))
    const first = lastReader().signal!

    await api.startNfcScan(vi.fn((_url: string) => {}))

    expect(first.aborted).toBe(true)
    expect(lastReader().signal!.aborted).toBe(false)
  })

  it('aborts the scan when the component goes away', async () => {
    withNfcRadio()
    const api = await withNfc()
    await api.startNfcScan(vi.fn((_url: string) => {}))
    const signal = lastReader().signal!

    wrapper!.unmount()
    wrapper = null

    expect(signal.aborted).toBe(true)
  })

  it('classifies a refused scan and reports it as not started', async () => {
    withNfcRadio()
    scanError = new DOMException('nope', 'NotAllowedError')
    const api = await withNfc()

    await expect(api.startNfcScan(vi.fn((_url: string) => {}))).resolves.toBe(false)
    expect(api.nfcError.value).toBe<NfcError>('denied')
  })

  it('clears a previous error when a scan starts cleanly', async () => {
    withNfcRadio()
    scanError = new DOMException('nope', 'NotReadableError')
    const api = await withNfc()
    await api.startNfcScan(vi.fn((_url: string) => {}))
    expect(api.nfcError.value).toBe<NfcError>('notReadable')

    scanError = null
    await api.startNfcScan(vi.fn((_url: string) => {}))
    expect(api.nfcError.value).toBeNull()
  })
})
