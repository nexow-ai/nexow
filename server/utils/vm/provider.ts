// Pick the VmProvider that serves a given OS. The catalog assigns a default provider per
// OS (Ubuntu/Kali → Hetzner, Windows → Vultr); an env override (NEXOW_VM_PROVIDER_UBUNTU
// etc.) can reroute any OS to the other provider. The service layer calls pickProvider;
// tests inject a stub instead.

import type { VmOs, VmProvider, VmProviderId } from '~/widgets/vm/types'
import { VmProviderError } from '~/widgets/vm/types'
import { osInfo } from '~/widgets/vm/catalog'
import { readVmConfig, type VmRuntimeConfig } from './config'
import { hetznerProvider } from './providers/hetzner'
import { vultrProvider } from './providers/vultr'
import type { VmFetchLike } from './http'

type Bag = Record<string, unknown> | null | undefined

export function makeProvider(id: VmProviderId, cfg: VmRuntimeConfig, fetchImpl?: VmFetchLike): VmProvider {
  return id === 'vultr' ? vultrProvider(cfg.vultr, fetchImpl) : hetznerProvider(cfg.hetzner, fetchImpl)
}

/** Resolve which provider id serves this OS: the catalog default, unless an env override
 *  reroutes it. Validates the chosen provider actually supports the OS. */
export function providerIdForOs(os: VmOs, env?: Bag): VmProviderId {
  const override = (env?.[`NEXOW_VM_PROVIDER_${os.toUpperCase()}`] ?? process.env[`NEXOW_VM_PROVIDER_${os.toUpperCase()}`]) as
    | string
    | undefined
  const id: VmProviderId = override === 'vultr' || override === 'hetzner' ? override : osInfo(os).provider
  if (id === 'hetzner' && os === 'windows') {
    throw new VmProviderError('Windows is served by Vultr, not Hetzner')
  }
  return id
}

export function pickProvider(os: VmOs, env?: Bag, fetchImpl?: VmFetchLike): VmProvider {
  const cfg = readVmConfig(env)
  const id = providerIdForOs(os, env)
  const provider = makeProvider(id, cfg, fetchImpl)
  if (!provider.supports(os)) throw new VmProviderError(`${id} cannot launch ${os}`)
  return provider
}
