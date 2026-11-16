<script setup lang="ts">
// Preview the widget's validated native summary and explain preparation in
// Nexow mobile before the owner adds it through the phone's system picker.
//
// It is shown where it will live: on a phone's home screen, the 9:16 phone every
// widget card in the app wears. The home screen widget keeps its real shape and
// size (small, medium, large) and snaps into the icon grid the way the phone
// places it; the wallpaper is the widget's own picture blurred (its generated
// art, tinted by the glance's accent, when it has none), and the app icons and
// dock around it are placeholders. The whole phone is drawn in points and
// scaled down to fit, so every proportion stays true.
import type { Glance } from '~/native/glanceContract'
import {
  HOME_WIDGET_POINTS, glanceAccent, homeScreenLayout, type HomeScreenPoint, type HomeWidgetSize
} from '~/native/glancePreview'
import { textTileBackground } from '~/utils/community/postVisual'

const { target, close, loadGlance, unavailableReason, contextVersion } = useHomeWidgetPreview()
const { pictureFor } = useWidgetThumbnails()
const colorMode = useColorMode()
const { t } = useI18n()

const size = ref<HomeWidgetSize>('small')
const glance = ref<Glance | null>(null)
const loading = ref(false)
const readError = ref(false)
let requestEpoch = 0

const open = computed({
  get: () => !!target.value,
  set: (v: boolean) => { if (!v) close() }
})
const dark = computed(() => colorMode.value === 'dark')
const picture = computed(() => (target.value ? pictureFor(target.value.widgetId) ?? null : null))

watch([target, contextVersion], async ([next]) => {
  const epoch = ++requestEpoch
  glance.value = null
  readError.value = false
  loading.value = false
  size.value = 'small'
  if (!next || unavailableReason.value) return
  loading.value = true
  try {
    const result = await loadGlance(next.widgetId)
    if (epoch === requestEpoch) glance.value = result
  } catch {
    if (epoch === requestEpoch) readError.value = true
  } finally {
    if (epoch === requestEpoch) loading.value = false
  }
}, { immediate: true, flush: 'sync' })
onScopeDispose(() => { requestEpoch++ })

const statusKey = computed(() => loading.value ? 'loading'
  : unavailableReason.value === 'local' ? 'localUnavailable'
    : unavailableReason.value === 'signedOut' ? 'signInRequired'
      : readError.value ? 'readError'
        : glance.value ? 'live' : 'notReady')

const sizes = computed(() => [
  { label: t('widget.homeWidget.small'), value: 'small' as const },
  { label: t('widget.homeWidget.medium'), value: 'medium' as const },
  { label: t('widget.homeWidget.large'), value: 'large' as const }
])

const layout = computed(() => homeScreenLayout(size.value))
const widgetBox = computed(() => HOME_WIDGET_POINTS[size.value])
const wallpaper = computed(() => textTileBackground(
  target.value?.widgetId ?? 'widget',
  glance.value ? glanceAccent(glance.value.accent, dark.value) : null
))
const at = (p: HomeScreenPoint) => ({ left: `${p.x}px`, top: `${p.y}px` })
</script>

<template>
  <UiModal
    v-model:open="open"
    :title="t('widget.homeWidget.title')"
    :description="target ? t('widget.homeWidget.description', { title: target.title }) : ''"
    :ui="{ content: 'sm:max-w-2xl' }"
  >
    <template #body>
      <div v-if="target" class="flex flex-col items-center gap-5 sm:flex-row sm:items-start sm:gap-7">
        <div class="flex shrink-0 flex-col items-center gap-4 p-3">
          <!-- The phone, in points (scaled to fit by the stylesheet). -->
          <div class="home-phone phone-card" data-testid="home-screen" :data-size="size">
            <div class="absolute inset-0" :style="{ background: wallpaper }" aria-hidden="true" />
            <img
              v-if="picture"
              :src="picture"
              alt=""
              aria-hidden="true"
              class="phone-backdrop pointer-events-none absolute inset-0 size-full object-cover"
              data-testid="home-screen-wallpaper"
            >
            <span class="home-phone__light" aria-hidden="true" />
            <span v-if="dark" class="absolute inset-0 bg-black/25" aria-hidden="true" />

            <div class="home-phone__status" aria-hidden="true">
              <span class="home-phone__time">9:41</span>
              <span class="home-phone__island" />
              <span class="home-phone__glyphs">
                <UIcon name="i-lucide-signal" class="size-4" />
                <UIcon name="i-lucide-wifi" class="size-4" />
                <UIcon name="i-lucide-battery-full" class="size-5" />
              </span>
            </div>

            <span
              v-for="(icon, i) in layout.icons"
              :key="`app-${i}`"
              class="home-phone__app"
              :style="at(icon)"
              aria-hidden="true"
              data-testid="home-screen-app"
            />

            <div class="absolute" :style="at(layout.widget)" data-testid="home-screen-widget">
              <USkeleton
                v-if="loading"
                data-testid="home-widget-loading"
                class="rounded-[22px] bg-white/25"
                :style="{ width: `${widgetBox.w}px`, height: `${widgetBox.h}px` }"
              />
              <NativeHomeWidgetPreview
                v-else
                :title="target.title"
                :size="size"
                :dark="dark"
                :glance="glance"
                :placeholder="t(`widget.homeWidget.${statusKey}`)"
              />
            </div>

            <div class="home-phone__dots" :style="{ top: `${layout.dock.y - 22}px` }" aria-hidden="true">
              <span class="is-on" />
              <span />
            </div>
            <div class="home-phone__dock" :style="{ top: `${layout.dock.y}px`, height: `${layout.dock.h}px` }" aria-hidden="true" />
            <span
              v-for="(icon, i) in layout.dock.icons"
              :key="`dock-${i}`"
              class="home-phone__app home-phone__app--dock"
              :style="at(icon)"
              aria-hidden="true"
            />
          </div>
          <UTabs v-model="size" :items="sizes" :content="false" size="xs" class="w-64" />
        </div>

        <div class="flex w-full min-w-0 flex-1 flex-col gap-4 sm:pt-3">
          <p class="text-sm font-semibold text-highlighted" role="status" data-testid="home-widget-status">
            {{ t(`widget.homeWidget.${statusKey}`) }}
          </p>
          <ol class="flex flex-col gap-3" data-testid="home-widget-steps">
            <li v-for="(step, i) in [t('widget.homeWidget.step1'), t('widget.homeWidget.step2'), t('widget.homeWidget.step3'), t('widget.homeWidget.step4')]" :key="i" class="flex gap-3">
              <span class="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-bold text-primary">{{ i + 1 }}</span>
              <span class="pt-0.5 text-sm text-default">{{ step }}</span>
            </li>
          </ol>
          <p class="text-xs text-dimmed">
            {{ t('widget.homeWidget.liveNote') }}
          </p>
          <p v-if="!glance && !loading && !readError && !unavailableReason" class="text-xs text-dimmed">
            {{ t('widget.homeWidget.notReadyNote') }}
          </p>
        </div>
      </div>
    </template>
  </UiModal>
