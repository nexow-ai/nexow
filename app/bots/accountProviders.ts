// Venues whose PRIVATE account a bot may watch in the cloud (Tier 2).
// Watching a real account tab-less means the user's broker credentials are stored
// server-side (encrypted) — the deliberate, opt-in break of the local-first
// invariant — so the set is intentionally small and read-only (watch, never trade).
// v1: OANDA. Shared by the store route, the executor's account fetch, the codegen
// prompt, and the UI (which local connections can be enabled for cloud).

export const CLOUD_ACCOUNT_PROVIDER_IDS = ['oanda'] as const
export type CloudAccountProvider = (typeof CLOUD_ACCOUNT_PROVIDER_IDS)[number]

export function isCloudAccountProvider(id: string): boolean {
  return (CLOUD_ACCOUNT_PROVIDER_IDS as readonly string[]).includes(id)
}
