// The secrets editor's one invariant: a value typed into it is handed to the parent and
// then GONE — never rendered, never left in the field, never echoed back by the row that
// now says "Set". Plus the shape of the list: the manifest's names, each with its state.
import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import AppSecretsEditor from '~/components/widgets/app/AppSecretsEditor.vue'

const EN = JSON.parse(readFileSync(join(process.cwd(), 'i18n/locales/en/widget.json'), 'utf8')).widget.app.secrets

async function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(AppSecretsEditor, {
    props: { names: ['API_KEY', 'WEBHOOK'], secrets: [{ name: 'API_KEY', set: true, updatedAt: new Date().toISOString() }], busy: null, ...props }
  })
}

describe('WidgetsAppSecretsEditor', () => {
  it('lists every manifest secret with its set / not set state', async () => {
    const w = await mount()
    const rows = w.findAll('.app-secret')
    expect(rows.map((r) => r.attributes('data-secret'))).toEqual(['API_KEY', 'WEBHOOK'])
    expect(rows[0]!.text()).toContain(EN.set)
    expect(rows[1]!.text()).toContain(EN.unset)
  })

  it('shows the empty state when the manifest declares none', async () => {
    const w = await mount({ names: [], secrets: [] })
    expect(w.text()).toContain(EN.empty)
    expect(w.findAll('input')).toHaveLength(0)
  })

  it('emits the value on Save and clears the field; the value never appears in the DOM', async () => {
    const w = await mount()
    const input = w.find('.app-secret[data-secret="WEBHOOK"] input')
    expect(input.attributes('type')).toBe('password')
    await input.setValue('s3cret-value')
    const save = w.findAll('.app-secret[data-secret="WEBHOOK"] button').find((b) => b.text().trim() === EN.save)!
    await save.trigger('click')

    expect(w.emitted('save')?.[0]).toEqual(['WEBHOOK', 's3cret-value'])
    expect((input.element as HTMLInputElement).value).toBe('')
    expect(w.html()).not.toContain('s3cret-value')
  })

  it('ignores Save on an empty field', async () => {
    const w = await mount()
    const save = w.findAll('.app-secret[data-secret="WEBHOOK"] button').find((b) => b.text().trim() === EN.save)!
    expect(save.attributes('disabled')).toBeDefined()
  })

  it('offers Clear only for a set secret and emits its name', async () => {
    const w = await mount()
    expect(w.find('.app-secret[data-secret="WEBHOOK"] button[aria-label="' + EN.clear + '"]').exists()).toBe(false)
    const clear = w.find('.app-secret[data-secret="API_KEY"] button[aria-label="' + EN.clear + '"]')
    expect(clear.exists()).toBe(true)
    await clear.trigger('click')
    expect(w.emitted('clear')?.[0]).toEqual(['API_KEY'])
  })
})
