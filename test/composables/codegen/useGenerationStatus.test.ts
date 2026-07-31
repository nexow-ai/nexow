// The one-line "what is it doing right now" label behind a running widget build.
//
// It was extracted precisely so the pending chat bubble (WidgetsGenerationActivity)
// and the live code stage (WidgetsCodeStream) cannot drift apart, which makes the
// mapping itself the contract: which phase produces which string, that a web search
// OUTRANKS a venue doc read while reading docs, which of several doc reads counts as
// "the current one", and that `busy` is false for exactly the two settled phases.
//
// It reads the shared per-widget generation state (useWidgetGeneration), so each
// case drives that state directly and asserts the derived label — nothing here is
// stubbed. useI18n needs a component context, so the composable runs inside a
// render-nothing harness mounted with mountSuspended.

import { describe, it, expect, beforeEach } from 'vitest'
import { defineComponent } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { useGenerationStatus } from '~/composables/codegen/useGenerationStatus'
import { useWidgetGeneration, clearWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'

const WIDGET_ID = 'w-status'

let status: ReturnType<typeof useGenerationStatus>
let gen: ReturnType<typeof useWidgetGeneration>

const Harness = defineComponent({
  setup() {
    status = useGenerationStatus(WIDGET_ID)
    return () => null
  }
})

beforeEach(async () => {
  clearWidgetGeneration(WIDGET_ID)
  gen = useWidgetGeneration(WIDGET_ID)
  await mountSuspended(Harness)
})

describe('useGenerationStatus phase labels', () => {
  it('reads as thinking while idle — the phase before anything has been announced', () => {
    expect(gen.phase.value).toBe('idle')
    expect(status.statusLabel.value).toBe('Thinking…')
    expect(status.busy.value).toBe(true)
  })

  it('maps each announced phase onto its own label', () => {
    gen.phase.value = 'thinking'
    expect(status.statusLabel.value).toBe('Thinking…')

    gen.phase.value = 'writing'
    expect(status.statusLabel.value).toBe('Writing the widget…')

    gen.phase.value = 'repairing'
    expect(status.statusLabel.value).toBe('Fixing up the code…')

    gen.phase.value = 'done'
    expect(status.statusLabel.value).toBe('Ready')

    gen.phase.value = 'error'
    expect(status.statusLabel.value).toBe('Generation failed')
  })

  it('is busy for every phase except the two settled ones', () => {
    for (const phase of ['idle', 'thinking', 'reading-docs', 'writing', 'repairing'] as const) {
      gen.phase.value = phase
      expect(status.busy.value).toBe(true)
    }
    gen.phase.value = 'done'
    expect(status.busy.value).toBe(false)
    gen.phase.value = 'error'
    expect(status.busy.value).toBe(false)
  })
})

describe('useGenerationStatus reading-docs detail', () => {
  it('names the venue being read, upper-cased from the doc path', () => {
    gen.phase.value = 'reading-docs'
    gen.docReads.value = [{ path: 'oanda/v20/instruments.md', done: false }]

    expect(status.latestVenue.value).toBe('oanda')
    expect(status.statusLabel.value).toBe('Reading OANDA reference…')
  })

  it('falls back to the generic label while reading docs with nothing recorded yet', () => {
    gen.phase.value = 'reading-docs'
    expect(status.latestVenue.value).toBe('')
    expect(status.statusLabel.value).toBe('Reading reference docs…')
  })

  it('prefers the read still in flight over an earlier finished one', () => {
    gen.phase.value = 'reading-docs'
    gen.docReads.value = [
      { path: 'binance/spot.md', done: true },
      { path: 'kalshi/markets.md', done: false },
      { path: 'polygon/aggs.md', done: true }
    ]
    // The LAST unfinished read wins, not simply the last entry.
    expect(status.latestVenue.value).toBe('kalshi')
  })

  it('keeps naming the last venue once every read has finished', () => {
    gen.phase.value = 'reading-docs'
    gen.docReads.value = [
      { path: 'binance/spot.md', done: true },
      { path: 'polygon/aggs.md', done: true }
    ]
    expect(status.latestVenue.value).toBe('polygon')
    expect(status.statusLabel.value).toBe('Reading POLYGON reference…')
  })

  it('degrades to no venue when the doc path carries no leading segment', () => {
    gen.phase.value = 'reading-docs'
    gen.docReads.value = [{ path: '', done: false }]
    expect(status.latestVenue.value).toBe('')
    expect(status.statusLabel.value).toBe('Reading reference docs…')
  })
})

describe('useGenerationStatus web search', () => {
  it('an in-flight search outranks the venue doc label', () => {
    gen.phase.value = 'reading-docs'
    gen.docReads.value = [{ path: 'oanda/v20/instruments.md', done: false }]
    gen.searches.value = [{ query: 'oanda pricing endpoint', done: false }]

    expect(status.searching.value).toBe(true)
    expect(status.statusLabel.value).toBe('Searching the web…')
  })

  it('hands the label back to the venue once the search settles', () => {
    gen.phase.value = 'reading-docs'
    gen.docReads.value = [{ path: 'oanda/v20/instruments.md', done: false }]
    gen.searches.value = [{ query: 'oanda pricing endpoint', done: true }]

    expect(status.searching.value).toBe(false)
    expect(status.statusLabel.value).toBe('Reading OANDA reference…')
  })

  it('does not let a search hijack a non-reading phase', () => {
    gen.searches.value = [{ query: 'anything', done: false }]
    gen.phase.value = 'writing'
    expect(status.searching.value).toBe(true)
    expect(status.statusLabel.value).toBe('Writing the widget…')
  })
})
