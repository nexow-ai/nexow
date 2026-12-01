// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { makeRecordingExecutor, recordingToolDef } from '~/copilot/copilotRecording'
import type { RecorderControl, RecorderPhase, RecorderPrefs } from '~/capture/recorderControl'
import { APP_TOOL_PLACE, browserCallTimeoutMs, isNonIdempotent, needsConfirm } from '~/copilot/appActions'
import { formatAppState } from '~/copilot/appStateSummary'

function fake(over: { phase?: RecorderPhase, startTo?: RecorderPhase, supported?: boolean, stopTo?: RecorderPhase } = {}) {
  let phase: RecorderPhase = over.phase ?? 'idle'
  const restore = vi.fn()
  const seen: RecorderPrefs[] = []
  const control: RecorderControl = {
    supported: () => over.supported ?? true,
    state: () => phase,
    elapsedMs: () => 65_000,
    bytes: () => 3_500_000,
    take: () => (phase === 'reviewing' ? { durationMs: 83_000, bytes: 9_000_000, name: 'take.mp4' } : null),
    configure: (p) => { seen.push(p); return restore },
    start: vi.fn(async () => { phase = over.startTo ?? 'recording' }),
    stop: vi.fn(async () => { phase = over.stopTo ?? 'reviewing' }),
    pause: vi.fn(() => { phase = 'paused' }),
    resume: vi.fn(() => { phase = 'recording' })
  }
  const confirm = vi.fn(async () => true)
  const run = makeRecordingExecutor({ control: () => control, confirm: confirm as never, wait: async () => {} })
  return { control, confirm, restore, seen, run }
}

describe('screen_recording wiring', () => {
  it('is a static browser tool; start is claimed and waits like a confirm', () => {
    expect(recordingToolDef().name).toBe('screen_recording')
    expect(APP_TOOL_PLACE.screen_recording).toBe('browser')
    expect(needsConfirm('screen_recording', { op: 'start' })).toBe(true)
    expect(needsConfirm('screen_recording', { op: 'stop' })).toBe(false)
    expect(isNonIdempotent('screen_recording', { op: 'start' })).toBe(true)
    expect(browserCallTimeoutMs('screen_recording', { op: 'start' })).toBe(180_000)
  })
})

describe('start', () => {
  it('asks a CLICK-ONLY confirmation first, then starts with the app-wide defaults and restores the user\'s prefs', async () => {
    const { run, confirm, control, seen, restore } = fake()
    const res = await run({ op: 'start' })
    expect(confirm).toHaveBeenCalledWith({ action: 'recordStart', args: { scope: 'the whole app', audio: "your microphone and the app's sound (Nexow's voice)" }, clickOnly: true })
    expect(seen[0]).toEqual({ scope: 'tab', mic: true, tabAudio: true, camera: false })
    expect(control.start).toHaveBeenCalledTimes(1)
    expect(restore).toHaveBeenCalledTimes(1)
    expect(res.content).toMatch(/Recording the whole app/)
    expect(res.content).toMatch(/Also share tab audio/)
    // Order matters: the tap must come before the picker opens.
    expect(confirm.mock.invocationCallOrder[0]!).toBeLessThan(vi.mocked(control.start).mock.invocationCallOrder[0]!)
  })

  it('honours scope / mic / tabAudio / camera, and says what it will hear', async () => {
    const { run, confirm, seen } = fake()
    await run({ op: 'start', scope: 'canvas', mic: false, tabAudio: false, camera: true })
    expect(seen[0]).toEqual({ scope: 'canvas', mic: false, tabAudio: false, camera: true })
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ args: { scope: 'this screen', audio: 'no audio' } }))
    await expect(fake().run({ op: 'start', scope: 'galaxy' }).then((r) => r.content)).resolves.toMatch(/whole app/)
  })

  it('does not start when the user does not tap, and never opens the picker', async () => {
    const { run, confirm, control } = fake()
    confirm.mockResolvedValueOnce(false as never)
    const res = await run({ op: 'start' })
    expect(res.content).toMatch(/did not confirm/)
    expect(control.start).not.toHaveBeenCalled()
  })

  it('reports a cancelled picker as an error, and still restores the prefs', async () => {
    const { run, restore } = fake({ startTo: 'idle' })
    const res = await run({ op: 'start' })
    expect(res.isError).toBe(true)
    expect(res.content).toMatch(/picker was closed/)
    expect(restore).toHaveBeenCalled()
  })

  it('restores the prefs even when start throws (activation expired)', async () => {
    const { run, control, restore } = fake()
    vi.mocked(control.start).mockRejectedValueOnce(new Error('The browser needs a direct click'))
    await expect(run({ op: 'start' })).rejects.toThrow(/direct click/)
    expect(restore).toHaveBeenCalled()
  })

  it('refuses a second take, an unsupported browser and a missing recorder', async () => {
    const busy = fake({ phase: 'recording' })
    const res = await busy.run({ op: 'start' })
    expect(res.content).toMatch(/Not started — Recording — 01:05/)
    expect(busy.confirm).not.toHaveBeenCalled()
    await expect(fake({ supported: false }).run({ op: 'start' })).rejects.toThrow(/cannot record/)
    const none = makeRecordingExecutor({ control: () => null, confirm: vi.fn() as never })
    await expect(none({ op: 'start' })).rejects.toThrow(/not available/)
  })
})

