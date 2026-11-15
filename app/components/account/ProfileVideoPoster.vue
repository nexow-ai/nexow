<script setup lang="ts">
import { profileVideoPoster } from '~/utils/community/videoPoster'
const props = defineProps<{ url: string }>()
const auth = useAuth()
const el = ref<HTMLElement | null>(null)
const poster = ref<string | null>(null)
let observer: IntersectionObserver | undefined
let controller: AbortController | undefined
let visible = false
async function load() {
  if (poster.value || controller) return
  const current = new AbortController(); controller = current
  const result = await profileVideoPoster(props.url, auth.userId.value ?? 'anonymous', current.signal)
  if (!current.signal.aborted) poster.value = result
  if (controller === current) controller = undefined
}
onMounted(() => {
  if (!el.value || typeof IntersectionObserver === 'undefined') return
  observer = new IntersectionObserver(entries => {
    visible = entries.some(entry => entry.isIntersecting)
    if (visible) void load()
    else { controller?.abort(); controller = undefined }
  })
  observer.observe(el.value)
})
watch([() => props.url, () => auth.userId.value], () => {
  controller?.abort(); controller = undefined; poster.value = null
  if (visible) void load()
})
onBeforeUnmount(() => { controller?.abort(); observer?.disconnect() })
</script>
<template>
  <div ref="el" class="absolute inset-0 pointer-events-none"><img v-if="poster" :src="poster" alt="" class="size-full object-cover" decoding="async"></div>
</template>
