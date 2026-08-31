import { describe, it, expect, vi, beforeEach } from 'vitest'
import { getActiveVersion } from '~/widgets/db'
import { useWidgetCode } from '~/composables/widgets/useWidgetCode'

// Control what the active version is so we can assert hydration without touching IndexedDB.
vi.mock('~/widgets/db', () => ({
  getActiveVersion: vi.fn()
}))

const mockGetActiveVersion = vi.mocked(getActiveVersion)

describe('useWidgetCode', () => {
  beforeEach(() => {
    mockGetActiveVersion.mockReset()
  })

  it('loadCode hydrates activeCode/activeVersionId from the active version and returns its id', async () => {
    mockGetActiveVersion.mockResolvedValue({
      id: 'v-1',
      prompt: 'hello',
      code: 'export default {}',
      createdAt: 1
    })
    const { activeCode, activeVersionId, loadCode } = useWidgetCode()

    const id = await loadCode('w-1')

    expect(mockGetActiveVersion).toHaveBeenCalledWith('w-1')
    expect(id).toBe('v-1')
    expect(activeVersionId.value).toBe('v-1')
    expect(activeCode.value).toBe('export default {}')
  })

  it('falls back to empty code and null id when there is no active version', async () => {
    mockGetActiveVersion.mockResolvedValue(null)
    const { activeCode, activeVersionId, loadCode } = useWidgetCode()

    const id = await loadCode('w-empty')

    expect(id).toBeNull()
    expect(activeVersionId.value).toBeNull()
    expect(activeCode.value).toBe('')
  })

  it('starts with empty defaults before any load', () => {
    const { activeCode, activeFiles, activeVersionId } = useWidgetCode()
    expect(activeCode.value).toBe('')
    expect(activeFiles.value).toEqual([])
    expect(activeVersionId.value).toBeNull()
  })

  // The runtime links the tree it is handed and nothing else — a multi-file version
  // exposed as its entry alone fails on the first relative import ("index.js imports
  // './lib/x.js' but there is no lib/x.js in this widget"). This is the read site that
  // used to drop `files` on the floor.
  it('exposes the whole file tree of a multi-file version, entry first', async () => {
    mockGetActiveVersion.mockResolvedValue({
      id: 'v-2',
      prompt: 'split it',
      code: "import { x } from './lib/x.js'\nexport function render(){}",
      files: [
        { path: 'lib/x.js', code: 'export const x = 1' },
        { path: 'index.js', code: "import { x } from './lib/x.js'\nexport function render(){}" }
      ],
      createdAt: 2
    })
    const { activeCode, activeFiles, loadCode } = useWidgetCode()
    await loadCode('w-2')
    expect(activeCode.value).toContain('render')
    expect(activeFiles.value.map((f) => f.path)).toEqual(['index.js', 'lib/x.js'])
  })

  it('reads a legacy single-file version as a one-entry tree', async () => {
    mockGetActiveVersion.mockResolvedValue({ id: 'v-1', prompt: 'p', code: 'export function render(){}', createdAt: 1 })
    const { activeFiles, loadCode } = useWidgetCode()
    await loadCode('w-1')
    expect(activeFiles.value).toEqual([{ path: 'index.js', code: 'export function render(){}' }])
  })

  it('clears the tree when there is no active version', async () => {
    mockGetActiveVersion.mockResolvedValue(null)
    const { activeFiles, loadCode } = useWidgetCode()
    await loadCode('w-empty')
    expect(activeFiles.value).toEqual([])
  })
})
