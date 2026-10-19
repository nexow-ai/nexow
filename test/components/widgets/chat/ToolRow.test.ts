import { describe, it, expect } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsChatToolRow from '~/components/widgets/chat/ToolRow.vue'
import type { WidgetTurnEvent } from '~/codegen/turnEvents'

const stubs = {
  UIcon: true,
  CodeStreamView: { props: ['code', 'busy', 'language'], template: '<pre class="code-stream-stub" :data-lang="language">{{ code }}</pre>' }
}
const tool = (over: Partial<Extract<WidgetTurnEvent, { type: 'tool' }>>): Extract<WidgetTurnEvent, { type: 'tool' }> => ({
  id: 't1', type: 'tool', name: 'read_file', status: 'done', ...over
})
const mount = (props: any) => mountSuspended(WidgetsChatToolRow, { props, global: { stubs } })

describe('WidgetsChatToolRow', () => {
  it('prints name(arg) and a collapsed ⎿ summary by default', async () => {
    const w = await mount({ event: tool({ input: { path: 'lib/api.js' }, meta: { lines: 84 }, result: 'lib/api.js (84 lines)\n1 | x' }) })
    expect(w.find('.wc-tool-name').text()).toBe('read_file')
    expect(w.find('.wc-arg').text()).toBe('lib/api.js')
    expect(w.find('.wc-result').text()).toBe('84 lines')
    expect(w.find('.wc-row-head').attributes('aria-expanded')).toBe('false')
    expect(w.find('.wc-result--body').exists()).toBe(false)
  })

  it('expands to the result text on click and reports aria-expanded', async () => {
    const w = await mount({ event: tool({ input: { path: 'lib/api.js' }, result: 'lib/api.js (2 lines)\n1 | a\n2 | b' }) })
    await w.find('.wc-row-head').trigger('click')
    expect(w.find('.wc-row-head').attributes('aria-expanded')).toBe('true')
    expect(w.find('.wc-result--body').text()).toContain('2 | b')
  })

  it('a running write_file of the streaming path shows the live code, and collapses when done', async () => {
    const event = tool({ name: 'write_file', status: 'running', input: { path: 'lib/api.js' } })
    const w = await mount({ event, streamedCode: 'export const x = 1', streamPath: 'lib/api.js' })
    expect(w.find('.code-stream-stub').exists()).toBe(true)
    expect(w.find('.code-stream-stub').attributes('data-lang')).toBe('javascript')
    await w.setProps({ event: { ...event, status: 'done', meta: { lines: 1 } } })
    await nextTick()
    expect(w.find('.code-stream-stub').exists()).toBe(false)
    expect(w.find('.wc-result').text()).toBe('1 lines')
  })

  it('does not claim another file’s stream', async () => {
    const w = await mount({ event: tool({ name: 'write_file', status: 'running', input: { path: 'index.js' } }), streamedCode: 'x', streamPath: 'lib/api.js' })
    expect(w.find('.code-stream-stub').exists()).toBe(false)
    expect(w.find('.wc-bullet').classes()).toContain('wc-bullet--run')
    // A running row carries the Nexow working mark, not a glyph.
    expect(w.find('.wc-bullet .wc-mark').exists()).toBe(true)
  })

  it('an edit_file row expands to a +/− diff', async () => {
    const w = await mount({ event: tool({ name: 'edit_file', input: { path: 'index.js', old_string: 'a\nb', new_string: 'a\nc' }, meta: { added: 1, removed: 1 } }) })
    expect(w.find('.wc-result').text()).toBe('+1 −1')
    await w.find('.wc-row-head').trigger('click')
    expect(w.findAll('.wc-diff-del').map((l) => l.text())).toEqual(['−b'])
    expect(w.findAll('.wc-diff-add').map((l) => l.text())).toEqual(['+c'])
  })

  it('an error row carries the error tone', async () => {
    const w = await mount({ event: tool({ name: 'probe_url', status: 'error', input: { url: 'https://h.example/x' }, meta: { status: 404 } }) })
    expect(w.find('.wc-bullet').classes()).toContain('wc-bullet--err')
    expect(w.find('.wc-result').classes()).toContain('wc-result--error')
    expect(w.find('.wc-arg').text()).toBe('h.example/x')
  })

  it('a run_js row titles by note, summarises the result, and expands to code + console', async () => {
    const w = await mount({ event: tool({ name: 'run_js', input: { code: 'const a = 1\nconsole.log(a)', note: 'check the math' }, result: 'console:\n1\n\nresult (number): 42' }) })
    expect(w.find('.wc-tool-name').text()).toBe('run_js')
    expect(w.find('.wc-arg').text()).toBe('check the math')
    expect(w.find('.wc-result').text()).toBe('42')
    await w.find('.wc-row-head').trigger('click')
    expect(w.find('.code-stream-stub').text()).toContain('console.log(a)')
    expect(w.find('.wc-console').text()).toContain('result (number): 42')
    const failed = await mount({ event: tool({ name: 'run_js', status: 'error', input: { code: 'x.y' }, result: 'error: TypeError: x is undefined' }) })
    expect(failed.find('.wc-arg').text()).toBe('x.y')
    expect(failed.find('.wc-result').text()).toBe('TypeError: x is undefined')
    expect(failed.find('.wc-result').classes()).toContain('wc-result--error')
  })
})
