import { beforeEach, describe, expect, it } from 'vitest'
import { remoteFrame, sandboxHostUp } from '~/widgets/sandbox/origin'

// The real (mutable) runtime config, so the Nuxt test app still boots.
let cfg: { public: Record<string, unknown> }

beforeEach(() => {
  cfg = useRuntimeConfig() as typeof cfg
  cfg.public.sandboxSuffix = '-dev'
  localStorage.clear()
  cfg.public.sandboxHost = 'nexowsandbox.com'
  cfg.public.sandboxRollout = 100
  sandboxHostUp.value = true
})

describe('remoteFrame falls back to srcdoc (null) unless the host is usable', () => {
  it('uses the sandbox host when on, reachable and in rollout', () => {
    const f = remoteFrame('w1')!
    expect(f.src).toMatch(/^https:\/\/[a-z2-7]+-dev\.nexowsandbox\.com\/f\.html\?app=/)
    expect(f.sandbox).toBe('allow-scripts allow-same-origin')
  })
  it('null when the host is unreachable', () => { sandboxHostUp.value = false; expect(remoteFrame('w1')).toBeNull() })
  it('null when the host is unset', () => { cfg.public.sandboxHost = ''; expect(remoteFrame('w1')).toBeNull() })
  it('null at 0% rollout, unless forced on', () => {
    cfg.public.sandboxRollout = 0
    expect(remoteFrame('w1')).toBeNull()
    localStorage.setItem('nexow-sandbox-origin', '1')
    expect(remoteFrame('w1')).not.toBeNull()
  })
  it('null when forced off or when the caller opts out (mobile embed)', () => {
    localStorage.setItem('nexow-sandbox-origin', '0')
    expect(remoteFrame('w1')).toBeNull()
    localStorage.clear()
    expect(remoteFrame('w1', { allow: false })).toBeNull()
  })
})
