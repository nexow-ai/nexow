// The bot's Code tab. What matters here is the VALIDATION STRIP and the gate it drives:
// a widget's broken module fails in a tile the author is looking at, but a bot runs
// unattended in the cloud, so a configuration that cannot run has to be refused at the
// keyboard rather than discovered in tomorrow's run log.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotCodeTab from '~/components/bots/BotCodeTab.vue'
import { emptyBuilder } from '~/bots/builder'
import { builderToDoc, serializeBotDoc } from '~/bots/source'

const VALID = serializeBotDoc(builderToDoc(emptyBuilder()))

const props = (over: Record<string, unknown> = {}) => ({
  modelValue: VALID,
  activeCode: VALID,
  isModified: false,
  saving: false,
  saveError: null,
  ...over
})

/** The commit button, found by its label rather than by position — the row also holds
 *  Cancel and Format. */
function commitButton(wrapper: { findAll: (s: string) => { text: () => string }[] }) {
  return wrapper.findAll('button').find((b) => b.text().includes('Save as new version'))
}

describe('BotCodeTab', () => {
  it('lists bot.json in the explorer, so a bot reads as a repo like a widget does', async () => {
    const wrapper = await mountSuspended(BotCodeTab, { props: props() })
    expect(wrapper.text()).toContain('bot.json')
  })

  it('says nothing is pending when the draft matches what is running', async () => {
    const wrapper = await mountSuspended(BotCodeTab, { props: props() })
    expect(wrapper.text()).toContain('the bot is running')
    expect(wrapper.find('[data-bot-code-problem]').exists()).toBe(false)
    // No save row at all: there is nothing to save, so offering the action would be a lie.
    expect(commitButton(wrapper as never)).toBeUndefined()
  })

  it('reports malformed JSON while it is still being typed', async () => {
    const wrapper = await mountSuspended(BotCodeTab, {
      props: props({ modelValue: '{ "title": ', isModified: true })
    })
    expect(wrapper.find('[data-bot-code-problem]').exists()).toBe(true)
  })

  it('refuses a document the executor would refuse, and says why', async () => {
    const broken = JSON.parse(VALID)
    broken.spec.processor = 'not-a-processor'
    const wrapper = await mountSuspended(BotCodeTab, {
      props: props({ modelValue: JSON.stringify(broken, null, 2), isModified: true })
    })
    const problem = wrapper.get('[data-bot-code-problem]')
    // The executor's own words — the same validateSpec message, not a generic "invalid".
    expect(problem.text()).toContain('not-a-processor')
  })

  it('disables the commit while the draft cannot run', async () => {
    const wrapper = await mountSuspended(BotCodeTab, {
      props: props({ modelValue: '{ "title": ', isModified: true })
    })
    const btn = wrapper.findAll('button').find((b) => b.text().includes('Save as new version'))
    expect(btn).toBeTruthy()
    expect(btn!.attributes('disabled')).toBeDefined()
  })

  it('enables the commit once the draft is a runnable bot', async () => {
    const edited = JSON.parse(VALID)
    edited.title = 'Renamed'
    const wrapper = await mountSuspended(BotCodeTab, {
      props: props({ modelValue: JSON.stringify(edited, null, 2), isModified: true })
    })
    const btn = wrapper.findAll('button').find((b) => b.text().includes('Save as new version'))
    expect(btn).toBeTruthy()
    expect(btn!.attributes('disabled')).toBeUndefined()
  })

  it('surfaces a failed WRITE separately from an invalid document', async () => {
    // Different failures, different fixes: one is "your bot is wrong", the other is
    // "your bot is fine and we could not store it". Collapsing them would send the user
    // hunting for a typo that does not exist.
    const wrapper = await mountSuspended(BotCodeTab, {
      props: props({ isModified: true, saveError: 'permission denied' })
    })
    expect(wrapper.find('[data-bot-code-problem]').exists()).toBe(false)
    expect(wrapper.text()).toContain('permission denied')
  })
})
