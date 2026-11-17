// /embed/kwami's message bridge: what the mobile app may tell the avatar page, and the
// stand-in analyser that turns the app's level into something the library reacts to.
import { describe, it, expect } from 'vitest'
import { DEFAULT_BLOB_CONFIG, blobConfigFromPreset, blobLook } from '~/kwami/blobConfig'
import { defaultAvatarConfig } from '~/kwami/avatarConfig'
import { bandLevels } from '~/kwami/voice/bandLevels'
import {
  EMBED_MAX_RESOLUTION, EMBED_MESSAGE_MAX, clampLevel, createLevelFollower, embedConfig, embedPresets, installLevelAnalyser, levelSpectrum, readEmbedMessage
} from '~/kwami/embedBridge'

describe('readEmbedMessage', () => {
  it('reads a state, as an object or as JSON', () => {
    expect(readEmbedMessage({ type: 'state', state: 'speaking' })).toEqual({ type: 'state', state: 'speaking' })
    expect(readEmbedMessage('{"type":"state","state":"thinking"}')).toEqual({ type: 'state', state: 'thinking' })
  })

  it('ignores a state the avatar does not have', () => {
    expect(readEmbedMessage({ type: 'state', state: 'dancing' })).toBeNull()
    expect(readEmbedMessage({ type: 'state' })).toBeNull()
  })

  it('clamps a level into 0..1', () => {
    expect(readEmbedMessage({ type: 'level', level: 0.4 })).toEqual({ type: 'level', level: 0.4 })
    expect(readEmbedMessage({ type: 'level', level: 7 })).toEqual({ type: 'level', level: 1 })
    expect(readEmbedMessage({ type: 'level', level: -1 })).toEqual({ type: 'level', level: 0 })
    expect(readEmbedMessage({ type: 'level', level: 'loud' })).toEqual({ type: 'level', level: 0 })
    expect(clampLevel(Number.NaN)).toBe(0)
  })

  it('sanitises a config with the settings documents\' own rules', () => {
    const msg = readEmbedMessage({
      type: 'config',
      blob: { ...DEFAULT_BLOB_CONFIG, skin: 42, colors: { x: 'red' }, opacity: 99 },
      avatar: { renderer: 'spaceship', scene: { background: 'image', url: 'javascript:alert(1)' } }
    })
    expect(msg?.type).toBe('config')
    if (msg?.type !== 'config') return
    expect(msg.blob.skin).toBe(DEFAULT_BLOB_CONFIG.skin)
    expect(msg.blob.colors.x).toBe(DEFAULT_BLOB_CONFIG.colors.x)
    expect(msg.blob.opacity).toBeLessThanOrEqual(1)
    expect(msg.avatar.renderer).toBe('blob-xyz')
    // An image scene without a usable https URL falls back to the stage.
    expect(msg.avatar.scene.background).toBe('stage')
    expect(msg.avatar.scene.url).toBe('')
  })

  it('fills in a config sent empty', () => {
    const msg = readEmbedMessage({ type: 'config' })
    expect(msg).toEqual({ type: 'config', ...embedConfig(undefined, undefined) })
    if (msg?.type === 'config') expect(msg.avatar).toEqual(defaultAvatarConfig())
  })

  it('caps the mesh detail for a phone', () => {
    const { blob } = embedConfig({ ...DEFAULT_BLOB_CONFIG, resolution: 200 }, undefined)
    expect(blob.resolution).toBeLessThanOrEqual(EMBED_MAX_RESOLUTION)
  })

  it('ignores what is not a message', () => {
    expect(readEmbedMessage(null)).toBeNull()
    expect(readEmbedMessage(42)).toBeNull()
    expect(readEmbedMessage([])).toBeNull()
    expect(readEmbedMessage('not json')).toBeNull()
    expect(readEmbedMessage({ type: 'navigate', url: 'https://example.com' })).toBeNull()
    expect(readEmbedMessage(`{"type":"level","level":1,"pad":"${'x'.repeat(EMBED_MESSAGE_MAX)}"}`)).toBeNull()
  })
})

