import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import {
  getWidgetRecord,
  addVersion,
  setActiveVersion,
  updateVersionCode,
  type WidgetRecord
} from '~/widgets/db'
import { useWidgetAI } from '~/composables/codegen/useWidgetAI'
import { useConnections } from '~/composables/connections/useConnections'
import { useWidgetVersions } from '~/composables/widgets/useWidgetVersions'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { WIDGET_STARTER_TEMPLATE } from '~/codegen/widgetPrompt'

// Persistence + AI + connectors are external boundaries; stub them so the tests
// assert the composable's orchestration deterministically.
vi.mock('~/widgets/db', () => ({
  getWidgetRecord: vi.fn(),
  // commitGeneratedCode reads the head fresh, to keep files uploaded mid-build.
  getActiveVersion: vi.fn(async () => null),
  addVersion: vi.fn(),
  setActiveVersion: vi.fn(),
  updateVersionCode: vi.fn()
}))

const generateCode = vi.fn()
const generateTitle = vi.fn()
vi.mock('~/composables/codegen/useWidgetAI', () => ({
  useWidgetAI: () => ({
    generate: generateCode,
    generateTitle,
    generating: ref(false),
    streamedCode: ref(''),
    error: ref<string | null>(null),
    abort: vi.fn()
  })
}))

const mockRecordUsage = vi.hoisted(() => vi.fn())
vi.mock('~/composables/account/useUsage', () => ({
  recordUsage: mockRecordUsage
}))

const providerInfo = vi.fn(() => [{ id: 'openai', connected: true }])
const connectedVenueBriefs = vi.fn(async () => [] as { id: string; brief: string }[])
const connectedVenueDocs = vi.fn(() => [] as { id: string; name: string; paths: string[] }[])
vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({ providerInfo, connectedVenueBriefs, connectedVenueDocs })
}))

const mockGetRecord = vi.mocked(getWidgetRecord)
const mockAddVersion = vi.mocked(addVersion)
const mockSetActive = vi.mocked(setActiveVersion)
const mockUpdateCode = vi.mocked(updateVersionCode)

function record(): WidgetRecord {
  return {
    widgetId: 'w-1',
    activeVersionId: 'v-1',
    versions: [
      { id: 'v-0', prompt: 'first', code: 'A', createdAt: 1 },
      { id: 'v-1', prompt: 'second', code: 'B', createdAt: 2 }
    ]
  }
}

