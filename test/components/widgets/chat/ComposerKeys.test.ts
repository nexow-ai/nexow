// The composer's keyboard contract: Enter sends / queues, Shift+Enter breaks a line,
// Esc stops, "/" and "@" open the palettes, ↑ recalls, Shift+Tab flips plan mode.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsChatComposer from '~/components/widgets/chat/Composer.vue'

vi.mock('~/composables/widgets/useWidgetChatHistory', () => {
  const items: string[] = ['older prompt', 'last prompt']
  let cursor = -1
  return {
    useWidgetChatHistory: () => ({
      items,
      push: vi.fn(),
      prev: (_draft: string) => { if (cursor === -1) cursor = items.length - 1; else if (cursor > 0) cursor--; else return null; return items[cursor] ?? null },
      next: () => { if (cursor === -1) return null; if (cursor >= items.length - 1) { cursor = -1; return '' } cursor++; return items[cursor] ?? null },
      reset: () => { cursor = -1 }
    })
  }
})

const stubs = {
  UIcon: true,
  WidgetsChatToolbar: { props: ['busy', 'canSend'], emits: ['send', 'stop'], template: '<div class="toolbar-stub"><button class="send-stub" @click="$emit(\'send\')" /><button class="stop-stub" @click="$emit(\'stop\')" /></div>' },
  WidgetsChatContextChips: true,
  WidgetsChatQueue: { props: ['items'], template: '<div class="queue-stub">{{ items.length }}</div>' }
}
const base: any = {
  mode: 'build', queue: [], filePaths: ['index.js', 'lib/api.js'], venues: [{ id: 'open_meteo', name: 'Open-Meteo' }],
  webSearch: false, reasoningOn: true, turbo: false, pinnedVenues: [], staged: [], contextTokens: 0, contextLimit: 1, contextRatio: 0
}
async function mount(props: any = {}) {
  const wrapper = await mountSuspended(WidgetsChatComposer, {
    props: { ...base, draft: '', 'onUpdate:draft': (v: string) => wrapper.setProps({ draft: v }), ...props },
    global: { stubs }
  })
  return wrapper
}

async function type(w: any, text: string) {
  const ta = w.find('textarea')
  await ta.setValue(text)
  ;(ta.element as HTMLTextAreaElement).setSelectionRange(text.length, text.length)
  await ta.trigger('input')
  await nextTick()
  return ta
}

describe('WidgetsChatComposer keys', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('Enter sends the payload with plan + mentions; Shift+Enter does not', async () => {
    const w = await mount({ mode: 'plan' })
    const ta = await type(w, 'tidy @lib/api.js with @open_meteo')
    await ta.trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(w.emitted('send')).toBeUndefined()
    await ta.trigger('keydown', { key: 'Enter' })
    expect(w.emitted('send')?.[0]?.[0]).toEqual({ text: 'tidy @lib/api.js with @open_meteo', plan: true, mentionedFiles: ['lib/api.js'], mentionedVenues: ['open_meteo'] })
  })

  it('Enter while busy enqueues and clears the draft; Esc while busy stops', async () => {
    const w = await mount({ busy: true })
    const ta = await type(w, 'then dark theme')
    await ta.trigger('keydown', { key: 'Enter' })
    expect(w.emitted('enqueue')?.[0]?.[0]).toMatchObject({ text: 'then dark theme' })
    expect(w.emitted('send')).toBeUndefined()
    await nextTick()
    expect((w.find('textarea').element as HTMLTextAreaElement).value).toBe('')
    await ta.trigger('keydown', { key: 'Escape' })
    expect(w.emitted('stop')).toHaveLength(1)
  })

  it('a single-line slash command runs as a command, never as a prompt', async () => {
    const w = await mount()
    const ta = await type(w, '/reasoning deep')
    await ta.trigger('keydown', { key: 'Enter' })
    expect(w.emitted('command')?.[0]).toEqual(['reasoning', 'deep'])
    expect(w.emitted('send')).toBeUndefined()
  })

  it('"/" opens the command palette; ↓ moves; a no-arg command runs at once on Enter', async () => {
    const w = await mount()
    const ta = await type(w, '/')
    expect(w.find('.wc-palette').exists()).toBe(true)
    const first = w.find('.wc-palette-item--active').text()
    await ta.trigger('keydown', { key: 'ArrowDown' })
    expect(w.find('.wc-palette-item--active').text()).not.toBe(first)
    await type(w, '/web')
    await ta.trigger('keydown', { key: 'Enter' })
    expect(w.emitted('command')?.[0]).toEqual(['web', ''])
  })

  it('"@" after whitespace completes files and connections into the draft', async () => {
    const w = await mount()
    const ta = await type(w, 'edit @li')
    expect(w.findAll('.wc-palette-item').some((b) => b.text().startsWith('@lib/api.js'))).toBe(true)
    await ta.trigger('keydown', { key: 'Tab' })
    await nextTick()
    expect((w.find('textarea').element as HTMLTextAreaElement).value).toBe('edit @lib/api.js ')
    expect(w.find('.wc-palette').exists()).toBe(false)
    await type(w, 'use @open')
    expect(w.findAll('.wc-palette-item').some((b) => b.text().startsWith('@open_meteo'))).toBe(true)
  })

  it('↑ on an empty draft recalls the last prompt; Shift+Tab flips the mode', async () => {
    const w = await mount()
    const ta = w.find('textarea')
    await ta.trigger('keydown', { key: 'ArrowUp' })
    await nextTick()
    expect((w.find('textarea').element as HTMLTextAreaElement).value).toBe('last prompt')
    await ta.trigger('keydown', { key: 'Tab', shiftKey: true })
    expect(w.emitted('update:mode')?.[0]).toEqual(['plan'])
  })

  it('shows the hint line with the mode badge and the running placeholder', async () => {
    const w = await mount({ busy: true, mode: 'plan' })
    expect(w.find('.wc-hint').text()).toContain('esc: stop')
    expect(w.find('.wc-mode').classes()).toContain('wc-mode--plan')
    expect(w.find('textarea').attributes('placeholder')).toContain('Enter queues it')
  })
})
