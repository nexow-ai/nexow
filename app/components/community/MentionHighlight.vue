<script setup lang="ts">
// Wraps ONE draft field (textarea or input — UTextarea, UInput, the vanish input…)
// and makes its @mentions / #hashtags stand out while typing. A field can't style
// part of its own text, so this is the classic "highlight mirror": a div laid
// exactly over the field, same box, font, padding, wrapping and scroll offset,
// paints the full text, with the tagged runs coloured; the field's own glyphs go
// transparent (-webkit-text-fill-color — `color` is untouched, so the caret,
// selection, placeholder and anything reading the computed colour keep working).
//
// Pointer-inert and aria-hidden: typing, IME, paste, autosize and every keydown
// handler stay on the real field. The mirror only exists while the draft holds
// a tag — a plain draft renders natively.
//
// The tag style must never change glyph ADVANCE widths, or every character after
// it would drift off the caret: no real font-weight, no padding. Weight is faked
// with a hairline text stroke; the pill is background + box-shadow (both paint-only).
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { hasHighlight, highlightSegments } from '~/utils/community/mentionHighlight'

const props = defineProps<{
  /** The field's v-model value — lets programmatic edits (mention pick, emoji, reset) resync. */
  value: string
}>()

const FIELD_CLASS = 'mention-highlight-field'
/** A trailing newline only takes up a line in a div if something follows it. */
const TRAILER = '\u200b'

// Everything that decides where a glyph lands.
const COPIED = [
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant', 'fontStretch',
  'fontFeatureSettings', 'fontVariationSettings', 'fontKerning', 'fontOpticalSizing',
  'letterSpacing', 'wordSpacing', 'lineHeight', 'textTransform', 'textIndent', 'textAlign',
  'textRendering', 'tabSize', 'direction', 'paddingLeft', 'paddingTop', 'paddingBottom',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth'
] as const

const rootEl = ref<HTMLElement | null>(null)
const mirrorEl = ref<HTMLElement | null>(null)
const field = ref<HTMLTextAreaElement | HTMLInputElement | null>(null)
/** What the field actually shows — read from the DOM, so IME composition text
 *  (which v-model doesn't see until it commits) is mirrored too. */
const live = ref('')
const mirrorStyle = ref<Record<string, string>>({})
/** The field's text is hidden by its owner (e.g. mid-vanish) — so is the mirror. */
const fieldHidden = ref(false)

const segments = computed(() => highlightSegments(live.value))
const active = computed(() => !!field.value && !fieldHidden.value && hasHighlight(segments.value))

let resizeObserver: ResizeObserver | null = null
let mutationObserver: MutationObserver | null = null

function isTransparent(color: string): boolean {
  if (color === 'transparent') return true
  const alpha = /rgba?\([^)]*[,/]\s*([\d.]+%?)\s*\)$/.exec(color)?.[1]
  return alpha != null && parseFloat(alpha) === 0
}

function syncScroll() {
  const el = field.value
  const mirror = mirrorEl.value
  if (!el || !mirror) return
  mirror.scrollTop = el.scrollTop
  mirror.scrollLeft = el.scrollLeft
}

function syncStyle() {
  const el = field.value
  const root = rootEl.value
  if (!el || !root) return
  const cs = getComputedStyle(el)
  fieldHidden.value = isTransparent(cs.color)
  const style: Record<string, string> = {}
  for (const key of COPIED) style[key] = cs[key] as string
  const multiline = el.tagName === 'TEXTAREA'
  const borderX = (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0)
  // A classic (non-overlay) scrollbar narrows the textarea's text box: narrow ours too.
  const scrollbar = Math.max(0, el.offsetWidth - el.clientWidth - borderX)
  style.paddingRight = `${(parseFloat(cs.paddingRight) || 0) + scrollbar}px`
  if (multiline) {
    style.whiteSpace = 'pre-wrap'
    style.overflowWrap = cs.overflowWrap || 'break-word'
    style.wordBreak = cs.wordBreak
  } else {
    // An <input> is one unwrapped line, vertically centred in its content box.
    style.whiteSpace = 'pre'
    const content = el.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0)
    if (content > 0) style.lineHeight = `${content}px`
  }
  const rootRect = root.getBoundingClientRect()
  const rect = el.getBoundingClientRect()
  style.left = `${rect.left - rootRect.left}px`
  style.top = `${rect.top - rootRect.top}px`
  style.width = `${el.offsetWidth}px`
  style.height = `${el.offsetHeight}px`
  style.color = cs.color
  style.opacity = cs.opacity
  style.zIndex = String((parseInt(cs.zIndex, 10) || 0) + 1)
  mirrorStyle.value = style
}

