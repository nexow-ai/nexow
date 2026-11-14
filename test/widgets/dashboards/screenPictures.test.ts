// The pure half of the screen pictures: which keys are screen pictures, what counts as
// a change to a screen (the signature), which stored pictures are orphans, and that
// an encoded shot never exceeds the cap.
//
// The signature is the load-bearing part. Too narrow and an edit leaves a stale card;
// too wide and every visit reshoots (one sandbox capture per widget, each time).

import { beforeEach, describe, expect, it } from 'vitest'
import { computed } from 'vue'
import type { Dashboard } from '~/widgets/dashboards/types'
import {
  encodeScreenPicture,
  forgetShotSignatures,
  hasShotSignature,
  isGuestScreen,
  isScreenEmpty,
  isScreenPictureKey,
  orphanScreenPictureKeys,
  phoneScreenPictureKey,
  previewFingerprint,
  isShotCurrent,
  rememberShotSignature,
  resetShotSignatures,
  savedScreenPictureKey,
  screenPictureKey,
  screenSignature,
  shouldPictureScreen,
  signatureHash,
  workspacePictureKey
} from '~/widgets/dashboards/screenPictures'

function screen(over: Partial<Dashboard> = {}): Dashboard {
  return {
    id: 'd1',
    name: 'Markets',
    widgets: [
      { id: 'w1', title: 'Chart', fx: 0, fy: 0, fw: 0.5, fh: 1 },
      { id: 'w2', title: 'Tickers', fx: 0.5, fy: 0, fw: 0.5, fh: 1 }
    ],
    groups: [],
    boardElements: [],
    ...over
  }
}

const previews: Record<string, string> = {
  w1: 'data:image/jpeg;base64,AAAA-one',
  w2: 'data:image/jpeg;base64,BBBB-two'
}

const ctx = (over: Partial<Parameters<typeof screenSignature>[1]> = {}) => ({
  previewOf: (id: string) => previews[id],
  appearance: 'dark:abc',
  canvas: { w: 1600, h: 900 },
  ...over
})

const sig = (d: Dashboard, over?: Partial<Parameters<typeof screenSignature>[1]>) => screenSignature(d, ctx(over))

describe('screen picture keys', () => {
  it('keys a live screen and a saved one apart', () => {
    expect(screenPictureKey('d1')).toBe('screen:d1')
    expect(savedScreenPictureKey('e1')).toBe('screen-lib:e1')
  })

  it('keys a phone shot and a saved workspace apart from the rest', () => {
    expect(phoneScreenPictureKey('d1')).toBe('screen-m:d1')
    expect(workspacePictureKey('w1')).toBe('workspace-lib:w1')
  })

  it('tells a screen picture from a widget preview', () => {
    expect(isScreenPictureKey('screen:d1')).toBe(true)
    expect(isScreenPictureKey('screen-m:d1')).toBe(true)
    expect(isScreenPictureKey('workspace-lib:w1')).toBe(true)
    expect(isScreenPictureKey('screen-lib:e1')).toBe(true)
    expect(isScreenPictureKey('3f2a9c1e-0000-4000-8000-000000000000')).toBe(false)
  })
})

describe('which screens get a picture', () => {
  it('skips a screen with nothing on it', () => {
    expect(isScreenEmpty(screen({ widgets: [] }))).toBe(true)
    expect(shouldPictureScreen(screen({ widgets: [] }))).toBe(false)
  })

  it('counts hidden widgets as nothing, a whiteboard note as something', () => {
    const hidden = screen({ widgets: [{ id: 'w1', title: 'x', fx: 0, fy: 0, fw: 1, fh: 1, hidden: true }] })
    expect(isScreenEmpty(hidden)).toBe(true)
    expect(isScreenEmpty({ ...hidden, boardElements: [{ id: 'n1', kind: 'note', fx: 0, fy: 0, fw: 0.2, fh: 0.2 }] })).toBe(false)
  })

  // Someone else's shared screen is theirs to picture, and never persisted here.
  it('skips a screen shared with this account, not one it shares', () => {
    expect(isGuestScreen(screen({ collabId: 's1' }))).toBe(true)
    expect(shouldPictureScreen(screen({ collabId: 's1' }))).toBe(false)
    expect(shouldPictureScreen(screen({ collabId: 's1', collabOwned: true }))).toBe(true)
  })
})

