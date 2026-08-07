// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { WIDGET_CONTRACT_PROMPT } from '~/codegen/widgetPrompt'
import { PROBE_URL_TOOL, WIDGET_CHAT_TOOLS } from '~/codegen/widgetToolLoop'
import { SANDBOX_SRCDOC } from '~/widgets/sandbox'

// Drift guard (#44): the contract prompt describes the ctx surface as prose, while
// the runtime ctx is built inside the sandbox srcdoc. Nothing ties them, so a
// rename/removal in the runtime would leave the prompt telling the model to call a
// method that no longer exists. These checks fail CI on that divergence.

// The distinctive data + lifecycle methods the prompt documents. Short/common
// names (on/emit/state) are skipped — substring matching can't assert them
// reliably — but the load-bearing data/trading/persistence calls are covered.
const REQUIRED_CTX_METHODS = [
  'history',
  'account',
  'positions',
  'order',
  'closePosition',
  'query',
  'collections',
  'search',
  'retrieve',
  'scroll',
  'upsert',
  'delete',
  'subscribe',
  'setState',
  'onThemeChange',
  'onResume',
  'onCleanup',
  'image',
  'usage'
]

describe('widget contract ↔ runtime drift (#44)', () => {
  it('every documented ctx method is present in both the prompt and the runtime', () => {
    for (const name of REQUIRED_CTX_METHODS) {
      expect(WIDGET_CONTRACT_PROMPT, `prompt no longer documents ctx method "${name}"`).toContain(name)
      expect(SANDBOX_SRCDOC, `runtime sandbox no longer exposes ctx method "${name}"`).toContain(name)
    }
  })

  it('documents every OrderResult status the providers can return', () => {
    const prompt = WIDGET_CONTRACT_PROMPT.toLowerCase()
    for (const status of ['filled', 'pending', 'cancelled', 'rejected']) {
      expect(prompt, `prompt no longer documents the "${status}" order status`).toContain(status)
    }
  })

  // The data-source reliability contract: the prompt must keep teaching the source
  // ladder and the verify-before-ship rule, and the tool it names must be the tool
  // the loop actually exposes — a rename on either side silently unteaches probing.
  it('keeps the data-source ladder and the probe tool in sync with the toolset', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('CHOOSING THE DATA SOURCE')
    expect(WIDGET_CONTRACT_PROMPT).toContain('VERIFY BEFORE YOU SHIP')
    expect(WIDGET_CONTRACT_PROMPT).toContain(PROBE_URL_TOOL.name)
    expect(WIDGET_CHAT_TOOLS.some((t) => t.name === PROBE_URL_TOOL.name)).toBe(true)
    // The ladder's universal fallback must keep naming the directory venue.
    expect(WIDGET_CONTRACT_PROMPT).toContain('public_apis')
  })
})
