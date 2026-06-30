import { describe, it, expect, vi, beforeEach } from 'vitest'
import { getActiveVersion } from '~/utils/widgetDb'
import { useWidgetCode } from '~/composables/widgets/useWidgetCode'

// Control what the active version is so we can assert hydration without touching IndexedDB.
vi.mock('~/utils/widgetDb', () => ({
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
    const { activeCode, activeVersionId } = useWidgetCode()
    expect(activeCode.value).toBe('')
    expect(activeVersionId.value).toBeNull()
  })
})