describe('levelSpectrum', () => {
  it('is silent at rest', () => {
    const out = levelSpectrum(new Uint8Array(64).fill(9), 0, 1000)
    expect(Array.from(out).every((v) => v === 0)).toBe(true)
  })

  it('grows with the level and sits in the low and middle bands', () => {
    const quiet = bandLevels(levelSpectrum(new Uint8Array(256), 0.2, 500))
    const loud = bandLevels(levelSpectrum(new Uint8Array(256), 0.9, 500))
    expect(loud.bass).toBeGreaterThan(quiet.bass)
    expect(loud.mid).toBeGreaterThan(quiet.mid)
    expect(loud.bass).toBeGreaterThan(loud.high)
  })

  it('never leaves the byte range', () => {
    const out = levelSpectrum(new Uint8Array(128), 5, 123)
    expect(Math.max(...out)).toBeLessThanOrEqual(255)
    expect(levelSpectrum(new Uint8Array(0), 1, 0)).toHaveLength(0)
  })
})

describe('createLevelFollower', () => {
  it('rises fast, falls slower and settles at zero', () => {
    const f = createLevelFollower()
    f.set(1)
    const up = f.step()
    expect(up).toBeGreaterThan(0.4)
    f.set(0)
    const down = f.step()
    expect(down).toBeGreaterThan(up * 0.8)
    for (let i = 0; i < 200; i++) f.step()
    expect(f.value).toBe(0)
  })
})

describe('installLevelAnalyser', () => {
  it('answers the avatar from the level, not from a real analyser', () => {
    let level = 0
    const audio = { getAnalyser: (): unknown => null, getFrequencyData: () => new Uint8Array(0) }
    const bins = installLevelAnalyser(audio, () => level, () => 100, 64)
    expect(bins).toHaveLength(64)
    expect(Math.max(...audio.getFrequencyData())).toBe(0)

    level = 0.8
    expect(Math.max(...audio.getFrequencyData())).toBeGreaterThan(100)
    const analyser = audio.getAnalyser() as { frequencyBinCount: number, getByteFrequencyData(out: Uint8Array): void }
    expect(analyser.frequencyBinCount).toBe(64)
    const out = new Uint8Array(64)
    analyser.getByteFrequencyData(out)
    expect(Math.max(...out)).toBeGreaterThan(100)
  })
})

describe('embedPresets', () => {
  const lava = { id: 'lava-flow', name: 'Lava', blob: { skin: { type: 'plasma', colors: { x: '#ff3300', y: '#ff9900', z: '#330000' } }, shape: { scale: 4 }, animation: {} } }

  it('maps the library\'s presets to looks the app can store', () => {
    const [preset] = embedPresets([lava], blobConfigFromPreset)
    expect(preset).toMatchObject({ id: 'lava-flow', name: 'Lava' })
    expect(preset!.look.colors.x).toBe('#ff3300')
    expect(preset!.look.scale).toBe(4)
    // A look, never the interaction half of a config.
    expect(Object.keys(preset!.look).sort()).toEqual(Object.keys(blobLook(DEFAULT_BLOB_CONFIG)).sort())
  })

  it('skips what it cannot read and survives a mapper that throws', () => {
    expect(embedPresets(null, blobConfigFromPreset)).toEqual([])
    expect(embedPresets([null, { id: '' }, { id: 'no-blob' }, 7], blobConfigFromPreset)).toEqual([])
    expect(embedPresets([lava], () => {
      throw new Error('unreadable')
    })).toEqual([])
  })

  it('names a preset after its id when it has no name', () => {
    expect(embedPresets([{ ...lava, name: undefined }], blobConfigFromPreset)[0]!.name).toBe('lava-flow')
  })
})
