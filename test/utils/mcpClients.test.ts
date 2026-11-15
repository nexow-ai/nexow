// @vitest-environment node
//
// "Connect an AI agent": the links and commands that point Claude Code, Codex, Cursor, VS Code
// and the rest at this deployment's Nexow MCP (server/routes/mcp.ts).
//
// What can go wrong is quiet: a deep link Cursor can't decode, a VS Code payload missing the
// `type` it requires, a command carrying a name the client rejects, or a dev build saved under
// the production name, overwriting someone's real connection. Each test pins one of those.

import { describe, expect, it } from 'vitest'
import {
  claudeCodeCommand,
  codexCommand,
  cursorInstallLink,
  geminiCommand,
  mcpClients,
  mcpServerName,
  mcpServerUrl,
  vscodeInstallLink
} from '~/utils/security/mcpClients'

const PROD = 'https://x.nexow.ai'
const URL_PROD = 'https://x.nexow.ai/mcp'

describe('mcpServerUrl', () => {
  it('is the origin plus /mcp, whatever trailing slashes the origin carries', () => {
    expect(mcpServerUrl(PROD)).toBe(URL_PROD)
    expect(mcpServerUrl('https://x.nexow.ai//')).toBe(URL_PROD)
    expect(mcpServerUrl('http://localhost:3000')).toBe('http://localhost:3000/mcp')
  })
})

describe('mcpServerName', () => {
  it('names production plain "nexow"', () => {
    expect(mcpServerName(PROD)).toBe('nexow')
    expect(mcpServerName('https://nexow.ai')).toBe('nexow')
  })

  it('gives every other deployment its own name, so it never overwrites the real one', () => {
    expect(mcpServerName('https://x-dev.nexow.ai')).toBe('nexow-x-dev')
    expect(mcpServerName('https://x-stg.nexow.ai')).toBe('nexow-x-stg')
    expect(mcpServerName('http://localhost:3000')).toBe('nexow-localhost')
  })

  it('only ever uses the characters clients accept (letters, digits, - and _)', () => {
    for (const origin of [PROD, 'https://x-dev.nexow.ai', 'http://127.0.0.1:3000', 'not a url']) {
      expect(mcpServerName(origin)).toMatch(/^[a-z0-9_-]+$/)
    }
  })
})

describe('Cursor deep link', () => {
  it('opens the MCP installer with base64 of the bare server object', () => {
    const link = new URL(cursorInstallLink(URL_PROD, 'nexow'))
    expect(link.protocol).toBe('cursor:')
    expect(link.href.startsWith('cursor://anysphere.cursor-deeplink/mcp/install?')).toBe(true)
    expect(link.searchParams.get('name')).toBe('nexow')
    const config = JSON.parse(Buffer.from(link.searchParams.get('config')!, 'base64').toString('utf8'))
    // No mcpServers wrapper and no name inside: Cursor takes the name from its own param.
    expect(config).toEqual({ url: URL_PROD })
  })
})

describe('VS Code deep link', () => {
  it('carries the named server with the type VS Code requires', () => {
    const link = vscodeInstallLink(URL_PROD, 'nexow')
    expect(link.startsWith('vscode:mcp/install?')).toBe(true)
    const payload = JSON.parse(decodeURIComponent(link.slice('vscode:mcp/install?'.length)))
    expect(payload).toEqual({ name: 'nexow', type: 'http', url: URL_PROD })
  })
})

describe('terminal commands', () => {
  it('Claude Code adds the server for every project, then signs in', () => {
    expect(claudeCodeCommand(URL_PROD, 'nexow'))
      .toBe('claude mcp add --transport http --scope user nexow https://x.nexow.ai/mcp && claude mcp login nexow')
  })

  it('Codex adds the streamable HTTP server, then signs in', () => {
    expect(codexCommand(URL_PROD, 'nexow')).toBe('codex mcp add nexow --url https://x.nexow.ai/mcp && codex mcp login nexow')
  })

  it('Gemini CLI adds it at user scope over HTTP', () => {
    expect(geminiCommand(URL_PROD, 'nexow')).toBe('gemini mcp add --transport http -s user nexow https://x.nexow.ai/mcp')
  })
})

describe('mcpClients', () => {
  it('offers each agent once, every one pointed at this deployment', () => {
    const clients = mcpClients('https://x-dev.nexow.ai')
    const ids = clients.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toEqual(['claude-code', 'codex', 'cursor', 'vscode', 'claude', 'chatgpt', 'gemini'])
    for (const c of clients) {
      const target = c.action.kind === 'command'
        ? c.action.command
        : c.action.kind === 'open' ? decodeURIComponent(c.action.href) : null
      // Commands and deep links name the dev server and its URL; connectors copy the URL.
      if (target && c.id !== 'cursor') {
        expect(target).toContain('https://x-dev.nexow.ai/mcp')
        expect(target).toContain('nexow-x-dev')
      }
    }
    const cursor = clients.find((c) => c.id === 'cursor')!
    expect(cursor.action.kind).toBe('open')
  })

  it('uses literal icon names, so the icon bundle picks them up', () => {
    for (const c of mcpClients(PROD)) expect(c.icon).toMatch(/^i-(simple-icons|lucide)-[a-z0-9-]+$/)
  })
})
