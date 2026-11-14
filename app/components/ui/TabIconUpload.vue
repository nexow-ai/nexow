<script setup lang="ts">
// The "upload an image" key in a tab-icon letter box (screen tabs, the workspace rail):
// a slim button over a hidden file input. The picked file is cropped and shrunk to a
// small data URL (utils/ui/tabIconImage) and handed back through `pick`, which the
// editor treats exactly like a typed letter or a picked emoji / logo.
import { notify } from '~/utils/notify'
import { imageFileToTabIcon } from '~/utils/ui/tabIconImage'

defineProps<{
  /** Accessible name of the button ("Upload image"). */
  label: string
  /** Toast title when the file can't be used. */
  failedLabel: string
}>()

const emit = defineEmits<{ pick: [value: string] }>()

const input = ref<HTMLInputElement | null>(null)
const busy = ref(false)

async function onChange(event: Event, failedLabel: string) {
  const el = event.target as HTMLInputElement
  const file = el.files?.[0]
  // Reset so picking the same file again still fires `change`.
  el.value = ''
  if (!file) return
  busy.value = true
  try {
    emit('pick', await imageFileToTabIcon(file))
  } catch {
    notify({ level: 'error', title: failedLabel })
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <button
    type="button"
    class="flex w-4 shrink-0 items-center justify-center self-stretch text-muted transition-colors hover:bg-elevated hover:text-primary disabled:opacity-50"
    :aria-label="label"
    :title="label"
    :disabled="busy"
    data-tab-icon-upload
    @click="input?.click()"
  >
    <UIcon :name="busy ? 'i-lucide-loader-circle' : 'i-lucide-image-plus'" class="size-3" :class="busy ? 'animate-spin' : ''" />
  </button>
  <!-- A sibling, not a child: the input's own click would bubble back into the button. -->
  <input
    ref="input"
    type="file"
    accept="image/*"
    class="hidden"
    tabindex="-1"
    aria-hidden="true"
    @change="onChange($event, failedLabel)"
  >
</template>
