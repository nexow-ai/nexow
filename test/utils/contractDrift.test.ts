// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { WIDGET_CONTRACT_PROMPT } from '~/codegen/widgetPrompt'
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
})
