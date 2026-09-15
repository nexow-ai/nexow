// `addFiles` — the commit half of the Code tab's upload button.
//
// The merge itself is pure and covered in test/widgets/upload.test.ts. What is worth
// pinning here is the part that touches app state: which version the upload is merged
// INTO, that it lands as a real commit on the rail (parented, stamped, active), and that
// a compiled copy refuses it.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { useWidgetVersions } from '~/composables/widgets/useWidgetVersions'
import { useWidgetVersionPick } from '~/composables/widgets/useWidgetVersionPick'
import { addVersion, getWidgetRecord } from '~/widgets/db'
import { versionFiles } from '~/widgets/files'

// The AI half of the composable is never reached by an upload; stub it so no request
// machinery (or API key state) has to exist for this suite.
vi.mock('~/composables/codegen/useWidgetAI', () => ({
  useWidgetAI: () => ({
    generate: vi.fn(),
    generateTitle: vi.fn(),
    generating: ref(false),
    streamedCode: ref(''),
    error: ref(null),
    abort: vi.fn()
  })
}))
vi.mock('~/composables/codegen/useWidgetGeneration', () => ({
  useWidgetGeneration: () => ({ revision: ref(0) })
}))
vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({
    providerInfo: () => [],
    connectedVenueBriefs: () => [],
    connectedVenueDocs: () => []
  })
}))
vi.mock('~/composables/codegen/useApiKey', () => ({
  useApiKey: () => ({ mode: ref('private'), model: ref('claude-test') })
}))

const ENTRY = 'export async function render(ctx) { ctx.mount.textContent = "v1" }'

async function seed(widgetId: string, code = ENTRY, files?: { path: string; code: string }[]) {
  return addVersion(widgetId, { prompt: 'first', code, ...(files ? { files } : {}) })
}

let n = 0
function nextId() {
  return `w-upload-${++n}`
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useWidgetVersions().addFiles', () => {
  it('commits the merged tree as a NEW active version', async () => {
    const id = nextId()
    const first = await seed(id)
    const versions = useWidgetVersions(() => id)
    await versions.refresh()

    const plan = await versions.addFiles([{ name: 'lib/color.js', text: 'export const red = 1' }])
    expect(plan.savedVersion).toBe(true)
    expect(plan.added).toEqual(['lib/color.js'])

    const record = (await getWidgetRecord(id))!
    expect(record.versions).toHaveLength(2)
    const committed = record.versions.at(-1)!
    expect(record.activeVersionId).toBe(committed.id)
    expect(committed.parentId).toBe(first.id)
    expect(committed.provenance?.origin).toBe('manual')
    expect(committed.prompt).toContain('lib/color.js')
    // The entry survives the merge untouched, and `code` still holds it (every legacy
    // reader depends on that).
    expect(committed.code).toBe(ENTRY)
    expect(versionFiles(committed).map((f) => f.path)).toEqual(['index.js', 'lib/color.js'])
  })

  it('merges into the SELECTED version, not the running one', async () => {
    const id = nextId()
    const v1 = await seed(id, 'export const render = () => "v1"', [
      { path: 'index.js', code: 'export const render = () => "v1"' },
      { path: 'lib/only-in-v1.js', code: 'export const a = 1' }
    ])
    await addVersion(id, { prompt: 'second', code: 'export const render = () => "v2"' })

    const versions = useWidgetVersions(() => id)
    await versions.refresh()
    // Read v1 from the rail; the widget keeps running v2.
    versions.select(v1.id)
    await versions.refresh()

    await versions.addFiles([{ name: 'README.md', text: '# Doc' }])
    const committed = (await getWidgetRecord(id))!.versions.at(-1)!
    expect(committed.parentId).toBe(v1.id)
    // v1's other file came along; v2's entry did not replace it.
    expect(versionFiles(committed).map((f) => f.path)).toEqual(['index.js', 'README.md', 'lib/only-in-v1.js'])
    expect(committed.code).toBe('export const render = () => "v1"')
  })

  it('clears the reading head so the editor follows what it just committed', async () => {
    const id = nextId()
    const v1 = await seed(id)
    await addVersion(id, { prompt: 'second', code: 'export const render = () => 2' })
    const versions = useWidgetVersions(() => id)
    await versions.refresh()
    versions.select(v1.id)
    expect(useWidgetVersionPick().pickedId(id)).toBe(v1.id)

    await versions.addFiles([{ name: 'a.js', text: 'export const a = 1' }])
    expect(useWidgetVersionPick().pickedId(id)).toBeNull()
    expect(versions.selectedVersion.value?.id).toBe(versions.activeVersion.value?.id)
  })

  it('refuses without writing when the merge cannot be committed', async () => {
    const id = nextId()
    await seed(id)
    const versions = useWidgetVersions(() => id)
    await versions.refresh()

    const plan = await versions.addFiles([{ name: 'logo.png', text: 'x' }])
    expect(plan.savedVersion).toBe(false)
    expect(plan.error).toBeTruthy()
    expect((await getWidgetRecord(id))!.versions).toHaveLength(1)
  })

  it('refuses on a copy published COMPILED', async () => {
    const id = nextId()
    await seed(id)
    const record = (await getWidgetRecord(id))!
    // The marketplace ORIGIN stamp is what marks a compiled copy (see ~/widgets/compiled)
    // — not any local flag, so a copy of a copy is still compiled.
    const versions = useWidgetVersions(() => id)
    await versions.refresh()
    versions.record.value = { ...record, origin: { compiled: true } } as typeof record

    const plan = await versions.addFiles([{ name: 'a.js', text: 'export const a = 1' }])
    expect(plan.savedVersion).toBe(false)
    expect(plan.error).toContain('compiled')
    expect((await getWidgetRecord(id))!.versions).toHaveLength(1)
  })
})