</template>

<style scoped>
/* The phone: a 9:16 screen 390 points wide (glancePreview → HOME_SCREEN_POINTS),
   drawn at 1px a point and zoomed down whole, so the widget, the icon grid and
   the bezel all keep their true proportions. The bezel is a shadow; .phone-card
   (main.css) brings the one-shot entrance, and its unlayered shadow is
   overridden here, hover included — no hover motion, nothing changes. */
.home-phone {
  --phone-scale: 0.64;
  position: relative;
  width: 390px;
  aspect-ratio: 9 / 16;
  overflow: hidden;
  border-radius: 52px;
  zoom: var(--phone-scale);
  isolation: isolate;
  user-select: none;
}

.home-phone,
.home-phone:hover {
  box-shadow:
    0 0 0 11px #0b0b10,
    0 0 0 12px rgb(255 255 255 / 0.14),
    0 34px 60px -26px rgb(0 0 0 / 0.6);
}

@media (min-width: 640px) and (min-height: 760px) {
  .home-phone {
    --phone-scale: 0.74;
  }
}

@media (min-width: 640px) and (min-height: 900px) {
  .home-phone {
    --phone-scale: 0.84;
  }
}

.home-phone__light {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background:
    radial-gradient(70% 45% at 20% 8%, rgb(255 255 255 / 0.26), transparent 70%),
    radial-gradient(60% 40% at 90% 100%, rgb(0 0 0 / 0.26), transparent 70%);
}

/* ── Status bar ──────────────────────────────────────────────────────────── */
.home-phone__status {
  position: absolute;
  inset-inline: 0;
  top: 0;
  height: 54px;
  color: white;
}

.home-phone__time {
  position: absolute;
  left: 46px;
  top: 17px;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
  font-variant-numeric: tabular-nums;
}

.home-phone__island {
  position: absolute;
  left: 50%;
  top: 11px;
  width: 122px;
  height: 35px;
  translate: -50% 0;
  border-radius: 9999px;
  background: #000;
}

.home-phone__glyphs {
  position: absolute;
  right: 32px;
  top: 18px;
  display: flex;
  align-items: center;
  gap: 5px;
}

/* ── Placeholder apps and the dock ───────────────────────────────────────── */
.home-phone__app {
  position: absolute;
  width: 60px;
  height: 60px;
  border-radius: 14px;
  background: rgb(255 255 255 / 0.24);
  box-shadow:
    inset 0 0 0 1px rgb(255 255 255 / 0.22),
    0 6px 14px -8px rgb(0 0 0 / 0.35);
}

/* Its label, as a bar. */
.home-phone__app::after {
  content: '';
  position: absolute;
  left: 50%;
  top: 68px;
  width: 36px;
  height: 6px;
  translate: -50% 0;
  border-radius: 9999px;
  background: rgb(255 255 255 / 0.4);
}

.home-phone__app--dock::after {
  content: none;
}

.home-phone__dock {
  position: absolute;
  inset-inline: 12px;
  border-radius: 34px;
  background: rgb(255 255 255 / 0.2);
  backdrop-filter: blur(20px) saturate(1.4);
  -webkit-backdrop-filter: blur(20px) saturate(1.4);
}

.home-phone__dots {
  position: absolute;
  left: 50%;
  display: flex;
  gap: 8px;
  translate: -50% 0;
}

.home-phone__dots span {
  width: 7px;
  height: 7px;
  border-radius: 9999px;
  background: rgb(255 255 255 / 0.45);
}

.home-phone__dots span.is-on {
  background: white;
}
</style>
