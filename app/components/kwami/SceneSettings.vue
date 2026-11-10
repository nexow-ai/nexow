<script setup lang="ts">
// What sits behind Kwami — kwami.io's Scene panel: Nexow's dark stage, a gradient, an
// image or a looping video (https only), plus a star field.
import { SCENE_GRADIENTS, SCENE_LIMITS, safeMediaUrl, type SceneBackgroundKind, type SceneGradientId } from '~/kwami/avatarConfig'

const { t } = useI18n({ useScope: 'global' })
const { avatarConfig, patchScene } = useKwamiAvatar()
const scene = computed(() => avatarConfig.value.scene)

const KINDS: SceneBackgroundKind[] = ['stage', 'gradient', 'image', 'video', 'transparent']
const urlDraft = ref(scene.value.url)
const urlError = ref(false)
watch(() => scene.value.url, (u) => {
  urlDraft.value = u
})

function setKind(kind: SceneBackgroundKind) {
  if ((kind === 'image' || kind === 'video') && !scene.value.url) {
    // Ask for the URL first; the kind sticks once there is one.
    pendingKind.value = kind
    return
  }
  pendingKind.value = null
  patchScene({ background: kind })
}
const pendingKind = ref<SceneBackgroundKind | null>(null)
const shownKind = computed(() => pendingKind.value ?? scene.value.background)

function commitUrl() {
  const url = safeMediaUrl(urlDraft.value)
  urlError.value = !!urlDraft.value.trim() && !url
  if (!url) return
  patchScene({ url, background: pendingKind.value ?? scene.value.background })
  pendingKind.value = null
}

const gradientStyle = (id: SceneGradientId) => `radial-gradient(circle at 50% 45%, ${SCENE_GRADIENTS[id].join(', ')})`
</script>

<template>
  <KwamiSection id="scene" icon="i-lucide-image" :title="t('kwami.scene.title')" :description="t('kwami.scene.desc')">
    <div class="flex flex-col gap-3">
      <div class="flex flex-wrap gap-1.5">
        <button
          v-for="k in KINDS"
          :key="k"
          type="button"
          class="rounded-md px-2 py-1 text-[11px] ring-1 ring-inset transition-colors"
          :class="shownKind === k ? 'bg-primary/10 text-highlighted ring-primary/50' : 'bg-elevated/50 text-default ring-default hover:bg-elevated'"
          :aria-pressed="shownKind === k"
          @click="setKind(k)"
        >
          {{ t(`kwami.scene.kinds.${k}`) }}
        </button>
      </div>

      <div v-if="shownKind === 'gradient'" class="grid grid-cols-5 gap-1.5">
        <button
          v-for="(_, id) in SCENE_GRADIENTS"
          :key="id"
          type="button"
          class="aspect-square rounded-md ring-1 ring-inset transition-transform hover:scale-105"
          :class="scene.gradient === id ? 'ring-2 ring-primary' : 'ring-black/30'"
          :style="{ background: gradientStyle(id) }"
          :title="t(`kwami.scene.gradients.${id}`)"
          :aria-label="t(`kwami.scene.gradients.${id}`)"
          :aria-pressed="scene.gradient === id"
          @click="patchScene({ gradient: id })"
        />
      </div>

      <template v-if="shownKind === 'image' || shownKind === 'video'">
        <UFormField :label="t('kwami.scene.url')" :error="urlError ? t('kwami.scene.urlInvalid') : undefined" size="xs">
          <UInput v-model="urlDraft" type="url" placeholder="https://" size="xs" class="w-full" @keydown.enter.prevent="commitUrl" @blur="commitUrl" />
        </UFormField>
        <div class="flex gap-1.5">
          <button
            v-for="fit in (['cover', 'contain'] as const)"
            :key="fit"
            type="button"
            class="rounded-md px-2 py-1 text-[11px] ring-1 ring-inset"
            :class="scene.fit === fit ? 'bg-primary/10 text-highlighted ring-primary/50' : 'bg-elevated/50 text-default ring-default'"
            @click="patchScene({ fit })"
          >
            {{ t(`kwami.scene.fit.${fit}`) }}
          </button>
        </div>
      </template>

      <KwamiSlider
        v-if="shownKind !== 'stage' && shownKind !== 'transparent'"
        :label="t('kwami.scene.opacity')"
        :model-value="scene.opacity"
        :limit="{ ...SCENE_LIMITS.opacity, step: 0.05 }"
        @update:model-value="(v: number) => patchScene({ opacity: v })"
      />

      <label class="flex items-center justify-between gap-3 text-xs">
        <span class="text-default">{{ t('kwami.scene.stars') }}</span>
        <USwitch size="sm" :model-value="scene.stars" @update:model-value="(v: boolean) => patchScene({ stars: v })" />
      </label>
      <template v-if="scene.stars">
        <KwamiSlider
          :label="t('kwami.scene.starCount')"
          :model-value="scene.starCount"
          :limit="{ ...SCENE_LIMITS.starCount, step: 100 }"
          @update:model-value="(v: number) => patchScene({ starCount: v })"
        />
        <KwamiSlider
          :label="t('kwami.scene.twinkle')"
          :model-value="scene.twinkle"
          :limit="{ ...SCENE_LIMITS.twinkle, step: 0.1 }"
          @update:model-value="(v: number) => patchScene({ twinkle: v })"
        />
      </template>
    </div>
  </KwamiSection>
</template>
