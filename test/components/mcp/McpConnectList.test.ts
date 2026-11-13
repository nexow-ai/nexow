// The "Connect an AI agent" list (Account → Security → Connected apps, and the Copilot panel's
// header popover). Each row must do the one thing its agent can take: Cursor and VS Code are
// real links onto their install prompt, terminal agents get their command on the clipboard, and
// claude.ai / ChatGPT get the MCP URL copied while their settings open in a new tab. All of it
// points at THIS deployment's /mcp — never a hard-coded production URL.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import McpConnectList from '~/components/mcp/McpConnectList.vue'
import { CLAUDE_CONNECTORS_URL, mcpServerName, mcpServerUrl } from '~/utils/security/mcpClients'

const { notifyMock } = vi.hoisted(() => ({ notifyMock: vi.fn() }))
vi.mock('~/utils/notify', () => ({ notify: notifyMock }))

const writeText = vi.fn(async (_text: string) => {})
let openSpy: ReturnType<typeof vi.spyOn>

const origin = () => window.location.origin
const row = (wrapper: Awaited<ReturnType<typeof mountSuspended>>, id: string) => wrapper.find(`[data-client="${id}"]`)

beforeEach(() => {
  writeText.mockClear()
  notifyMock.mockClear()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  openSpy = vi.spyOn(window, 'open').mockReturnValue(null)
})

afterEach(() => {
  openSpy.mockRestore()
})

describe('McpConnectList', () => {
  it('lists every agent and this deployment\'s MCP URL', async () => {
    const wrapper = await mountSuspended(McpConnectList)
    for (const id of ['claude-code', 'codex', 'cursor', 'vscode', 'claude', 'chatgpt', 'gemini']) {
      expect(row(wrapper, id).exists()).toBe(true)
    }
    expect(wrapper.text()).toContain(mcpServerUrl(origin()))
  })

  it('makes Cursor and VS Code real links onto their install prompts', async () => {
    const wrapper = await mountSuspended(McpConnectList)
    const cursor = row(wrapper, 'cursor').find('a')
    expect(cursor.attributes('href')).toMatch(/^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?name=/)
    const vscode = row(wrapper, 'vscode').find('a')
    expect(vscode.attributes('href')).toMatch(/^vscode:mcp\/install\?/)
    expect(decodeURIComponent(vscode.attributes('href')!)).toContain(mcpServerUrl(origin()))
  })

  it('copies the Claude Code command, named for this deployment', async () => {
    const wrapper = await mountSuspended(McpConnectList)
    await row(wrapper, 'claude-code').find('button').trigger('click')
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const name = mcpServerName(origin())
    expect(writeText.mock.calls[0]![0]).toBe(
      `claude mcp add --transport http --scope user ${name} ${mcpServerUrl(origin())} && claude mcp login ${name}`
    )
    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({ level: 'success' }))
    expect(wrapper.emitted('done')?.[0]).toEqual(['claude-code'])
  })

  it('copies the URL and opens Claude\'s connector settings for claude.ai', async () => {
    const wrapper = await mountSuspended(McpConnectList)
    await row(wrapper, 'claude').find('button').trigger('click')
    await vi.waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1))
    expect(writeText).toHaveBeenCalledWith(mcpServerUrl(origin()))
    expect(openSpy).toHaveBeenCalledWith(CLAUDE_CONNECTORS_URL, '_blank', 'noopener')
  })

  it('says so when the clipboard refuses', async () => {
    writeText.mockRejectedValueOnce(new Error('denied'))
    const wrapper = await mountSuspended(McpConnectList)
    await row(wrapper, 'codex').find('button').trigger('click')
    await vi.waitFor(() => expect(notifyMock).toHaveBeenCalledTimes(1))
    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }))
  })

  it('drops the per-agent hints in the compact (popover) layout', async () => {
    const full = await mountSuspended(McpConnectList)
    const compact = await mountSuspended(McpConnectList, { props: { compact: true } })
    expect(row(full, 'gemini').text()).toContain('/mcp auth')
    expect(row(compact, 'gemini').text()).not.toContain('/mcp auth')
  })
})
