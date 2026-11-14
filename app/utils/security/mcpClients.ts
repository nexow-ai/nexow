// "Connect an AI agent": how each popular agent adds the Nexow MCP server (server/routes/mcp.ts).
//
// The server is remote Streamable HTTP behind Supabase Auth's OAuth 2.1 (dynamic client
// registration), so every client needs only the URL: it finds the authorization server from
// /.well-known/oauth-protected-resource, registers itself and sends the person through
// /docs/oauth/consent. No key or header is ever handed out here.
//
// Three ways in, depending on what the client supports (checked against each one's docs and
// CLI on 2026-11-13):
//   - 'open'      a deep link that opens the app on an install prompt (Cursor, VS Code);
//   - 'command'   one terminal command (Claude Code, Codex, Gemini CLI) — a web page cannot
//                 start a terminal, so the honest one-click is copying it;
//   - 'connector' copy the URL and open the app's connector settings (claude.ai, ChatGPT),
//                 which have no link that pre-fills the form.
// Pure: the component (~/components/mcp/McpConnectList.vue) does the clipboard and opening.

export type McpClientId = 'claude-code' | 'codex' | 'cursor' | 'vscode' | 'claude' | 'chatgpt' | 'gemini'

export type McpClientAction =
  | { kind: 'open', href: string }
  | { kind: 'command', command: string }
  | { kind: 'connector', href: string }

export interface McpClient {
  id: McpClientId
  /** Brand name — not translated. */
  name: string
  /** Literal icon names, so @nuxt/icon's client scan bundles them. */
  icon: string
  action: McpClientAction
}

/** The MCP endpoint of the deployment this page runs on (prod, stg, dev or localhost). */
export function mcpServerUrl(origin: string): string {
  return `${String(origin ?? '').replace(/\/+$/, '')}/mcp`
}

const PRODUCTION_HOSTS = new Set(['nexow.ai', 'www.nexow.ai', 'x.nexow.ai'])

/**
 * The name the server is saved under in the client. `nexow` for production; other deployments
 * get their own (`nexow-x-dev`, `nexow-localhost`), so connecting a dev build never overwrites
 * the real one. Clients accept letters, digits, `-` and `_` only.
 */
export function mcpServerName(origin: string): string {
  let host = ''
  try {
    host = new URL(origin).hostname.toLowerCase()
  } catch {
    return 'nexow'
  }
  if (!host || PRODUCTION_HOSTS.has(host)) return 'nexow'
  const label = host.split('.')[0]!.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  return label ? `nexow-${label}` : 'nexow'
}

/** UTF-8 safe base64 (Cursor's `config` param). */
function base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}

/** Cursor: `config` is base64 of the server object alone — no `mcpServers` wrapper, no name. */
export function cursorInstallLink(url: string, name: string): string {
  const config = base64(JSON.stringify({ url }))
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(name)}&config=${encodeURIComponent(config)}`
}

/** VS Code (Copilot agent mode): URL-encoded JSON of the named server; `type` is required. */
export function vscodeInstallLink(url: string, name: string): string {
  return `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name, type: 'http', url }))}`
}

/** Claude Code: user scope (every project), then the OAuth sign-in in the same paste. */
export function claudeCodeCommand(url: string, name: string): string {
  return `claude mcp add --transport http --scope user ${name} ${url} && claude mcp login ${name}`
}

/** Codex (CLI, IDE extension and app share ~/.codex/config.toml). */
export function codexCommand(url: string, name: string): string {
  return `codex mcp add ${name} --url ${url} && codex mcp login ${name}`
}

/** Gemini CLI: user scope; it signs in from inside a session (`/mcp auth <name>`). */
export function geminiCommand(url: string, name: string): string {
  return `gemini mcp add --transport http -s user ${name} ${url}`
}

export const CLAUDE_CONNECTORS_URL = 'https://claude.ai/customize/connectors'
export const CHATGPT_URL = 'https://chatgpt.com/'

/** The agents offered, most asked-for first. */
export function mcpClients(origin: string): McpClient[] {
  const url = mcpServerUrl(origin)
  const name = mcpServerName(origin)
  return [
    { id: 'claude-code', name: 'Claude Code', icon: 'i-simple-icons-claude', action: { kind: 'command', command: claudeCodeCommand(url, name) } },
    { id: 'codex', name: 'Codex', icon: 'i-simple-icons-openai', action: { kind: 'command', command: codexCommand(url, name) } },
    { id: 'cursor', name: 'Cursor', icon: 'i-simple-icons-cursor', action: { kind: 'open', href: cursorInstallLink(url, name) } },
    { id: 'vscode', name: 'VS Code', icon: 'i-simple-icons-visualstudiocode', action: { kind: 'open', href: vscodeInstallLink(url, name) } },
    { id: 'claude', name: 'Claude', icon: 'i-simple-icons-claude', action: { kind: 'connector', href: CLAUDE_CONNECTORS_URL } },
    { id: 'chatgpt', name: 'ChatGPT', icon: 'i-simple-icons-openai', action: { kind: 'connector', href: CHATGPT_URL } },
    { id: 'gemini', name: 'Gemini CLI', icon: 'i-simple-icons-googlegemini', action: { kind: 'command', command: geminiCommand(url, name) } }
  ]
}