describe('useWidgetVersions', () => {
  beforeEach(() => {
    mockGetRecord.mockReset().mockResolvedValue(record())
    mockAddVersion.mockReset().mockResolvedValue({ id: 'v-new', prompt: '', code: '', createdAt: 3 })
    mockSetActive.mockReset().mockResolvedValue(undefined)
    mockUpdateCode.mockReset().mockResolvedValue(undefined)
    generateCode.mockReset().mockResolvedValue({ code: 'GENERATED', usage: null })
    mockRecordUsage.mockReset()
    generateTitle.mockReset().mockResolvedValue('Some Title')
    providerInfo.mockClear()
  })

  it('exposes generateTitle from the AI composable', async () => {
    const v = useWidgetVersions(() => 'w-1')
    await v.refresh()
    const title = await v.generateTitle('a btc chart')
    expect(generateTitle).toHaveBeenCalledWith('a btc chart')
    expect(title).toBe('Some Title')
  })

  it('isFirstPrompt is true only before any version exists', async () => {
    const v = useWidgetVersions(() => 'w-1')
    // Before loading a record there are no versions yet.
    expect(v.isFirstPrompt.value).toBe(true)
    await v.refresh()
    expect(v.isFirstPrompt.value).toBe(false)
  })

  it('refresh loads the record and exposes the active version + reversed history', async () => {
    const v = useWidgetVersions(() => 'w-1')

    const code = await v.refresh()

    expect(mockGetRecord).toHaveBeenCalledWith('w-1')
    expect(code).toBe('B')
    expect(v.record.value?.activeVersionId).toBe('v-1')
    expect(v.activeVersion.value?.id).toBe('v-1')
    // history is newest-first
    expect(v.history.value.map((h) => h.id)).toEqual(['v-1', 'v-0'])
  })

  it('isModified compares the draft against the active version code', async () => {
    const v = useWidgetVersions(() => 'w-1')
    await v.refresh()

    expect(v.isModified('B')).toBe(false)
    expect(v.isModified('B-changed')).toBe(true)
  })

  it('isModified ignores the pristine starter template before any version exists', async () => {
    mockGetRecord.mockResolvedValue(undefined)
    const v = useWidgetVersions(() => 'w-1')
    await v.refresh()

    expect(v.isModified(WIDGET_STARTER_TEMPLATE)).toBe(false)
    expect(v.isModified(`${WIDGET_STARTER_TEMPLATE}\n`)).toBe(true)
  })

  it('restore sets the version active and refreshes', async () => {
    const v = useWidgetVersions(() => 'w-1')
    await v.refresh()
    mockGetRecord.mockClear()

    await v.restore('v-0')

    expect(mockSetActive).toHaveBeenCalledWith('w-1', 'v-0')
    expect(mockGetRecord).toHaveBeenCalledWith('w-1')
  })

  it('saveCode adds a new version only when the draft differs', async () => {
    const v = useWidgetVersions(() => 'w-1')
    await v.refresh()

    // Same as active code -> no save.
    expect(await v.saveCode('B')).toBeNull()
    expect(mockAddVersion).not.toHaveBeenCalled()

    // Changed -> appends a version.
    const res = await v.saveCode('B-new')
    expect(res).toEqual({ savedVersion: true })
    expect(mockAddVersion).toHaveBeenCalledWith(
      'w-1',
      expect.objectContaining({ code: 'B-new', parentId: 'v-1' })
    )
  })

  it('generate calls the AI with prior context and saves the returned code', async () => {
    const v = useWidgetVersions(() => 'w-1')
    await v.refresh()

    const res = await v.generate('  make a chart  ')

    expect(res).toEqual({ savedVersion: true })
    expect(generateCode).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: 'make a chart', previousCode: 'B' })
    )
    expect(providerInfo).toHaveBeenCalled()
    expect(mockAddVersion).toHaveBeenCalledWith(
      'w-1',
      expect.objectContaining({ prompt: 'make a chart', code: 'GENERATED' })
    )
    // No usage reported -> nothing to account.
    expect(mockRecordUsage).not.toHaveBeenCalled()
  })

  it('generate stores the token spend on the version and records a usage event', async () => {
    const usage = { inputTokens: 1200, outputTokens: 800, cacheReadTokens: 50, cacheWriteTokens: 0 }
    generateCode.mockResolvedValue({ code: 'GENERATED', usage })
    const v = useWidgetVersions(() => 'w-1')
    await v.refresh()

    await v.generate('make a chart')

    // The version carries what it cost to produce (widget history display).
    expect(mockAddVersion).toHaveBeenCalledWith('w-1', expect.objectContaining({ usage }))
    // And the account history gets one event tied to that version.
    expect(mockRecordUsage).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'widget', widgetId: 'w-1', versionId: 'v-new', usage })
    )
  })

  it('generate bumps the shared revision so the host reloads the running code', async () => {
    // The widget that started the request may have unmounted (user toggled to the
    // UI view mid-stream), so completion is signalled through shared state, not an
    // emit. WidgetView watches this revision to reload the freshly persisted code.
    const v = useWidgetVersions(() => 'w-rev')
    await v.refresh()
    const revision = useWidgetGeneration('w-rev').revision
    const before = revision.value

    await v.generate('make a chart')
    expect(revision.value).toBe(before + 1)

    // A failed generation must NOT signal completion.
    generateCode.mockRejectedValueOnce(new Error('boom'))
    await v.generate('again')
    expect(revision.value).toBe(before + 1)
  })

  it('generate returns null for empty prompts and on AI failure', async () => {
    const v = useWidgetVersions(() => 'w-1')
    await v.refresh()

    expect(await v.generate('   ')).toBeNull()
    expect(generateCode).not.toHaveBeenCalled()

    generateCode.mockRejectedValueOnce(new Error('boom'))
    expect(await v.generate('try')).toBeNull()
  })

  // updateCurrent used to call updateVersionCode, rewriting the active version's `code` IN
  // PLACE while keeping its id, its createdAt and its token count — so one version id could
  // stand for code that never came from that generation, and if it had already been published
  // the public copy still held the OLD code under the same id. An immutable, attributable
  // history cannot allow that, so the edit is APPENDED as a superseding version instead.
  it('updateCurrent appends a superseding version instead of rewriting one in place', async () => {
    const v = useWidgetVersions(() => 'w-1')
    await v.refresh()

    expect(await v.updateCurrent('B')).toBeNull() // unchanged
    expect(mockAddVersion).not.toHaveBeenCalled()

    const res = await v.updateCurrent('B-edited')
    expect(res).toEqual({ savedVersion: true })
    // Nothing is mutated…
    expect(mockUpdateCode).not.toHaveBeenCalled()
    // …a new version is added, parented to the one it supersedes and marked as an amend.
    expect(mockAddVersion).toHaveBeenCalledWith('w-1', expect.objectContaining({
      code: 'B-edited',
      parentId: 'v-1',
      provenance: expect.objectContaining({ origin: 'amend' })
    }))
  })

  // The Code tab edits index.js alone while a version is committed as a whole tree, so a
  // save has to carry the active version's other files across. Committing the draft as a
  // bare `code` wrote a single-file version whose index.js still imported the lib that had
  // just been dropped — the widget broke on the first hand edit after the agent split it.
  describe('hand edits of a multi-file widget keep the rest of the tree', () => {
    const entry = "import { x } from './lib/x.js'\nexport function render(){}"
    const tree = [{ path: 'index.js', code: entry }, { path: 'lib/x.js', code: 'export const x = 1' }]
    beforeEach(() => {
      mockGetRecord.mockResolvedValue({
        widgetId: 'w-1',
        activeVersionId: 'v-1',
        versions: [{ id: 'v-1', prompt: 'split it', code: entry, files: tree, createdAt: 2 }]
      })
    })

    it('saveCode commits the edited entry alongside the untouched helper files', async () => {
      const v = useWidgetVersions(() => 'w-1')
      await v.refresh()
      const edited = entry.replace('render(){}', 'render(){ /* edited */ }')
      await v.saveCode(edited)
      expect(mockAddVersion).toHaveBeenCalledWith('w-1', expect.objectContaining({
        code: edited,
        files: [{ path: 'index.js', code: edited }, { path: 'lib/x.js', code: 'export const x = 1' }]
      }))
    })

    it('updateCurrent does the same for an amend', async () => {
      const v = useWidgetVersions(() => 'w-1')
      await v.refresh()
      await v.updateCurrent(`${entry}\n// amended`)
      expect(mockAddVersion).toHaveBeenCalledWith('w-1', expect.objectContaining({
        files: [{ path: 'index.js', code: `${entry}\n// amended` }, { path: 'lib/x.js', code: 'export const x = 1' }],
        provenance: expect.objectContaining({ origin: 'amend' })
      }))
    })
  })

  it('saveCode of a single-file widget commits no files key at all', async () => {
    const v = useWidgetVersions(() => 'w-1')
    await v.refresh()
    await v.saveCode('B-new')
    const input = mockAddVersion.mock.calls[0]![1]
    expect(input).not.toHaveProperty('files')
  })

  it('saveCode labels a hand-written version as manual rather than reusing the AI prompt', async () => {
    const v = useWidgetVersions(() => 'w-1')
    await v.refresh()

    await v.saveCode('hand written')
    // The prompt used to be inherited from the PREVIOUS version "for display continuity",
    // which showed an AI prompt above code the model never wrote — and with `usage` absent it
    // was indistinguishable from an AI version predating token accounting.
    expect(mockAddVersion).toHaveBeenCalledWith('w-1', expect.objectContaining({
      prompt: '(manual edit)',
      code: 'hand written',
      provenance: expect.objectContaining({ origin: 'manual' })
    }))
  })

  it('stamps AI builds with the model and mode that produced them', async () => {
    const v = useWidgetVersions(() => 'w-1')
    await v.refresh()

    await v.commitGeneratedCode({ prompt: 'a chart', code: 'CODE' })
    expect(mockAddVersion).toHaveBeenCalledWith('w-1', expect.objectContaining({
      provenance: expect.objectContaining({ origin: 'ai' })
    }))
  })
})
