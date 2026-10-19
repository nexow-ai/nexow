// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { pcWidgetCode, readPcWidget, pcWidgetTitle } from '~/utils/dashboard/pcWidget'

describe('pcWidget', () => {
  it('round-trips a PC widget', () => {
    const code = pcWidgetCode({ vmId: 'vm-123', os: 'ubuntu', title: 'My PC' })
    const parsed = readPcWidget(code)
    expect(parsed).toEqual({ vmId: 'vm-123', os: 'ubuntu', title: 'My PC' })
  })

  it('defaults the title from the OS', () => {
    expect(pcWidgetTitle('windows')).toBe('Windows PC')
    expect(pcWidgetTitle('kali')).toBe('Kali PC')
    const code = pcWidgetCode({ vmId: 'v1', os: 'kali' })
    expect(readPcWidget(code)?.title).toBe('Kali PC')
  })

  it('stamps the vmId so two PCs never dedup to one library entry', () => {
    const a = pcWidgetCode({ vmId: 'vm-a', os: 'ubuntu' })
    const b = pcWidgetCode({ vmId: 'vm-b', os: 'ubuntu' })
    expect(a).not.toBe(b)
  })

  it('calls ctx.embed.pc', () => {
    expect(pcWidgetCode({ vmId: 'x' })).toContain('ctx.embed.pc(pc)')
  })

  it('rejects non-PC code and bad vmId', () => {
    expect(readPcWidget(null)).toBeNull()
    expect(readPcWidget('export async function render(ctx) {}')).toBeNull()
    expect(readPcWidget(pcWidgetCode({ vmId: '' }))).toBeNull()
  })

  it('rejects code that was hand-edited away from the exact starter', () => {
    const code = pcWidgetCode({ vmId: 'v1', os: 'ubuntu' }).replace('Connecting', 'Hacked')
    expect(readPcWidget(code)).toBeNull()
  })
})
