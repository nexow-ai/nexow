// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const templateRoot = resolve(process.cwd(), 'starter/templates/todo')
const template = JSON.parse(readFileSync(`${templateRoot}/template.json`, 'utf8')) as { activeVersionId: string, versions: { id: string, file: string }[] }
const source = readFileSync(`${templateRoot}/${template.versions.find(version => version.id === template.activeVersionId)!.file}`, 'utf8')
const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach(cleanup => cleanup())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

async function boot(examples = true) {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const now = new Date()
  const day = (offset: number) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  }
  const done = { id: 'done', text: 'Keep old completed history', p: 0, day: day(-40), done: true, doneDay: day(-40), doneAt: now.getTime() - 40 * 864e5, created: 1 }
  const carried = { id: 'carried', text: 'My carried task', p: 1, day: day(0), done: false, from: day(-3), cd: day(0), created: 2 }
  const sample = { id: 'sample', text: 'Example task', p: 0, day: day(0), done: false, sample: true, created: 3 }
  const rows = new Map<string, unknown>([['meta', { seeded: true }], ['task:done', done], ['task:carried', carried]])
  if (examples) rows.set('task:sample', sample)
  const mount = document.createElement('div')
  document.body.appendChild(mount)
  const ctx = {
    mount, paused: true, state: { coached: true }, theme: { dark: false },
    setState: vi.fn(), onCleanup: (cleanup: () => void) => { cleanups.push(cleanup) },
    store: {
      list: vi.fn(async () => [...rows].map(([key, value]) => ({ key, value }))),
      put: vi.fn(async (key: string, value: unknown) => { rows.set(key, structuredClone(value)) }),
      delete: vi.fn(async (key: string) => { rows.delete(key) })
    }
  }
  const render = new Function(source.replace('export async function render(ctx)', 'return async function render(ctx)'))() as (context: typeof ctx) => Promise<void>
  await render(ctx)
  return { ctx, rows, mount, done, carried, sample }
}
function click(mount: HTMLElement, selector: string) {
  const button = mount.querySelector<HTMLButtonElement>(selector)
  expect(button, selector).not.toBeNull()
  button!.click()
}

describe('todo explicit bulk deletion', () => {
  it.each(['drop-carry', 'clear-ex'])('does not delete anything when %s is cancelled or dismissed', async (action) => {
    const { ctx, rows, mount } = await boot(action === 'clear-ex')
    const before = structuredClone([...rows])
    click(mount, `[data-act="${action}"]`)
    expect(mount.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toMatch(/^Delete /)
    click(mount, '[data-confirm="cancel"]')
    await Promise.resolve()
    expect(ctx.store.delete).not.toHaveBeenCalled()
    expect(ctx.store.put).not.toHaveBeenCalled()
    expect([...rows]).toEqual(before)
    click(mount, `[data-act="${action}"]`)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await Promise.resolve()
    expect(ctx.store.delete).not.toHaveBeenCalled()
    expect(ctx.store.put).not.toHaveBeenCalled()
  })

  it.each([['drop-carry', 'task:carried'], ['clear-ex', 'task:sample']])('deletes only the confirmed %s selection', async (action, key) => {
    const { ctx, rows, mount, done } = await boot(action === 'clear-ex')
    const initialCount = rows.size
    click(mount, `[data-act="${action}"]`)
    expect(ctx.store.delete).not.toHaveBeenCalled()
    click(mount, '[data-confirm="approve"]')
    await vi.waitFor(() => expect(ctx.store.delete).toHaveBeenCalledExactlyOnceWith(key))
    expect(rows.has(key!)).toBe(false)
    expect(rows.get('task:done')).toEqual(done)
    expect(rows.size).toBe(initialCount - 1)
  })

  it('cancels an outstanding destructive choice when the widget is cleaned up', async () => {
    const { ctx, mount } = await boot(false)
    click(mount, '[data-act="drop-carry"]')
    cleanups.splice(0).forEach(cleanup => cleanup())
    await Promise.resolve()
    expect(ctx.store.delete).not.toHaveBeenCalled()
    expect(ctx.store.put).not.toHaveBeenCalled()
  })
})
