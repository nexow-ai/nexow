<script setup lang="ts">
// Funny one-liners for the empty "code hasn't started streaming" slot.
// Picks at random on mount and rotates while the wait stretches on.
import { onBeforeUnmount, onMounted, ref } from 'vue'

const ROTATE_MS = 4_000

const { tm, rt } = useI18n({ useScope: 'global' })
const quote = ref('')

function quotes(): string[] {
  const raw = tm('widget.stream.waitingQuotes')
  if (!Array.isArray(raw) || raw.length === 0) return []
  return raw.map((entry) => (typeof entry === 'string' ? entry : rt(entry)))
}

function pick(): void {
  const list = quotes()
  if (!list.length) {
    quote.value = ''
    return
  }
  if (list.length === 1) {
    quote.value = list[0]!
    return
  }
  let next = list[Math.floor(Math.random() * list.length)]!
  while (next === quote.value) {
    next = list[Math.floor(Math.random() * list.length)]!
  }
  quote.value = next
}

let timer: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  pick()
  timer = setInterval(pick, ROTATE_MS)
})

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})
</script>

<template>{{ quote }}</template>
