// Resolve VM feature config across the runtimes this app runs in. Like readWfpConfig
// (server/utils/widgetApps/engine.ts): read the Cloudflare env bag first (request:
// event.context.cloudflare.env, task: globalThis.__env__), then runtimeConfig (Nitro
// only), then process.env. Tokens are secrets read by raw name; the markup and engine
// flag also have runtimeConfig fallbacks.

import type { VmSize } from '~/widgets/vm/types'

export interface HetznerConfig {
  token: string
  location: string
  types: Record<VmSize, string>
  ubuntuImage: string
  /** Snapshot/image id for Kali; empty → fall back to Debian base + cloud-init install. */
  kaliImage: string
}

export interface VultrConfig {
  token: string
  region: string
  plans: Record<VmSize, string>
  windowsOsId: string
  ubuntuOsId: string
  /** Operator-uploaded Kali ISO id (Vultr has no stock Kali os_id). */
  kaliIsoId: string
}

export interface VmRuntimeConfig {
  engineOn: boolean
  markupPct: number
  hetzner: HetznerConfig
  vultr: VultrConfig
}

type Bag = Record<string, unknown> | null | undefined

function runtimeConfigSafe(): Record<string, unknown> {
  try {
    return useRuntimeConfig() as unknown as Record<string, unknown>
  } catch {
    return {}
  }
}

/** Read a raw env var: Cloudflare bag → process.env. (Secrets are not on runtimeConfig
 *  by their raw name unless mapped; tokens use this.) */
function readRaw(env: Bag, name: string): string {
  const fromBag = env?.[name]
  if (typeof fromBag === 'string' && fromBag) return fromBag
  const fromProc = process.env[name]
  return fromProc && fromProc.length > 0 ? fromProc : ''
}

export function readVmConfig(env?: Bag): VmRuntimeConfig {
  const rc = runtimeConfigSafe()
  const pub = (rc.public as Record<string, unknown> | undefined) ?? {}

  const engineRaw = (readRaw(env, 'NEXOW_VM_ENGINE') || String(rc.vmEngine ?? '')).trim().toLowerCase()
  const engineOn = ['0', 'false', 'no', 'off'].includes(engineRaw) ? false : true // default ON

  const markupRaw = readRaw(env, 'NUXT_PUBLIC_VM_MARKUP_PCT') || String(pub.vmMarkupPct ?? '')
  const markupNum = Number(markupRaw)
  const markupPct = Number.isFinite(markupNum) && markupNum >= 0 && markupNum <= 100_000 ? markupNum : 0

  const hetzner: HetznerConfig = {
    token: readRaw(env, 'NEXOW_HETZNER_TOKEN'),
    location: readRaw(env, 'NEXOW_HETZNER_LOCATION') || 'nbg1',
    types: {
      small: readRaw(env, 'NEXOW_HETZNER_TYPE_SMALL') || 'cpx11',
      medium: readRaw(env, 'NEXOW_HETZNER_TYPE_MEDIUM') || 'cpx21',
      large: readRaw(env, 'NEXOW_HETZNER_TYPE_LARGE') || 'cpx31'
    },
    ubuntuImage: readRaw(env, 'NEXOW_HETZNER_UBUNTU_IMAGE') || 'ubuntu-24.04',
    kaliImage: readRaw(env, 'NEXOW_HETZNER_KALI_IMAGE') || ''
  }

  const vultr: VultrConfig = {
    token: readRaw(env, 'NEXOW_VULTR_TOKEN'),
    region: readRaw(env, 'NEXOW_VULTR_REGION') || 'ewr',
    plans: {
      small: readRaw(env, 'NEXOW_VULTR_PLAN_SMALL') || 'vc2-1c-2gb',
      medium: readRaw(env, 'NEXOW_VULTR_PLAN_MEDIUM') || 'vc2-2c-4gb',
      large: readRaw(env, 'NEXOW_VULTR_PLAN_LARGE') || 'vc2-4c-8gb'
    },
    windowsOsId: readRaw(env, 'NEXOW_VULTR_WINDOWS_OS_ID') || '501',
    ubuntuOsId: readRaw(env, 'NEXOW_VULTR_UBUNTU_OS_ID') || '1743',
    kaliIsoId: readRaw(env, 'NEXOW_VULTR_KALI_ISO_ID') || ''
  }

  return { engineOn, markupPct, hetzner, vultr }
}
