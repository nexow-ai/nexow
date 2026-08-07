// The reactive layer over linkDb.ts. This file is about ONE invariant that the store
// has to hold rather than each caller: a pair of widgets has ONE Link between them.
//
// The canvas "Link to…" gesture always assumed that (it opened the existing link
// rather than adding a second), but the tab's picker and the natural-language planner
// called create() directly and each inserted a fresh row. Two Links between the same
// widgets both route the same events through useWidgetBus, so the second silently
// doubles every delivery — and the editor for one shows none of the other's code.
import { describe, it, expect, beforeEach } from 'vitest'
import { useLinks } from '~/composables/links/useLinks'

let n = 0
const wid = () => `w-${Date.now()}-${n++}`

describe('useLinks', () => {
  beforeEach(async () => {
    // Fresh reactive state per test — the underlying store is a useState singleton.
    await useLinks().load()
  })

  it('creates a link between two widgets', async () => {
    const links = useLinks()
    const [a, b] = [wid(), wid()]

    const created = await links.create({ sourceWidgetId: a, targetWidgetId: b })

    expect(links.get(created.id)?.sourceWidgetId).toBe(a)
    expect(links.linksFor(a).value.map((l) => l.id)).toEqual([created.id])
  })

  it('returns the existing link instead of a second one between the same pair', async () => {
    const links = useLinks()
    const [a, b] = [wid(), wid()]
    const first = await links.create({ sourceWidgetId: a, targetWidgetId: b })

    const again = await links.create({ sourceWidgetId: a, targetWidgetId: b })

    expect(again.id).toBe(first.id)
    expect(links.linksFor(a).value).toHaveLength(1)
  })

  // Direction is a property of the Link, not of the request that found it: a widget
  // opening its own tab is "source" from its point of view either way round.
  it('matches an existing link found from the other end', async () => {
    const links = useLinks()
    const [a, b] = [wid(), wid()]
    const first = await links.create({ sourceWidgetId: a, targetWidgetId: b })

    const again = await links.create({ sourceWidgetId: b, targetWidgetId: a })

    expect(again.id).toBe(first.id)
    expect(links.findBetween(b, a)?.id).toBe(first.id)
  })

  // A planner asking for two-way changes what the wiring DOES, so it is applied to the
  // link that already exists. The title is not: it may be one the user chose.
  it('applies a requested direction change to the existing link, keeping its title', async () => {
    const links = useLinks()
    const [a, b] = [wid(), wid()]
    const first = await links.create({ sourceWidgetId: a, targetWidgetId: b, title: 'Mine' })

    const again = await links.create({
      sourceWidgetId: a,
      targetWidgetId: b,
      bidirectional: true,
      title: 'Planner name'
    })

    expect(again.id).toBe(first.id)
    expect(links.get(first.id)?.bidirectional).toBe(true)
    expect(links.get(first.id)?.title).toBe('Mine')
  })

  it('keeps links between different pairs apart', async () => {
    const links = useLinks()
    const [a, b, c] = [wid(), wid(), wid()]
    await links.create({ sourceWidgetId: a, targetWidgetId: b })
    await links.create({ sourceWidgetId: a, targetWidgetId: c })

    expect(links.linksFor(a).value).toHaveLength(2)
    expect(links.findBetween(b, c)).toBeUndefined()
  })
})