describe('the screen signature', () => {
  it('is stable for the same screen', () => {
    expect(sig(screen())).toBe(sig(screen()))
  })

  it('changes when a widget moves or resizes', () => {
    const moved = screen()
    moved.widgets[0]!.fx = 0.01
    expect(sig(moved)).not.toBe(sig(screen()))

    const resized = screen()
    resized.widgets[1]!.fh = 0.6
    expect(sig(resized)).not.toBe(sig(screen()))
  })

  it('changes when a widget is added, removed, hidden or loses its header', () => {
    const base = sig(screen())
    expect(sig(screen({ widgets: [screen().widgets[0]!] }))).not.toBe(base)
    const hidden = screen()
    hidden.widgets[0]!.hidden = true
    expect(sig(hidden)).not.toBe(base)
    const bare = screen()
    bare.widgets[0]!.headerHidden = true
    expect(sig(bare)).not.toBe(base)
  })

  it('changes when a widget is renamed (its header shows the title)', () => {
    const renamed = screen()
    renamed.widgets[0]!.title = 'Candles'
    expect(sig(renamed)).not.toBe(sig(screen()))
  })

  // A rebuilt widget is re-photographed by the preview pipeline: that is how "the
  // widget changed" reaches the screen.
  it('changes when a widget\'s own preview is retaken', () => {
    expect(sig(screen(), { previewOf: (id) => (id === 'w1' ? 'data:image/jpeg;base64,CCCC-new' : previews[id]) }))
      .not.toBe(sig(screen()))
  })

  it('changes with the groups, the whiteboard and the zoom', () => {
    const base = sig(screen())
    const grouped = screen({
      groups: [{ id: 'g1', title: 'G', fx: 0, fy: 0, fw: 1, fh: 1, layout: 'tabs', memberIds: ['w1', 'w2'], activeWidgetId: 'w1' }]
    })
    expect(sig(grouped)).not.toBe(base)
    expect(sig({ ...grouped, groups: [{ ...grouped.groups![0]!, activeWidgetId: 'w2' }] })).not.toBe(sig(grouped))
    expect(sig(screen({ boardElements: [{ id: 'n1', kind: 'note', fx: 0, fy: 0, fw: 0.2, fh: 0.2, content: 'hi' }] }))).not.toBe(base)
    expect(sig(screen({ zoom: 0.8 }))).not.toBe(base)
  })

  it('changes with the theme and the canvas size', () => {
    const base = sig(screen())
    expect(sig(screen(), { appearance: 'light:abc' })).not.toBe(base)
    expect(sig(screen(), { canvas: { w: 1280, h: 900 } })).not.toBe(base)
  })

  // The name is printed on the card, not in the picture: renaming must not reshoot.
  it('ignores the screen\'s own name and its tab icon', () => {
    expect(sig(screen({ name: 'Renamed', icon: '📈' }))).toBe(sig(screen()))
  })

  // A phone shoots its stacked flow layout: its order and heights are what it shows.
  it('follows the phone-only fields on a phone, and ignores them on a desktop', () => {
    const arranged = screen({ mobileOrder: ['w2', 'w1'] })
    arranged.widgets[0]!.mobileFh = 0.4
    expect(sig(arranged)).toBe(sig(screen()))
    expect(sig(arranged, { flow: true })).not.toBe(sig(screen(), { flow: true }))
  })

  it('ignores float noise below what a pixel can show', () => {
    const noisy = screen()
    noisy.widgets[0]!.fw = 0.5 + 1e-9
    expect(sig(noisy)).toBe(sig(screen()))
  })
})

describe('preview fingerprints', () => {
  it('tells two captures apart by length or tail', () => {
    expect(previewFingerprint('data:image/jpeg;base64,AAAA')).not.toBe(previewFingerprint('data:image/jpeg;base64,AAAB'))
    expect(previewFingerprint(undefined)).toBe('-')
  })
})

