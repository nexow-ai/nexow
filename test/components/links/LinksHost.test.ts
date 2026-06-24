import { describe, it, expect, vi } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LinksHost from '~/components/links/LinksHost.vue'

// Feed the host a controllable link list and a trivial active-code resolver, so
// it mounts deterministically without the link store / IndexedDB.
const links = ref<{ id: string, enabled: boolean, code: string }[]>([])
const load = vi.fn(async () => {})
vi.mock('~/composables/useLinks', () => ({ useLinks: () => ({ links, load }) }))
vi.mock('~/utils/linkDb', () => ({ activeLinkCode: (l: { code: string }) => l.code }))

const stubs = { LinksLinkRuntime: true }

describe('LinksHost', () => {
  it('mounts one hidden runtime per enabled link that has code, and loads the store', async () => {
    links.value = [
      { id: 'l1', enabled: true, code: 'export function connect(){}' },
      { id: 'l2', enabled: false, code: 'export function connect(){}' }, // disabled → skipped
      { id: 'l3', enabled: true, code: '' } // no code → skipped
    ]
    const wrapper = await mountSuspended(LinksHost, { global: { stubs } })
    expect(wrapper.findAllComponents({ name: 'LinksLinkRuntime' })).toHaveLength(1)
    expect(load).toHaveBeenCalled()
  })

  it('renders nothing runnable when there are no links', async () => {
    links.value = []
    const wrapper = await mountSuspended(LinksHost, { global: { stubs } })
    expect(wrapper.findAllComponents({ name: 'LinksLinkRuntime' })).toHaveLength(0)
  })
})
