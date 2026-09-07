import { describe, it, expect, vi, afterEach } from 'vitest'
import { nextTick, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LinksHost from '~/components/links/LinksHost.vue'

// Feed the host a controllable wire list and a trivial active-code resolver, so
// it mounts deterministically without the wire store / IndexedDB.
const links = ref<{ id: string, enabled: boolean, code: string }[]>([])
const load = vi.fn(async () => {})
vi.mock('~/composables/links/useLinks', () => ({ useLinks: () => ({ links, load }) }))
vi.mock('~/widgets/db/linkDb', () => ({ activeLinkCode: (l: { code: string }) => l.code }))

const stubs = { LinksRuntime: true }
const mount = () => mountSuspended(LinksHost, { global: { stubs } })
const runtimes = (w: Awaited<ReturnType<typeof mount>>) => w.findAllComponents({ name: 'LinksRuntime' })

// The election register is module state shared by every instance, so a host left
// mounted would own the next case's wires.
const open: Awaited<ReturnType<typeof mount>>[] = []
afterEach(() => {
  while (open.length) open.pop()!.unmount()
})
async function mountHost() {
  const w = await mount()
  open.push(w)
  return w
}

describe('LinksHost', () => {
  it('mounts one hidden runtime per enabled wire that has code, and loads the store', async () => {
    links.value = [
      { id: 'l1', enabled: true, code: 'export function connect(){}' },
      { id: 'l2', enabled: false, code: 'export function connect(){}' }, // disabled → skipped
      { id: 'l3', enabled: true, code: '' } // no code → skipped
    ]
    const wrapper = await mountHost()
    expect(runtimes(wrapper)).toHaveLength(1)
    expect(load).toHaveBeenCalled()
  })

  it('renders nothing runnable when there are no wires', async () => {
    links.value = []
    const wrapper = await mountHost()
    expect(runtimes(wrapper)).toHaveLength(0)
  })

  // There is one canvas per screen per workspace and they are all mounted at once, so
  // without an election every screen would build its own iframe for every wire — and
  // any one of them unmounting would unregister the wire for the whole app.
  describe('single-owner election', () => {
    it('runs the wires in exactly one host however many are mounted', async () => {
      links.value = [{ id: 'l1', enabled: true, code: 'export function connect(){}' }]
      const first = await mountHost()
      const second = await mountHost()
      const third = await mountHost()

      expect(runtimes(first)).toHaveLength(1)
      expect(runtimes(second)).toHaveLength(0)
      expect(runtimes(third)).toHaveLength(0)
    })

    it('hands ownership to the next host when the owner unmounts', async () => {
      links.value = [{ id: 'l1', enabled: true, code: 'export function connect(){}' }]
      const first = await mountHost()
      const second = await mountHost()
      expect(runtimes(second)).toHaveLength(0)

      open.splice(open.indexOf(first), 1)
      first.unmount()
      await nextTick()

      expect(runtimes(second)).toHaveLength(1)
    })
  })
})