describe('orphaned pictures', () => {
  it('finds pictures whose screen or saved entry is gone, and leaves the rest', () => {
    const keys = ['screen:d1', 'screen:gone', 'screen-lib:e1', 'screen-lib:deleted', 'w1']
    expect(orphanScreenPictureKeys(keys, new Set(['d1']), new Set(['e1']))).toEqual(['screen:gone', 'screen-lib:deleted'])
  })

  it('treats a phone shot like its screen, and a saved workspace by its own library', () => {
    const keys = ['screen-m:d1', 'screen-m:gone', 'workspace-lib:w1', 'workspace-lib:deleted']
    expect(orphanScreenPictureKeys(keys, new Set(['d1']), new Set(), new Set(['w1'])))
      .toEqual(['screen-m:gone', 'workspace-lib:deleted'])
  })
})

describe('encoding a shot', () => {
  const canvasOf = (lengths: Record<number, number>) => ({
    toDataURL: (_type?: string, quality?: number) => `data:image/jpeg;base64,${'x'.repeat(lengths[quality ?? 0] ?? 10)}`
  })

  it('keeps the best quality that fits the cap', () => {
    const url = encodeScreenPicture(canvasOf({ 0.8: 500, 0.7: 300, 0.6: 100 }), 400)
    expect(url!.length).toBeLessThanOrEqual(400)
    expect(url!.length).toBe('data:image/jpeg;base64,'.length + 300)
  })

  it('gives up rather than store a picture over the cap', () => {
    expect(encodeScreenPicture(canvasOf({ 0.8: 900, 0.7: 900, 0.6: 900 }), 400)).toBeNull()
  })

  // No canvas support answers "data:," — never a picture.
  it('refuses what is not an image', () => {
    expect(encodeScreenPicture({ toDataURL: () => 'data:,' })).toBeNull()
  })
})

describe('the shot signatures kept on this device', () => {
  beforeEach(() => {
    localStorage.clear()
    resetShotSignatures()
  })

  it('remembers what each picture was taken at, and forgets on request', () => {
    expect(isShotCurrent('screen:d1', 'sig-1')).toBe(false)
    rememberShotSignature('screen:d1', 'sig-1')
    rememberShotSignature('screen:d2', 'sig-2')
    expect(isShotCurrent('screen:d1', 'sig-1')).toBe(true)
    expect(isShotCurrent('screen:d1', 'sig-2')).toBe(false)

    forgetShotSignatures(['screen:d1'])
    expect(isShotCurrent('screen:d1', 'sig-1')).toBe(false)
    expect(isShotCurrent('screen:d2', 'sig-2')).toBe(true)
  })

  // A signature is kilobytes; the device keeps a short hash of it.
  it('stores a short hash, not the signature, and survives a reload', () => {
    const long = 'w'.repeat(5000)
    rememberShotSignature('screen:d1', long)
    const stored = localStorage.getItem('nexow-screen-picture-sigs')!
    expect(stored.length).toBeLessThan(120)
    expect(stored).not.toContain('wwww')

    resetShotSignatures()
    expect(isShotCurrent('screen:d1', long)).toBe(true)
  })

  // A card asking "is my picture current?" must ask again when the answer changes.
  it('answers reactively', () => {
    const current = computed(() => isShotCurrent('screen:d1', 'sig-1'))
    const known = computed(() => hasShotSignature('screen:d1'))
    expect(current.value).toBe(false)
    expect(known.value).toBe(false)
    rememberShotSignature('screen:d1', 'sig-1')
    expect(current.value).toBe(true)
    expect(known.value).toBe(true)
    forgetShotSignatures(['screen:d1'])
    expect(current.value).toBe(false)
  })

  it('tells near-identical signatures apart', () => {
    expect(signatureHash('w1,0.5000,1.0000')).not.toBe(signatureHash('w1,0.5001,1.0000'))
  })

  it('reads unreadable storage as nothing remembered', () => {
    localStorage.setItem('nexow-screen-picture-sigs', '{not json')
    expect(isShotCurrent('screen:d1', 'sig-1')).toBe(false)
    rememberShotSignature('screen:d1', 'sig-1')
    expect(isShotCurrent('screen:d1', 'sig-1')).toBe(true)
  })
})