describe('stop / pause / resume / status', () => {
  it('stops, waits for the file and leaves it in the review panel without publishing', async () => {
    const { run, control } = fake({ phase: 'recording' })
    const res = await run({ op: 'stop' })
    expect(control.stop).toHaveBeenCalledTimes(1)
    expect(res.content).toMatch(/review panel/)
    expect(res.content).toMatch(/01:23/)
    expect(res.content).toMatch(/I do not publish it/)
  })

  it('gives a plain answer when there is nothing to stop, or the picker is still open', async () => {
    expect((await fake().run({ op: 'stop' })).content).toMatch(/Nothing to stop/)
    expect((await fake({ phase: 'starting' }).run({ op: 'stop' })).content).toMatch(/not picked a screen/)
  })

  it('does not wait forever when finalizing drags on', async () => {
    const { run } = fake({ phase: 'recording', stopTo: 'finalizing' })
    expect((await run({ op: 'stop' })).content).toMatch(/still being finished/)
  })

  it('pauses and resumes only from the right state', async () => {
    const f = fake({ phase: 'recording' })
    expect((await f.run({ op: 'pause' })).content).toBe('Paused.')
    expect((await f.run({ op: 'pause' })).content).toMatch(/Nothing to pause/)
    expect((await f.run({ op: 'resume' })).content).toBe('Resumed.')
    expect((await fake().run({ op: 'resume' })).content).toMatch(/Nothing to resume/)
  })

  it('reports status in every phase and rejects an unknown op', async () => {
    expect((await fake().run({ op: 'status' })).content).toBe('Not recording.')
    expect((await fake({ phase: 'paused' }).run({ op: 'status' })).content).toMatch(/Paused — 01:05/)
    expect((await fake({ phase: 'reviewing' }).run({ op: 'status' })).content).toMatch(/waiting in the review panel/)
    await expect(fake().run({ op: 'wobble' })).rejects.toThrow(/needs op/)
  })
})

describe('app_state', () => {
  it('shows a running take, and nothing when idle', () => {
    const base = { tree: { activeWorkspaceId: 'w', activeScreenId: 's', workspaces: [{ id: 'w', name: 'W', screens: [{ id: 's', name: 'S', widgets: [] }] }] }, panels: [] }
    expect(formatAppState({ ...base, recording: { state: 'recording', elapsedMs: 125_000 } })).toContain('Screen recording: recording 2:05')
    expect(formatAppState({ ...base, recording: { state: 'starting', elapsedMs: 0 } })).toContain('Screen recording: starting')
    expect(formatAppState(base)).not.toContain('Screen recording')
  })
})
