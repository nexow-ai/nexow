// @vitest-environment node
//
// `requireDirectCallers` — the relay-side repair for Anthropic server-tool specs.
// The _20260209 web_search / web_fetch generation defaults to code-execution callers
// (dynamic filtering), which models without programmatic tool calling (Haiku 4.5)
// reject with a hard 400 for the whole request. The browser specs carry
// `allowed_callers: ['direct']`, but the platform relays forward whatever bundle the
// tab is running, so the server fills the field in itself. Pinned here: which specs
// it touches, which it leaves alone — by reference, so nothing else in the array is
// re-shaped on its way to the SDK.

import { describe, it, expect } from 'vitest'
import { requireDirectCallers } from '~~/server/utils/anthropicServerTools'

describe('requireDirectCallers', () => {
  it('adds allowed_callers: [direct] to a bare _20260209 web_search / web_fetch spec', () => {
    const out = requireDirectCallers([
      { type: 'web_search_20260209', name: 'web_search', max_uses: 5 },
      { type: 'web_fetch_20260209', name: 'web_fetch' }
    ])
    expect(out).toEqual([
      { type: 'web_search_20260209', name: 'web_search', max_uses: 5, allowed_callers: ['direct'] },
      { type: 'web_fetch_20260209', name: 'web_fetch', allowed_callers: ['direct'] }
    ])
  })

  it('returns a spec that already sets allowed_callers by reference, whatever the list says', () => {
    const direct = { type: 'web_search_20260209', name: 'web_search', allowed_callers: ['direct'] }
    const ptc = { type: 'web_search_20260209', name: 'web_search', allowed_callers: ['code_execution_20260120'] }
    const out = requireDirectCallers([direct, ptc])
    expect(out[0]).toBe(direct)
    expect(out[1]).toBe(ptc)
  })

  it('treats an EMPTY allowed_callers list as unset — the API would apply its default', () => {
    expect(requireDirectCallers([{ type: 'web_search_20260209', name: 'web_search', allowed_callers: [] }]))
      .toEqual([{ type: 'web_search_20260209', name: 'web_search', allowed_callers: ['direct'] }])
  })

  it('leaves pre-20260209 server-tool versions alone — they already default to direct', () => {
    const basic = { type: 'web_search_20250305', name: 'web_search', max_uses: 5 }
    const fetch = { type: 'web_fetch_20250910', name: 'web_fetch' }
    const out = requireDirectCallers([basic, fetch])
    expect(out[0]).toBe(basic)
    expect(out[1]).toBe(fetch)
  })

  it('leaves client tool defs, other server tools and junk entries untouched by reference', () => {
    const clientDef = { name: 'list_connections', description: 'd', input_schema: { type: 'object', properties: {} } }
    const codeExec = { type: 'code_execution_20260120', name: 'code_execution' }
    const junk = [null, 'web_search_20260209', 42, { type: 7 }]
    const out = requireDirectCallers([clientDef, codeExec, ...junk])
    expect(out[0]).toBe(clientDef)
    expect(out[1]).toBe(codeExec)
    expect(out.slice(2)).toEqual(junk)
    expect(out[5]).toBe(junk[3])
  })

  it('does not mutate the input array or its specs', () => {
    const bare = { type: 'web_search_20260209', name: 'web_search' }
    const input = [bare]
    requireDirectCallers(input)
    expect(bare).toEqual({ type: 'web_search_20260209', name: 'web_search' })
    expect(input).toHaveLength(1)
  })
})
