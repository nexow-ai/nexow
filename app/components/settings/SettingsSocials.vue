<script setup lang="ts">
// Official profiles in Settings → General. Skool is not in simple-icons, so
// that tile uses the same two-letter mark as nexow-web.
import { NEXOW_SOCIALS } from '~/utils/socials'
</script>

<template>
  <section class="flex flex-col gap-2">
    <h3 class="settings-heading">
      <UIcon name="i-lucide-at-sign" class="size-4 text-muted" />
      {{ $t('settings.general.socials.title') }}
    </h3>
    <div class="settings-card flex flex-wrap items-center justify-between gap-3 px-4 py-3">
    <p class="min-w-0 flex-1 basis-56 text-sm text-muted">{{ $t('settings.general.socials.hint') }}</p>
    <nav class="flex flex-wrap items-center gap-1" :aria-label="$t('settings.general.socials.title')">
      <a
        v-for="social in NEXOW_SOCIALS"
        :key="social.id"
        :href="social.href"
        target="_blank"
        rel="noopener noreferrer"
        class="inline-flex size-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-elevated hover:text-highlighted"
        :aria-label="social.label"
      >
        <UIcon v-if="social.icon" :name="social.icon" class="size-4" />
        <svg
          v-else
          viewBox="0 0 24 24"
          class="size-4"
          aria-hidden="true"
        >
          <text
            x="12"
            y="16.4"
            text-anchor="middle"
            font-size="11.5"
            font-weight="800"
            font-family="ui-sans-serif, system-ui, sans-serif"
            letter-spacing="-0.06em"
          >
            <tspan fill="#6C47FF">s</tspan><tspan fill="#FF3B5C">k</tspan>
          </text>
        </svg>
      </a>
    </nav>
    </div>
  </section>
</template>
