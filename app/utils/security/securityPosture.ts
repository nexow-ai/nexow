// The Security tab's summary: what is protecting this account right now.
//
// Pure and DOM-free so the scoring can be unit-tested and can't drift from the
// controls it describes.
//
// One rule shapes the whole thing: PAID CONTROLS DO NOT COUNT AGAINST YOU. A meter
// that reads 55% because you don't subscribe is a sales pitch wearing a security
// badge, and it teaches people to ignore the number. So the score is computed
// entirely from controls every account has — two-factor, recovery codes, App Lock,
// where your data lives — and the paid guards appear as separate "extra hardening"
// marks that can only ever add.
//
// The second rule: a check that cannot apply is not a failure. Recovery codes are
// meaningless without a factor to recover, so they only enter the score once 2FA is
// on. `applicable: false` keeps them visible (people should know they exist) while
// leaving them out of the maths.

export type PostureLevel = 'exposed' | 'basic' | 'solid' | 'hardened'

export interface PostureCheck {
  id: 'mfa' | 'recovery' | 'appLock' | 'storage' | 'alerts' | 'locationGuard' | 'vaultStepUp'
  /** Whether the control is on. */
  passed: boolean
  /** False when the control can't apply yet (so it isn't scored). */
  applicable: boolean
  /** True for the paid controls — rendered apart, and never scored. */
  premium: boolean
  /** Relative importance among the scored checks. */
  weight: number
  icon: string
}

export interface PostureInput {
  /** A verified TOTP factor exists. */
  mfaEnrolled: boolean
  /** Unused recovery codes remain. */
  recoveryCodes: number
  /** The device PIN is on. */
  appLockEnabled: boolean
  /** Privacy mode: this account's data lives on this device only. */
  privateStorage: boolean
  /** Paid: the security activity log is recording. */
  alertsEnabled: boolean
  /** Paid: the trusted-country guard is armed. */
  locationGuardArmed: boolean
  /** Paid: the vault demands a second factor. */
  vaultStepUp: boolean
}

export interface Posture {
  checks: PostureCheck[]
  /** 0–100 across the applicable, non-premium checks. */
  score: number
  level: PostureLevel
  /** How many paid guards are switched on — the "extra hardening" count. */
  extras: number
}

/**
 * Weights, and why:
 *
 *   mfa      4  the only control here that stops a stolen password on its own.
 *   recovery 2  not protection, but the difference between "2FA" and "2FA until I
 *               drop my phone" — and the reason people leave 2FA off.
 *   appLock  2  covers the local threat the cloud password cannot: someone at your
 *               desk, with your unlocked browser.
 *   storage  1  a genuine reduction in what can be reached remotely, but a trade
 *               (no sync, no bots) rather than a straight win — so it is a nudge,
 *               and its absence is not scored as a failure.
 */
const WEIGHTS = { mfa: 4, recovery: 2, appLock: 2, storage: 1 } as const

export function assessPosture(input: PostureInput): Posture {
  const checks: PostureCheck[] = [
    {
      id: 'mfa',
      passed: input.mfaEnrolled,
      applicable: true,
      premium: false,
      weight: WEIGHTS.mfa,
      icon: 'i-lucide-smartphone'
    },
    {
      id: 'recovery',
      passed: input.recoveryCodes > 0,
      // Only meaningful once there is a factor to recover from.
      applicable: input.mfaEnrolled,
      premium: false,
      weight: WEIGHTS.recovery,
      icon: 'i-lucide-life-buoy'
    },
    {
      id: 'appLock',
      passed: input.appLockEnabled,
      applicable: true,
      premium: false,
      weight: WEIGHTS.appLock,
      icon: 'i-lucide-lock-keyhole'
    },
    {
      id: 'storage',
      passed: input.privateStorage,
      applicable: true,
      premium: false,
      weight: WEIGHTS.storage,
      icon: 'i-lucide-hard-drive'
    },
    {
      id: 'alerts',
      passed: input.alertsEnabled,
      applicable: true,
      premium: true,
      weight: 0,
      icon: 'i-lucide-bell-ring'
    },
    {
      id: 'locationGuard',
      passed: input.locationGuardArmed,
      applicable: true,
      premium: true,
      weight: 0,
      icon: 'i-lucide-globe-lock'
    },
    {
      id: 'vaultStepUp',
      passed: input.vaultStepUp,
      applicable: true,
      premium: true,
      weight: 0,
      icon: 'i-lucide-key-square'
    }
  ]

  const scored = checks.filter((c) => c.applicable && !c.premium)
  const max = scored.reduce((sum, c) => sum + c.weight, 0)
  const got = scored.reduce((sum, c) => sum + (c.passed ? c.weight : 0), 0)
  const score = max ? Math.round((got / max) * 100) : 0
  const extras = checks.filter((c) => c.premium && c.passed).length

  return { checks, score, level: levelFor(score, extras), extras }
}

/**
 * Bands. 'hardened' deliberately needs a near-perfect base score AND at least one
 * paid guard, so the top word is never awarded for buying something alone — and
 * never withheld from an account that has done everything it can for free (that
 * lands on 'solid', which is an honest description of exactly that).
 */
export function levelFor(score: number, extras: number): PostureLevel {
  if (score >= 90 && extras > 0) return 'hardened'
  if (score >= 70) return 'solid'
  if (score >= 35) return 'basic'
  return 'exposed'
}

/** The band's hue, shared by the ring, the label and the summary line. */
export const POSTURE_COLORS: Record<PostureLevel, string> = {
  exposed: '#f87171',
  basic: '#f6c25a',
  solid: '#35e6b0',
  hardened: '#22d3ee'
}
