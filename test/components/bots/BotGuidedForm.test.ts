import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotGuidedForm from '~/components/bots/BotGuidedForm.vue'
import { emptyBuilder, withProcessor } from '~/bots/builder'
import type { Delivery } from '~/bots/contract'

const base = {
  builder: emptyBuilder(),
  connections: [],
  saving: false,
  saveError: '',
  editing: false
}

const dbConn = {
  id: 'conn-1',
  providerId: 'postgres',
  label: 'Warehouse',
  environment: null,
  accountId: null,
  createdAt: '2026-07-26T00:00:00Z'
}

describe('BotGuidedForm', () => {
  it('keeps every section reachable, with the bot read back as a sentence', async () => {
    const wrapper = await mountSuspended(BotGuidedForm, { props: base })
    // Section headers — nothing hidden behind node taps.
    expect(wrapper.text()).toContain('What kind of bot')
    expect(wrapper.text()).toContain('What to watch')
    expect(wrapper.text()).toContain('When to fire')
    expect(wrapper.text()).toContain('How often to check')
    expect(wrapper.text()).toContain('Where alerts go')
    expect(wrapper.text()).toContain('Advanced')
    // The live summary reads the default threshold draft in plain language.
    expect(wrapper.get('[data-bots-summary]').text())
      .toBe('Every 15m: alert when BTCUSDT close is above 0 → Inbox')
    // The processor description is visible inline.
    expect(wrapper.text()).toContain('Fires when a price field crosses a fixed level.')
  })

  it('collapses the optional sections by default, reading each default back as a chip', async () => {
    const wrapper = await mountSuspended(BotGuidedForm, { props: base })
    // Everything past the essentials starts closed — a new bot is deployable as-is.
    for (const s of ['condition', 'cadence', 'sendTo']) {
      expect(wrapper.get(`[data-bots-section="${s}"]`).attributes('aria-expanded')).toBe('false')
    }
    expect(wrapper.get('[data-bots-optional-hint]').text()).toContain('working default')
    // The header chips read the defaults back, so nothing is hidden — just tucked away.
    expect(wrapper.get('[data-bots-section="condition"]').text()).toContain('close > 0')
    expect(wrapper.get('[data-bots-section="cadence"]').text()).toContain('every 15m')
    expect(wrapper.get('[data-bots-section="sendTo"]').text()).toContain('Inbox')
    // A tap on the header expands the section.
    const cadence = wrapper.get('[data-bots-section="cadence"]')
    await cadence.trigger('click')
    expect(cadence.attributes('aria-expanded')).toBe('true')
  })

  it('pops the delivery section open when a save is rejected', async () => {
    const wrapper = await mountSuspended(BotGuidedForm, { props: base })
    expect(wrapper.get('[data-bots-section="sendTo"]').attributes('aria-expanded')).toBe('false')
    await wrapper.setProps({ saveError: 'Pick the database this bot writes to' })
    expect(wrapper.get('[data-bots-section="sendTo"]').attributes('aria-expanded')).toBe('true')
  })

  it('edits the symbol and emits a source patch', async () => {
    const wrapper = await mountSuspended(BotGuidedForm, { props: base })
    const symbol = wrapper.findAll('input').find((i) => i.attributes('placeholder') === 'BTCUSDT')
    await symbol!.setValue('ETHUSDT')
    const patches = wrapper.emitted('patch') as Array<[{ source?: { symbol?: string } }]>
    expect(patches?.at(-1)?.[0].source?.symbol).toBe('ETHUSDT')
  })

  it('edits a condition param and emits a params patch', async () => {
    const wrapper = await mountSuspended(BotGuidedForm, { props: base })
    const value = wrapper.find('input[type="number"]')
    await value.setValue('4000')
    const patches = wrapper.emitted('patch') as Array<[{ params?: { value?: number } }]>
    expect(patches?.at(-1)?.[0].params?.value).toBe(4000)
  })

  it('wires an output from its delivery card switch', async () => {
    const wrapper = await mountSuspended(BotGuidedForm, { props: base })
    const switches = wrapper.findAll('button[role="switch"]')
    expect(switches).toHaveLength(4)
    // notify / bus / webhook / db, in order — bus is unwired on the default draft.
    await switches[1]!.trigger('click')
    expect(wrapper.emitted('toggleDelivery')?.[0]).toEqual(['bus'])
  })

  it('holds the last output and the destination-less webhook/database switches', async () => {
    const wrapper = await mountSuspended(BotGuidedForm, { props: base })
    const switches = wrapper.findAll('button[role="switch"]')
    // notify is the only wired output → can't be turned off.
    expect(switches[0]!.attributes('disabled')).toBeDefined()
    // webhook and db have no destination yet → can't be turned on.
    expect(switches[2]!.attributes('disabled')).toBeDefined()
    expect(switches[3]!.attributes('disabled')).toBeDefined()
  })

  it('reveals the webhook URL field and emits its patch; a valid URL unlocks the switch', async () => {
    const wrapper = await mountSuspended(BotGuidedForm, { props: base })
    const cta = wrapper.findAll('button').find((b) => b.text().includes('Set up the webhook URL'))
    await cta!.trigger('click')
    const url = wrapper.findAll('input').find((i) => (i.attributes('placeholder') ?? '').startsWith('https://discord'))
    await url!.setValue('https://example.com/hook')
    const patches = wrapper.emitted('patch') as Array<[{ webhookSink?: { url: string } }]>
    expect(patches?.at(-1)?.[0].webhookSink?.url).toBe('https://example.com/hook')

    const wired = await mountSuspended(BotGuidedForm, {
      props: { ...base, builder: { ...emptyBuilder(), webhookSink: { url: 'https://example.com/hook' } } }
    })
    expect(wired.findAll('button[role="switch"]')[2]!.attributes('disabled')).toBeUndefined()
  })

  it('nudges to connect a database when none exists', async () => {
    const wrapper = await mountSuspended(BotGuidedForm, { props: base })
    const nudge = wrapper.findAll('button').find((b) => b.text().includes('Enable a database'))
    await nudge!.trigger('click')
    expect(wrapper.emitted('connect')?.[0]).toEqual(['db'])
  })

  it('reveals the database destination fields once set up, and enables the switch when ready', async () => {
    const builder = { ...emptyBuilder(), delivery: ['notify', 'db'] as Delivery[], dbSink: { connectionId: 'conn-1', table: 'bot_signals' } }
    const wrapper = await mountSuspended(BotGuidedForm, { props: { ...base, builder, connections: [dbConn] } })
    // Wired db → destination fields are open, with the CREATE TABLE helper.
    expect(wrapper.text()).toContain('Create this table first')
    const switches = wrapper.findAll('button[role="switch"]')
    expect(switches[3]!.attributes('disabled')).toBeUndefined()
  })

  it('explains no-condition processors instead of showing params', async () => {
    const builder = { ...withProcessor(emptyBuilder(), 'digest') }
    const wrapper = await mountSuspended(BotGuidedForm, { props: { ...base, builder } })
    expect(wrapper.text()).toContain('sends a snapshot on every check')
    expect(wrapper.find('input[type="number"]').exists()).toBe(false)
  })

  it('walks an account bot without a broker to the connections card', async () => {
    const builder = { ...withProcessor(emptyBuilder(), 'new-trade') }
    const wrapper = await mountSuspended(BotGuidedForm, { props: { ...base, builder } })
    const cta = wrapper.findAll('button').find((b) => b.text().includes('Connect a broker'))
    await cta!.trigger('click')
    expect(wrapper.emitted('connect')?.[0]).toEqual(['account'])
  })

  it('keeps the topic behind the Advanced disclosure', async () => {
    const wrapper = await mountSuspended(BotGuidedForm, { props: base })
    const toggle = wrapper.get('button[data-bots-advanced-toggle]')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    const topic = wrapper.findAll('input').find((i) => i.attributes('placeholder') === 'alert')
    await topic!.setValue('my-alert')
    const patches = wrapper.emitted('patch') as Array<[{ topic?: string }]>
    expect(patches?.at(-1)?.[0].topic).toBe('my-alert')
  })

  it('emits save from the single Deploy CTA and newBot from the reset', async () => {
    const wrapper = await mountSuspended(BotGuidedForm, { props: base })
    const deploy = wrapper.findAll('button').find((b) => b.text().includes('Deploy bot'))
    await deploy!.trigger('click')
    expect(wrapper.emitted('save')).toBeTruthy()
    const fresh = wrapper.findAll('button').find((b) => b.text().trim() === 'New')
    await fresh!.trigger('click')
    expect(wrapper.emitted('newBot')).toBeTruthy()
  })

  it('hides the New button when allowNew is off (Mission Control edit modal)', async () => {
    const wrapper = await mountSuspended(BotGuidedForm, { props: { ...base, editing: true, allowNew: false } })
    expect(wrapper.findAll('button').some((b) => b.text().trim() === 'New')).toBe(false)
    expect(wrapper.findAll('button').some((b) => b.text().includes('Save changes'))).toBe(true)
  })
})
