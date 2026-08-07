// The APIs tab body. Mounts against the REAL generated directory (the component
// dynamically imports public_apis_directory.json), so these also guard the wiring
// between the generator's output shape and what the panel renders.

import { describe, it, expect, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
// Explicit import: sibling auto-imports are not reliable under mountSuspended.
import ApiDirectory from '~/components/connections/ApiDirectory.vue'
import { loadPublicApiDirectory } from '~/connections/publicApiDirectory'
import { useConnectionsPanel } from '~/composables/connections/useConnectionsPanel'
import directory from '~/assets/connections/public_apis_directory.json'

// VueWrapper, not `Awaited<ReturnType<typeof mountSuspended>>`: mountSuspended is
// generic, so naming it without a type argument resolves the wrapper to `any` and
// every findAll callback below silently becomes an implicit-any parameter.
type Wrapper = VueWrapper

/** One rendered API row — each links out to its docs. */
const rows = (w: Wrapper) => w.findAll('.api-row')

async function mount(): Promise<Wrapper> {
  // The component loads the directory with a real dynamic import, which settles
  // on the macrotask queue — flushPromises cannot wait for it. Warming the
  // module-level memo first means the component's await resolves immediately,
  // so the mount is deterministic instead of racing a module load.
  await loadPublicApiDirectory()
  const wrapper = await mountSuspended(ApiDirectory)
  await flushPromises()
  await nextTick()
  return wrapper
}

// The search input moved to the panel header (it spans every tab) — the tab body
// consumes the shared panel state, so tests drive that state directly.
async function setSearch(_wrapper: Wrapper, value: string) {
  useConnectionsPanel().connectionsSearch.value = value
  await nextTick()
}

/** Click a chip by its visible label (quick chips and category chips alike). */
async function clickChip(wrapper: Wrapper, label: string) {
  const chip = wrapper.findAll('button').find((b) => b.text().trim().startsWith(label))
  expect(chip, `no chip labelled ${label}`).toBeTruthy()
  await chip!.trigger('click')
  await nextTick()
}

describe('ConnectionsApiDirectory', () => {
  beforeEach(() => {
    // Shared panel state survives between tests in this file — start each clean.
    useConnectionsPanel().connectionsSearch.value = ''
  })

  it('renders a first page of APIs rather than all ~700 at once', async () => {
    const wrapper = await mount()
    // A narrow side panel must not mount 700 anchor rows on open.
    expect(rows(wrapper).length).toBe(60)
    expect(directory.apis.length).toBeGreaterThan(600)
    expect(wrapper.text()).toContain('Show')
  })

  it('grows the list when Show more is clicked', async () => {
    const wrapper = await mount()
    const more = wrapper.findAll('button').find((b) => b.text().includes('Show'))
    await more!.trigger('click')
    await nextTick()
    expect(rows(wrapper).length).toBe(120)
  })

  it('searches names and descriptions', async () => {
    const wrapper = await mount()
    await setSearch(wrapper, 'holiday')
    const found = rows(wrapper)
    expect(found.length).toBeGreaterThan(0)
    expect(found.length).toBeLessThan(60)
    // Every hit mentions the term somewhere in its row (name or description).
    for (const r of found) expect(r.text().toLowerCase()).toContain('holiday')
  })

  it('resets pagination when the filter changes', async () => {
    const wrapper = await mount()
    const more = wrapper.findAll('button').find((b) => b.text().includes('Show'))
    await more!.trigger('click')
    expect(rows(wrapper).length).toBe(120)

    await setSearch(wrapper, 'weather')
    // Back to one page — a narrowed set must not keep the expanded page size.
    expect(rows(wrapper).length).toBeLessThanOrEqual(60)
  })

  it('shows an empty state with a way out when nothing matches', async () => {
    const wrapper = await mount()
    await setSearch(wrapper, 'zzzzz-nothing-matches-this')
    expect(rows(wrapper)).toHaveLength(0)
    expect(wrapper.find('[role="status"]').exists()).toBe(true)
  })

  it('filters to CORS-enabled APIs', async () => {
    const wrapper = await mount()
    // Both pages are capped at PAGE_SIZE, so counts alone prove nothing — assert
    // that every surviving row is genuinely a CORS-enabled entry.
    const corsNames = new Set(directory.apis.filter((a) => a.cors === 'yes').map((a) => a.name))
    expect(corsNames.size).toBeLessThan(directory.apis.length)
    const before = rows(wrapper).map((r) => r.text())
    expect(before.some((t) => ![...corsNames].some((n) => t.includes(n)))).toBe(true)

    await clickChip(wrapper, 'CORS')
    const after = rows(wrapper)
    expect(after.length).toBeGreaterThan(0)
    for (const r of after) {
      expect([...corsNames].some((n) => r.text().includes(n))).toBe(true)
    }
  })

  it('filters by category and reflects the count on the chip', async () => {
    const wrapper = await mount()
    const animals = directory.categories.find((c) => c.id === 'animals')!
    // The category group is a collapsed <details>; open it before clicking a chip.
    ;(wrapper.find('details').element as HTMLDetailsElement).open = true
    await nextTick()
    await clickChip(wrapper, animals.name)
    expect(rows(wrapper).length).toBe(Math.min(animals.count, 60))
  })

  it('links every row out to its documentation', async () => {
    const wrapper = await mount()
    for (const r of rows(wrapper).slice(0, 10)) {
      expect(r.attributes('href')).toMatch(/^https?:\/\//)
      expect(r.attributes('rel')).toContain('noopener')
    }
  })
})
