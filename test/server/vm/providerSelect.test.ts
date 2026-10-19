// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import { providerIdForOs } from '../../../server/utils/vm/provider'
import { vmComputeCentsPerHour, osInfo } from '~/widgets/vm/catalog'

afterEach(() => {
  delete process.env.NEXOW_VM_PROVIDER_UBUNTU
  delete process.env.NEXOW_VM_PROVIDER_WINDOWS
})

describe('providerIdForOs', () => {
  it('routes each OS to its catalog default', () => {
    expect(providerIdForOs('ubuntu')).toBe('hetzner')
    expect(providerIdForOs('kali')).toBe('hetzner')
    expect(providerIdForOs('windows')).toBe('vultr')
  })

  it('honors an env override from the bag', () => {
    expect(providerIdForOs('ubuntu', { NEXOW_VM_PROVIDER_UBUNTU: 'vultr' })).toBe('vultr')
  })

  it('refuses Windows on Hetzner even if overridden', () => {
    expect(() => providerIdForOs('windows', { NEXOW_VM_PROVIDER_WINDOWS: 'hetzner' })).toThrow()
  })
})

describe('vmComputeCentsPerHour', () => {
  it('adds the Windows license on top of compute', () => {
    const linux = vmComputeCentsPerHour('vultr', 'small', 'ubuntu')
    const windows = vmComputeCentsPerHour('vultr', 'small', 'windows')
    expect(windows).toBeGreaterThan(linux)
  })

  it('scales with size', () => {
    expect(vmComputeCentsPerHour('hetzner', 'large', 'ubuntu')).toBeGreaterThan(
      vmComputeCentsPerHour('hetzner', 'small', 'ubuntu')
    )
  })

  it('catalog assigns Windows to Vultr', () => {
    expect(osInfo('windows').provider).toBe('vultr')
  })
})
