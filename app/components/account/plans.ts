// Visual metadata for the Account → Plans cards. Copy (names, taglines, feature
// bullets, stat labels) lives in i18n under `account.plans.*`; this file holds only
// the non-localised bits: quotas and which plan each builds on.
// Dollar amounts come from ~/billing/plans (Stripe sync source of truth); each
// tier's ICON and ACCENT HUE come from ~/themes/tiers, the same table the theme
// editor's gates and badges read — so a Supporter control in Settings → Themes and
// the Supporter card here are the same violet, always.
import { AI_BACKEND_ICON, BACKEND_ICON } from '~/widgets/apps/icons'
import { AI_DEPLOYMENT_QUOTAS, DEPLOYMENT_QUOTAS } from '~/widgets/apps/plans'
import { TIER_LOOKS } from '~/themes/tiers'
import {
  planCredits,
  SIGNUP_BONUS_CREDITS,
  creditsLabel,
  subscriptionMonthlyUsd,
  type PlanKey
} from '~/billing/plans'

export type { PlanKey }
export type PlanCta = 'signup' | 'upgrade' | 'contact'

export interface PlanStat {
  icon: string
  /** i18n leaf under `account.plans.stats` */
  labelKey: string
  /** Display value — locale-neutral on purpose (e.g. "10K", "300", "∞"). */
  value: string
}

export interface PlanMeta {
  key: PlanKey
  icon: string
  accent: string
  /** Monthly USD price; null = free or custom (Partner). Yearly = 2 months free. */
  monthly: number | null
  cta: PlanCta
  featured?: boolean
  /** Plan this one builds on — powers the "Everything in X, plus:" line. */
  inherits?: PlanKey
  stats: PlanStat[]
  /** i18n leaf keys under `account.plans.items.<key>.features`, in display order. */
  features: string[]
}

// Where the Partner "Contact us" button points. Placeholder — swap for the real inbox.
export const PARTNER_CONTACT = 'mailto:admin@nexow.ai'

/** Build the plan cards at a given credit margin (the coins stat shows the DERIVED monthly
 *  grant, so it always matches what the invoice will grant). Callers pass useCreditMargin();
 *  the non-credit stats (backend quotas, from ~/widgets/apps/plans) are static. */
export function buildPlans(marginPct: number): PlanMeta[] {
  return [
    {
      key: 'free',
      icon: TIER_LOOKS.free.icon,
      accent: TIER_LOOKS.free.accent,
      monthly: null,
      cta: 'signup',
      stats: [
        { icon: 'i-lucide-coins', labelKey: 'creditsSignup', value: creditsLabel(SIGNUP_BONUS_CREDITS) },
        { icon: BACKEND_ICON, labelKey: 'backends', value: String(DEPLOYMENT_QUOTAS.free) },
        { icon: AI_BACKEND_ICON, labelKey: 'aiBackends', value: String(AI_DEPLOYMENT_QUOTAS.free) }
      ],
      features: ['unlimited', 'panels', 'connections', 'sync', 'credits', 'copilot', 'security', 'community']
    },
    {
      key: 'supporter',
      icon: TIER_LOOKS.supporter.icon,
      accent: TIER_LOOKS.supporter.accent,
      monthly: subscriptionMonthlyUsd('supporter'),
      cta: 'upgrade',
      inherits: 'free',
      stats: [
        { icon: 'i-lucide-coins', labelKey: 'creditsMonthly', value: creditsLabel(planCredits('supporter', marginPct)) },
        { icon: BACKEND_ICON, labelKey: 'backends', value: String(DEPLOYMENT_QUOTAS.supporter) },
        { icon: AI_BACKEND_ICON, labelKey: 'aiBackends', value: String(AI_DEPLOYMENT_QUOTAS.supporter) }
      ],
      features: ['credits', 'limits', 'panels', 'copilot', 'gradient', 'ui']
    },
    {
      key: 'sponsor',
      icon: TIER_LOOKS.sponsor.icon,
      accent: TIER_LOOKS.sponsor.accent,
      monthly: subscriptionMonthlyUsd('sponsor'),
      cta: 'upgrade',
      featured: true,
      inherits: 'supporter',
      stats: [
        { icon: 'i-lucide-coins', labelKey: 'creditsMonthly', value: creditsLabel(planCredits('sponsor', marginPct)) },
        { icon: BACKEND_ICON, labelKey: 'backends', value: String(DEPLOYMENT_QUOTAS.sponsor) },
        { icon: AI_BACKEND_ICON, labelKey: 'aiBackends', value: String(AI_DEPLOYMENT_QUOTAS.sponsor) }
      ],
      features: ['credits', 'limits', 'panels', 'builder', 'copilot', 'logo', 'ui']
    },
    {
      key: 'partner',
      icon: TIER_LOOKS.partner.icon,
      accent: TIER_LOOKS.partner.accent,
      monthly: null,
      cta: 'contact',
      stats: [],
      features: ['infra', 'setup', 'dev', 'personalization', 'support']
    }
  ]
}
