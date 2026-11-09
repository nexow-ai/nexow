// Deploy on commit: once an app widget has a deployment, every commit of its tree
// redeploys it, so the backend never runs code the editor no longer shows. An edit from
// anywhere but the builder never deploys a widget for the first time.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { useWidgetVersions } from '~/composables/widgets/useWidgetVersions'
import { addVersion, setWidgetApp } from '~/widgets/db'

vi.mock('~/composables/codegen/useWidgetAI', () => ({
  useWidgetAI: () => ({ generate: vi.fn(), generateTitle: vi.fn(), generating: ref(false), streamedCode: ref(''), error: ref(null), abort: vi.fn() })
}))
vi.mock('~/composables/codegen/useWidgetGeneration', () => ({ useWidgetGeneration: () => ({ revision: ref(0) }) }))
vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({ providerInfo: () => [], connectedVenueBriefs: () => [], connectedVenueDocs: () => [] })
}))
vi.mock('~/composables/codegen/useApiKey', () => ({ useApiKey: () => ({ mode: ref('private'), model: ref('claude-test') }) }))

const ENTRY = 'export async function render(ctx) { ctx.mount.textContent = "v1" }'
const APP_FILES = [
  { path: 'index.js', code: ENTRY },
  { path: 'app.json', code: JSON.stringify({ version: 1, slug: 'app', name: 'App' }) },
  { path: 'backend/index.js', code: 'export default {}' }
]

const fetchMock = vi.fn(async () => ({ ok: true }))
let n = 0
const nextId = () => `w-deploy-${++n}`

beforeEach(() => {
  fetchMock.mockClear()
  vi.stubGlobal('$fetch', fetchMock)
})

async function commitEdit(id: string, files?: typeof APP_FILES) {
  await addVersion(id, { prompt: 'first', code: ENTRY, ...(files ? { files } : {}) })
  const versions = useWidgetVersions(() => id)
  await versions.refresh()
  const edited = ENTRY.replace('v1', 'v2')
  await versions.saveCode(edited)
  return versions
}

describe('useWidgetVersions: deploy on commit', () => {
  it('redeploys an app tree whose deployment is live, with the new active version', async () => {
    const id = nextId()
    await addVersion(id, { prompt: 'first', code: ENTRY, files: APP_FILES })
    await setWidgetApp(id, { target: 'own', deploymentId: 'd1', status: { state: 'live', versionId: 'old', at: 1 } })
    const versions = useWidgetVersions(() => id)
    await versions.refresh()
    await versions.saveCode(ENTRY.replace('v1', 'v2'))
    // After the outbox has flushed: the server reads the tree from the cloud.
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { method: string; body: { widgetId: string; versionId: string } }]
    expect(url).toBe('/api/widgets/apps/deploy')
    expect(init.method).toBe('POST')
    expect(init.body.widgetId).toBe(id)
    expect(init.body.versionId).toBe(versions.activeVersion.value?.id)
  })

  it('holds what needs the owner\'s yes on every deploy nobody pressed a button for', async () => {
    const id = nextId()
    await addVersion(id, { prompt: 'first', code: ENTRY, files: APP_FILES })
    await setWidgetApp(id, { target: 'own', deploymentId: 'd1', status: { state: 'live', versionId: 'old', at: 1 } })
    const versions = useWidgetVersions(() => id)
    await versions.refresh()
    await versions.saveCode(ENTRY.replace('v1', 'v2'))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { body: { auto?: boolean } }]
    expect(init.body.auto).toBe(true)
  })

  it('retries a deploy that lost to one already running, so that commit is not lost', async () => {
    const id = nextId()
    await addVersion(id, { prompt: 'first', code: ENTRY, files: APP_FILES })
    await setWidgetApp(id, { target: 'own', deploymentId: 'd1', status: { state: 'live', versionId: 'old', at: 1 } })
    fetchMock.mockRejectedValueOnce(Object.assign(new Error('busy'), { statusCode: 409 }))
    const versions = useWidgetVersions(() => id)
    await versions.refresh()
    await versions.saveCode(ENTRY.replace('v1', 'v2'))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: 6_000 })
  })

  it('never deploys a widget that was not deployed yet, nor a tree without a backend', async () => {
    await commitEdit(nextId(), APP_FILES)
    expect(fetchMock).not.toHaveBeenCalled()
    const plain = nextId()
    await addVersion(plain, { prompt: 'first', code: ENTRY })
    await setWidgetApp(plain, { target: 'own', deploymentId: 'd2', status: { state: 'live', at: 1 } })
    const versions = useWidgetVersions(() => plain)
    await versions.refresh()
    await versions.saveCode(ENTRY.replace('v1', 'v2'))
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
