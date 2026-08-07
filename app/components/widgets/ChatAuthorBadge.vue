<script setup lang="ts">
// WHO said this turn, on a thread where that is not obvious.
//
// A build conversation starts single-author and stops being one the moment the widget
// is published, installed and iterated on by someone else: the remix carries the
// original thread and adds to it. From then on the transcript is an argument between
// people, and reading it without knowing who is speaking loses most of its value —
// worse, it silently credits everything to whoever forked it last.
//
// Shown only when the thread actually has more than one voice (see `multiAuthor` in
// PromptChat). Stamping your own avatar on every line of your own conversation would be
// noise, and noise is how people learn to stop reading a byline.
//
// The username links to /<username>, the public profile. It is the name as it was WHEN
// THE TURN WAS SENT (denormalized at send time on purpose — see WidgetChatAuthor), so a
// later rename cannot rewrite the record of who said what. The consequence is honest and
// worth stating: the link can 404 if that account renamed or left, which is better than
// a transcript that quietly reassigns authorship.

import type { WidgetChatAuthor } from '~/widgets/db'

const props = defineProps<{
  author: WidgetChatAuthor
  /** Right-align for the user's own (right-hand) bubbles. */
  align?: 'start' | 'end'
}>()

const { t } = useI18n({ useScope: 'global' })

const name = computed(() => props.author.username?.trim() || '')
/** No username means no profile to link to — an account that never picked one, or a
 *  turn typed signed out. The avatar and a neutral label still say "someone else". */
const href = computed(() => (name.value ? `/${name.value}` : null))
const label = computed(() => (name.value ? `@${name.value}` : t('widget.chat.unknownAuthor')))
const initial = computed(() => (name.value ? name.value.slice(0, 1).toUpperCase() : '?'))
</script>

<template>
  <UTooltip :text="label">
    <component
      :is="href ? 'a' : 'span'"
      v-bind="href ? { href, target: '_blank', rel: 'noopener' } : {}"
      class="flex items-center gap-1 text-[10.5px] leading-none text-dimmed"
      :class="align === 'end' ? 'flex-row-reverse self-end' : 'self-start'"
    >
      <img
        v-if="author.avatarUrl"
        :src="author.avatarUrl"
        alt=""
        loading="lazy"
        class="size-4 shrink-0 rounded-full object-cover ring-1 ring-default"
      >
      <span
        v-else
        class="flex size-4 shrink-0 items-center justify-center rounded-full bg-elevated text-[8px] font-semibold text-muted ring-1 ring-default"
        aria-hidden="true"
      >{{ initial }}</span>
      <span class="max-w-32 truncate" :class="href ? 'hover:text-highlighted hover:underline' : ''">{{ label }}</span>
    </component>
  </UTooltip>
</template>
