// The picker behind the widget composer's "+ → Connections": what this widget can be
// built against, in the order that answers "what can I use right now?".
//
// Its job is to be COMPLETE. Two things live behind one search box because from where
// the user stands they are one question: the connectable venues (their own connections
// first, then the keyless ones, then the ones wanting a key), and the ~700-entry
// keyless public-API directory — which used to be a single opaque row called "Public
// APIs", so "use the holidays API" was something the app owned and the user could not
// point at.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ChatConnectionsPicker from '~/components/widgets/ChatConnectionsPicker.vue'
import type { PublicApi } from '~/connections/publicApiDirectory'

const APIS: PublicApi[] = [
  { name: 'Nager.Date', description: 'Public holidays for 90 countries.', url: 'https://date.nager.at/', category: 'calendar', cors: 'yes' },
  { name: 'Cat Facts', description: 'Daily cat facts.', url: 'https://catfact.ninja/', category: 'animals', cors: 'no' },
  { name: 'Open Brewery DB', description: 'Breweries and brewpubs.', url: 'https://openbrewerydb.org/', category: 'food', cors: 'yes' }
]

vi.mock('~/connections/publicApiDirectory', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadPublicApiDirectory: vi.fn(async () => ({
    source: 'test',
    criteria: { auth: 'none', https: true },
    count: APIS.length,
    categories: [],
    apis: APIS
  }))
}))

// Which venues the user has actually connected — the first group's whole reason to
// exist, and the one thing the catalog cannot tell us.
const connected = new Set<string>()
vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: vi.fn(() => ({
    connectionsForVenue: (id: string) => (connected.has(id) ? [{ id: `${id}-1` }] : []),
    ensureLoaded: vi.fn(async () => {})
  }))
}))

vi.mock('~/composables/connections/useVenueConnectorLink', () => ({
  useVenueConnectorLink: vi.fn(() => ({ openVenueConnector: vi.fn() }))
}))

const stubs = {
  UIcon: true,
  UInput: {
    props: ['modelValue'],
    emits: ['update:modelValue'],
    template: '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)">'
  }
}

const mount = (selected: string[] = []) =>
  mountSuspended(ChatConnectionsPicker, { props: { selected }, global: { stubs } })

/** Type into the one search box, which filters venues and directory entries alike. */
async function search(wrapper: Awaited<ReturnType<typeof mount>>, text: string) {
  await wrapper.find('input').setValue(text)
}

beforeEach(() => {
  connected.clear()
  vi.clearAllMocks()
})

describe('WidgetsChatConnectionsPicker', () => {
  it('groups venues by what it takes to get data out of them', async () => {
    connected.add('binance')
    const wrapper = await mount()
    const text = wrapper.text()

    expect(text).toContain('Your connections')
    expect(text).toContain('Public data — no key needed')
    expect(text).toContain('Needs an API key')
    // A venue with a saved credential leads, whatever its keyless status.
    const groups = wrapper.findAll('.mb-1 > p')
    expect(groups[0]!.text()).toContain('Your connections')
  })

  it('lists the keyless public-API directory, not just the venue that owns it', async () => {
    const wrapper = await mount()
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('Free public APIs — no key needed')
    expect(wrapper.text()).toContain('Nager.Date')
    expect(wrapper.text()).toContain('Public holidays for 90 countries.')
  })

  // The words that matter ("holidays") live in the description, and no venue carries
  // them — which is exactly why the directory has to be in this box.
  it('searches the directory by description alongside the venues', async () => {
    const wrapper = await mount()
    await wrapper.vm.$nextTick()

    await search(wrapper, 'holidays')
    expect(wrapper.text()).toContain('Nager.Date')
    expect(wrapper.text()).not.toContain('Cat Facts')
    expect(wrapper.text()).not.toContain('Binance')
  })

  it('says so rather than silently truncating when nothing matches', async () => {
    const wrapper = await mount()
    await search(wrapper, 'zzzzz-nothing')
    expect(wrapper.text()).toContain('No connections match that.')
  })

  // Pinning an entry has to carry the directory venue too, or the turn gets the API's
  // name with none of the context that says how a widget reaches it.
  it('pins a directory entry together with the venue that owns it', async () => {
    const wrapper = await mount()
    await wrapper.vm.$nextTick()
    await search(wrapper, 'Cat Facts')

    const rows = wrapper.findAll('.picker-row')
    await rows[rows.length - 1]!.trigger('click')

    expect(wrapper.emitted('toggle')).toEqual([
      ['public_apis:cat-facts@catfact.ninja'],
      ['public_apis']
    ])
  })

  it('does not re-pin the owning venue when it is already pinned', async () => {
    const wrapper = await mount(['public_apis'])
    await wrapper.vm.$nextTick()
    await search(wrapper, 'Cat Facts')

    const rows = wrapper.findAll('.picker-row')
    await rows[rows.length - 1]!.trigger('click')

    expect(wrapper.emitted('toggle')).toEqual([['public_apis:cat-facts@catfact.ninja']])
  })

  // ANY endpoint, not only the catalogued ones. The search box doubles as the URL
  // field: what you type is either a name to find or an endpoint to add, and only one
  // of those can ever parse as a URL — so no second input had to appear.
  it('offers a pasted URL as an endpoint to add, and pins it verbatim', async () => {
    const wrapper = await mount()
    await wrapper.vm.$nextTick()
    await search(wrapper, 'https://api.example.com/v1/items')

    const add = wrapper.findAll('.picker-row')[0]!
    expect(add.text()).toContain('https://api.example.com/v1/items')
    await add.trigger('click')

    expect(wrapper.emitted('toggle')).toEqual([['url:https://api.example.com/v1/items']])
    // The box clears, so the row it produced cannot be offered a second time.
    expect(wrapper.find('input').element.value).toBe('')
  })

  it('assumes https for a bare host and searches normally for anything unparseable', async () => {
    const wrapper = await mount()
    await wrapper.vm.$nextTick()
    await search(wrapper, 'api.frankfurter.app/latest')
    await wrapper.findAll('.picker-row')[0]!.trigger('click')
    expect(wrapper.emitted('toggle')).toEqual([['url:https://api.frankfurter.app/latest']])

    // A plain word is a search term, not an endpoint — no add row appears.
    const plain = await mount()
    await plain.vm.$nextTick()
    await search(plain, 'kraken')
    expect(plain.text()).not.toContain('Add this URL')
  })

  it('lists an already-added endpoint so it can be removed without retyping it', async () => {
    const wrapper = await mount(['url:https://api.example.com/v1'])
    await wrapper.vm.$nextTick()

    const row = wrapper.findAll('.picker-row-on')[0]!
    expect(row.text()).toContain('api.example.com')
    await row.trigger('click')
    expect(wrapper.emitted('toggle')).toEqual([['url:https://api.example.com/v1']])
  })

  // A 76-row list plus 700 APIs: what this conversation already carries must not be
  // something you have to scroll for.
  it('floats what is already pinned to the top of its group', async () => {
    connected.add('binance')
    const wrapper = await mount(['kraken'])
    const keylessRows = wrapper.findAll('.picker-row-on')

    expect(keylessRows.length).toBeGreaterThan(0)
    expect(keylessRows[0]!.text()).toContain('Kraken')
  })
})
