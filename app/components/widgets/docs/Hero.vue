<script setup lang="ts">
// The top of the Docs tab: what the version being read LOOKS like, and what the widget is
// called and wears — its title and its icon, both editable right here.
//
// The banner is the picture of the version the rail points at (~/composables/widgets/
// useVersionPictures): this device's shot of that commit, else its author's hosted one, else
// — for the running version only — the widget's live preview. A version nobody photographed
// offers "Take picture": the version's own tree is mounted once in the invisible stage
// (ThumbnailStage), and the shot is kept for that commit (and hosted, for its author).
//
// The icon is the first build's auto pick until someone changes it; the editor is the same
// one the canvas header opens, so the two never disagree about what the icon is.
import type { WidgetVersion } from '~/widgets/db'
import { commitIdOf } from '~/widgets/commitId'
import { versionFiles } from '~/widgets/files'
import { useVersionPictures } from '~/composables/widgets/useVersionPictures'
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'

const props = defineProps<{
  widgetId: string
  title: string
  /** The version the rail points at, or null before the first build. */
  version: WidgetVersion | null
  /** `n` as the rail numbers it, or null when unknown. */
  ordinal: number | null
  /** The widget is running this version (vs. reading an older one). */
  running: boolean
  /** The title/icon are not this person's to change (a shared, locked copy). */
  locked?: boolean
}>()

const emit = defineEmits<{ rename: [title: string] }>()

const { t } = useI18n({ useScope: 'global' })
const toast = useToast()
const pictures = useVersionPictures()
const thumbs = useWidgetThumbnails()
onMounted(() => { void thumbs.ensureThumbnailsLoaded?.() })

const commitId = computed(() => (props.version ? commitIdOf(props.version) : null))
const authorId = computed(() => props.version?.provenance?.authorId ?? null)

const brokenSrc = ref<Record<string, true>>({})
const picture = computed(() => {
  if (!props.version) return null
  const src = pictures.pictureFor({
    commitId: commitId.value,
    authorId: authorId.value,
    fallback: props.running ? thumbs.thumbnailFor?.(props.widgetId) ?? null : null
  })
  return src && !brokenSrc.value[src] ? src : null
})
function onPictureError(event: Event): void {
  pictures.markBroken(commitId.value)
  const src = (event.target as HTMLImageElement | null)?.getAttribute('src')
  if (src) brokenSrc.value = { ...brokenSrc.value, [src]: true }
}

const icon = computed(() => thumbs.iconFor?.(props.widgetId) ?? null)

// ---- Take picture -----------------------------------------------------------
const stage = ref<{ captureCode: (source: ReturnType<typeof versionFiles>) => Promise<string | null> } | null>(null)
const taking = ref(false)

async function takePicture(): Promise<void> {
  const version = props.version
  const id = commitId.value
  if (!version || !id || taking.value || !stage.value) return
  taking.value = true
  try {
    const shot = await stage.value.captureCode(versionFiles(version))
    if (!shot) {
      toast.add({ title: t('widget.docs.hero.pictureFailed'), color: 'warning', icon: 'i-lucide-camera-off' })
      return
    }
    await pictures.remember(id, shot)
    // Hosted too, when this is the author's own version and they are in the cloud (the upload
    // checks both); a picture is a nicety, so a failed upload says nothing.
    void thumbs.replaceVersionThumb?.(shot, { commitId: id, author: authorId.value ?? undefined }).catch(() => false)
  } finally {
    taking.value = false
  }
}
</script>

<template>
  <section class="docs-hero relative shrink-0 overflow-hidden rounded-lg border border-default bg-elevated/40">
    <div class="docs-hero-banner relative h-28 w-full sm:h-36">
      <img
        v-if="picture"
        :src="picture"
        alt=""
        class="size-full object-cover object-top"
        draggable="false"
        @error="onPictureError"
      >
      <div v-else class="flex size-full flex-col items-center justify-center gap-1.5 text-center text-xs text-muted">
        <UIcon name="i-lucide-image" class="size-5 opacity-60" />
        <span v-if="version">{{ t('widget.docs.hero.noPicture') }}</span>
        <span v-else>{{ t('widget.docs.hero.noVersion') }}</span>
        <UButton
          v-if="version"
          size="xs"
          color="neutral"
          variant="subtle"
          icon="i-lucide-camera"
          :loading="taking"
          :label="t('widget.docs.hero.takePicture')"
          @click="takePicture"
        />
      </div>

      <div v-if="version" class="absolute right-2 top-2 flex items-center gap-1">
        <span v-if="!running" class="docs-hero-pill docs-hero-pill--older">{{ t('widget.docs.hero.reading') }}</span>
        <span v-if="ordinal !== null" class="docs-hero-pill">v{{ ordinal }}</span>
        <UButton
          v-if="picture"
          size="3xs"
          color="neutral"
          variant="soft"
          icon="i-lucide-camera"
          :loading="taking"
          :aria-label="t('widget.docs.hero.retake')"
          :title="t('widget.docs.hero.retake')"
          @click="takePicture"
        />
      </div>
    </div>

    <div class="docs-hero-id flex items-center gap-2 border-t border-default bg-default/80 px-2.5 py-2 backdrop-blur">
      <WidgetsIconEditor :widget-id="widgetId" :disabled="locked">
        <button
          type="button"
          class="docs-hero-icon inline-flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-[22%] border border-default bg-elevated focus-visible:outline-2 focus-visible:outline-primary"
          :aria-label="t('widget.docs.hero.changeIcon')"
          :title="locked ? undefined : t('widget.docs.hero.changeIcon')"
          :disabled="locked"
        >
          <img v-if="icon" :src="icon" alt="" class="size-full object-cover" draggable="false">
          <UIcon v-else name="i-lucide-image-plus" class="size-4 text-muted" />
        </button>
      </WidgetsIconEditor>
      <div class="min-w-0 flex-1">
        <UiEditableLabel
          :model-value="title"
          :editable="!locked"
          label-class="block truncate text-sm font-semibold text-highlighted"
          input-class="w-full bg-transparent text-sm font-semibold text-highlighted outline-none"
          @update:model-value="(v: string) => emit('rename', v)"
        />
        <p v-if="!locked" class="truncate text-[11px] text-dimmed">{{ t('widget.docs.hero.editHint') }}</p>
      </div>
    </div>

    <WidgetsThumbnailStage ref="stage" />
  </section>
</template>

<style scoped>
.docs-hero-pill {
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-bg) 82%, transparent);
  padding: 0.05rem 0.45rem;
  font-size: 11px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
  backdrop-filter: blur(6px);
}
.docs-hero-pill--older { color: var(--ui-warning); }
</style>