function sync() {
  if (!active.value) return
  syncStyle()
  void nextTick(syncScroll)
}

function readField() {
  live.value = field.value?.value ?? ''
}

function onFieldInput() {
  readField()
  void nextTick(sync)
}

function attach(el: HTMLTextAreaElement | HTMLInputElement) {
  field.value = el
  readField()
  el.addEventListener('input', onFieldInput)
  el.addEventListener('compositionupdate', onFieldInput)
  el.addEventListener('compositionend', onFieldInput)
  el.addEventListener('scroll', syncScroll, { passive: true })
  el.addEventListener('select', syncScroll)
  el.addEventListener('keyup', syncScroll)
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => sync())
    resizeObserver.observe(el)
    if (rootEl.value) resizeObserver.observe(rootEl.value)
  }
  if (typeof MutationObserver !== 'undefined') {
    // The owner's inline style/class (vanish hide, disabled) and the theme class on <html>.
    mutationObserver = new MutationObserver(() => {
      if (field.value) fieldHidden.value = isTransparent(getComputedStyle(field.value).color)
      sync()
    })
    mutationObserver.observe(el, { attributes: true, attributeFilter: ['style', 'disabled'] })
    mutationObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] })
  }
}

function detach() {
  const el = field.value
  if (el) {
    el.removeEventListener('input', onFieldInput)
    el.removeEventListener('compositionupdate', onFieldInput)
    el.removeEventListener('compositionend', onFieldInput)
    el.removeEventListener('scroll', syncScroll)
    el.removeEventListener('select', syncScroll)
    el.removeEventListener('keyup', syncScroll)
    el.classList.remove(FIELD_CLASS)
  }
  resizeObserver?.disconnect()
  mutationObserver?.disconnect()
  resizeObserver = null
  mutationObserver = null
  field.value = null
}

onMounted(() => {
  const el = rootEl.value?.querySelector<HTMLTextAreaElement | HTMLInputElement>('textarea, input')
  if (el) attach(el)
})

onBeforeUnmount(detach)

// Programmatic edits (a picked mention, an emoji, the post-send reset) don't fire `input`.
watch(() => props.value, () => {
  void nextTick(() => {
    readField()
    void nextTick(sync)
  })
})

// Hide the field's own glyphs only while the mirror is up to paint them.
watch(active, (on) => {
  field.value?.classList.toggle(FIELD_CLASS, on)
  if (on) void nextTick(sync)
})

defineExpose({ segments, active })
</script>

<template>
  <div ref="rootEl" class="relative">
    <slot />
    <div
      v-if="active"
      ref="mirrorEl"
      class="mention-highlight-mirror"
      :style="mirrorStyle"
      aria-hidden="true"
      data-testid="mention-highlight"
    >
      <template v-for="(segment, i) in segments" :key="i">
        <span v-if="segment.kind === 'mention'" class="mention-highlight-mention">{{ segment.text }}</span>
        <span v-else-if="segment.kind === 'hashtag'" class="mention-highlight-hashtag">{{ segment.text }}</span>
        <template v-else>{{ segment.text }}</template>
      </template>{{ TRAILER }}
    </div>
  </div>
</template>

<style scoped>
.mention-highlight-mirror {
  position: absolute;
  box-sizing: border-box;
  margin: 0;
  overflow: hidden;
  pointer-events: none;
  border-style: solid;
  border-color: transparent;
  background: transparent;
  scrollbar-width: none;
}

.mention-highlight-mirror::-webkit-scrollbar {
  display: none;
}

/* Same accent as a posted mention (RichText: text-primary). Weight is a hairline
   stroke, not font-weight, so glyph advances — and the caret — stay put. */
.mention-highlight-mention,
.mention-highlight-hashtag {
  color: var(--ui-primary);
  -webkit-text-stroke: 0.35px currentColor;
}

.mention-highlight-mention {
  border-radius: 0.3em;
  background-color: color-mix(in oklch, var(--ui-primary) 14%, transparent);
  box-shadow: 0 0 0 1.5px color-mix(in oklch, var(--ui-primary) 14%, transparent);
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
}
</style>

<style>
/* The real field under the mirror: glyphs transparent, caret and placeholder kept.
   Unscoped — the field belongs to the slotted component. */
.mention-highlight-field {
  -webkit-text-fill-color: transparent;
}

.mention-highlight-field::placeholder {
  -webkit-text-fill-color: currentColor;
}

.mention-highlight-field::selection {
  -webkit-text-fill-color: transparent;
}
</style>
