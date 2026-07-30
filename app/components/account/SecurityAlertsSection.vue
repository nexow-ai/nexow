<script setup lang="ts">
// Security alerts + activity log — the SUPPORTER control.
//
// What you get: the server starts recording the things that matter (a browser this
// account has never seen, a familiar browser suddenly in another country, a refused
// connection, two-factor turned on or off, a recovery code spent) and pushes each
// one live to every screen you have open. The timeline below is the same data,
// kept for the last 100 events.
//
// The gate is real, not decorative: server/utils/securityRows.ts refuses to WRITE a
// row for an account that isn't entitled, so a free account stores nothing rather
// than accruing a log it can't read. That also means turning this on is where the
// log begins — which the empty state says out loud, because "no events" would
// otherwise read as "nothing has ever happened".
import { computed, ref } from 'vue'
import { EVENT_ICONS, type SecurityEventRecord } from '~/utils/security/securityContract'
import { countryFlagEmoji, countryName } from '~/utils/profile/country'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const security = useSecurityCenter()
const { has, promptUpgrade } = usePremiumUi()

const saving = ref(false)
const expanded = ref(false)

const entitled = computed(() => has('supporter'))
const enabled = computed(() => security.policy.value.alertsEnabled)
/** The client thinks it's entitled but the server disagrees (a lapse that hasn't
 *  reached the balance endpoint yet). Say so rather than showing a live toggle for
 *  a guard that isn't running. */
const dormant = computed(() => enabled.value && security.serverTier.value === 'free')

const VISIBLE = 6
const events = computed(() => security.events.value)
const shown = computed<SecurityEventRecord[]>(() =>
  expanded.value ? events.value : events.value.slice(0, VISIBLE)
)

const SEVERITY_CLASS = {
  info: 'text-muted',
  warning: 'text-warning',
  critical: 'text-error'
} as const

/** The browser's own locale formatting — the app declares no i18n datetime
 *  formats, and the recovery history next door already reads this way. */
function when(iso: string): string {
  const at = new Date(iso)
  return Number.isNaN(at.getTime()) ? '' : at.toLocaleString()
}

/** "Chrome · macOS — 🇪🇸 Spain · 203.0.113.9", minus whatever we don't know. */
function where(event: SecurityEventRecord): string {
  const place = event.city
    ?? event.country
    ?? countryName(event.countryCode)
    ?? event.countryCode
  const flag = event.countryCode ? `${countryFlagEmoji(event.countryCode)} ` : ''
  return [event.subject, place ? `${flag}${place}` : null, event.ip].filter(Boolean).join(' · ')
}

async function toggle(next: boolean): Promise<void> {
  if (saving.value) return
  if (!entitled.value) {
    promptUpgrade()
    return
  }
  saving.value = true
  const { error } = await security.savePolicy({ alertsEnabled: next })
  saving.value = false
  if (error) notify({ level: 'error', title: t('account.security.alerts.saveFailed'), description: error })
  else if (next) void security.load()
}
</script>

<template>
  <ThemesTierGate tier="supporter" :title="t('account.security.alerts.title')">
    <div class="flex flex-col gap-2.5">
      <p class="text-[11px] leading-relaxed text-dimmed">{{ t('account.security.alerts.description') }}</p>

      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <span class="text-xs text-highlighted">{{ t('account.security.alerts.switchLabel') }}</span>
          <p class="text-[11px] text-dimmed">{{ t('account.security.alerts.switchHint') }}</p>
        </div>
        <USwitch
          :model-value="enabled"
          :disabled="saving || !entitled"
          size="sm"
          class="mt-0.5 shrink-0"
          @update:model-value="toggle"
        />
      </div>

      <p
        v-if="dormant"
        class="flex items-start gap-1.5 rounded-md border border-warning/40 bg-warning/5 p-2 text-[11px] text-dimmed"
      >
        <UIcon name="i-lucide-pause" class="mt-0.5 size-3 shrink-0 text-warning" />
        <span>{{ t('account.security.alerts.dormant') }}</span>
      </p>

      <!-- The log -->
      <template v-if="enabled">
        <ul v-if="shown.length" class="flex flex-col gap-1">
          <li
            v-for="event in shown"
            :key="event.id"
            class="flex items-start gap-2 rounded-md border border-default bg-default/40 p-2"
          >
            <UIcon
              :name="EVENT_ICONS[event.kind]"
              class="mt-0.5 size-3.5 shrink-0"
              :class="SEVERITY_CLASS[event.severity]"
            />
            <div class="min-w-0 flex-1">
              <p class="truncate text-[11px] font-medium text-highlighted">
                {{ t(`account.security.events.${event.kind}`) }}
              </p>
              <p class="truncate text-[11px] text-dimmed">
                {{ when(event.occurredAt) }}<template v-if="where(event)"> · {{ where(event) }}</template>
              </p>
            </div>
          </li>
        </ul>

        <p v-else class="rounded-md border border-dashed border-default p-3 text-center text-[11px] text-dimmed">
          {{ t('account.security.alerts.empty') }}
        </p>

        <UButton
          v-if="events.length > VISIBLE"
          :label="expanded
            ? t('account.security.alerts.showLess')
            : t('account.security.alerts.showAll', { n: events.length })"
          :icon="expanded ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
          color="neutral"
          variant="ghost"
          size="3xs"
          class="self-start"
          @click="expanded = !expanded"
        />
      </template>
    </div>
  </ThemesTierGate>
</template>
