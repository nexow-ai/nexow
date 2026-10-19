import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsChatToolbar from '~/components/widgets/chat/Toolbar.vue'

const stubs = {
  UIcon: true,
  UKbd: true,
  UButton: { props: ['disabled'], emits: ['click'], template: '<button :disabled="disabled" v-bind="$attrs" @click="$emit(\'click\')"><slot /></button>' },
  UPopover: { props: ['open'], template: '<div class="popover-stub"><slot /><div v-if="open" class="popover-content"><slot name="content" /></div></div>' },
  WidgetsChatConnectionsPicker: { props: ['selected', 'initialQuery'], template: '<div class="picker-stub" :data-query="initialQuery" />' },
  AccountMessagesEmojiTrigger: true,
  NativeVoiceButton: true
}
const base = { webSearch: true, reasoningOn: false, turbo: false, venueIds: [], contextTokens: 50_000, contextLimit: 200_000, contextRatio: 0.25, showContext: true, canSend: true }
const mount = (props: any = {}) => mountSuspended(WidgetsChatToolbar, { props: { ...base, ...props }, global: { stubs } })

describe('WidgetsChatToolbar', () => {
  it('keeps the Web → Reasoning → Turbo order and reflects the pressed state', async () => {
    const w = await mount()
    const toggles = w.findAll('.composer-toggle')
    expect(toggles.map((b) => b.attributes('aria-label'))).toEqual(['Web', 'Reasoning', 'Turbo'])
    expect(toggles[0]!.attributes('aria-pressed')).toBe('true')
    await toggles[2]!.trigger('click')
    expect(w.emitted('toggle')?.[0]).toEqual(['turbo'])
    await toggles[1]!.trigger('click')
    expect(w.emitted('toggleReasoning')).toHaveLength(1)
  })

  it('reads the context meter as a percentage and offers Compact when asked', async () => {
    const w = await mount({ showCompact: true })
    expect(w.find('.context-badge-level').text()).toBe('25')
    await w.find('.context-compact').trigger('click')
    expect(w.emitted('compact')).toHaveLength(1)
  })

  it('while busy, disables the controls, keeps them rendered, and swaps Send for Stop', async () => {
    const w = await mount({ busy: true, showCompact: true })
    expect(w.find('.composer-plus').attributes('disabled')).toBeDefined()
    expect(w.findAll('.composer-toggle').every((b) => b.attributes('disabled') !== undefined)).toBe(true)
    expect(w.find('.context-compact').attributes('disabled')).toBeDefined()
    expect(w.find('[aria-label="Send"]').exists()).toBe(false)
    await w.find('[aria-label="Stop"]').trigger('click')
    expect(w.emitted('stop')).toHaveLength(1)
  })

  it('Send is disabled with nothing to send, and emits send otherwise', async () => {
    const empty = await mount({ canSend: false })
    expect(empty.find('[aria-label="Send"]').attributes('disabled')).toBeDefined()
    const w = await mount()
    await w.find('[aria-label="Send"]').trigger('click')
    expect(w.emitted('send')).toHaveLength(1)
  })

  it('openConnections opens the "+" menu on the connections step with the query', async () => {
    const w = await mount()
    ;(w.vm as unknown as { openConnections: (q?: string) => void }).openConnections('meteo')
    await w.vm.$nextTick()
    expect(w.find('.picker-stub').attributes('data-query')).toBe('meteo')
  })
})
