<script setup lang="ts">
// Animated "the builder is writing the docs" mark for the empty Docs tab.
//
// An open book, lines inking in, a pen tracing the right page, and a few
// markdown glyphs lifting off. CSS-only; every animation stops under
// prefers-reduced-motion. Pure decoration — aria-hidden on the host.
</script>

<template>
  <div class="docs-gen-art relative mx-auto w-full max-w-[13rem]" aria-hidden="true">
    <span class="docs-gen-glow" />
    <span class="docs-gen-orbit" />
    <svg
      class="docs-gen-svg relative mx-auto block"
      viewBox="0 0 220 156"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <ellipse
        cx="110"
        cy="92"
        rx="88"
        ry="42"
        fill="color-mix(in oklch, var(--ui-primary) 10%, transparent)"
      />

      <!-- Book covers -->
      <path
        class="docs-gen-cover docs-gen-cover--left"
        d="M110 38 C78 32, 42 36, 34 40 V118 C46 112, 82 110, 110 118 Z"
        fill="color-mix(in oklch, var(--ui-primary) 16%, var(--ui-bg))"
        stroke="var(--ui-primary)"
        stroke-width="1.4"
        stroke-opacity="0.55"
      />
      <path
        class="docs-gen-cover docs-gen-cover--right"
        d="M110 38 C142 32, 178 36, 186 40 V118 C174 112, 138 110, 110 118 Z"
        fill="color-mix(in oklch, var(--ui-primary) 22%, var(--ui-bg))"
        stroke="var(--ui-primary)"
        stroke-width="1.4"
        stroke-opacity="0.7"
      />

      <!-- Spine crease -->
      <path
        d="M110 38 V118"
        stroke="var(--ui-primary)"
        stroke-width="1.6"
        stroke-opacity="0.45"
        stroke-linecap="round"
      />

      <!-- Left page lines (already written) -->
      <g class="docs-gen-lines docs-gen-lines--left" stroke="var(--ui-primary)" stroke-linecap="round">
        <path d="M48 56 H92" stroke-width="2" stroke-opacity="0.55" />
        <path d="M48 66 H86" stroke-width="1.4" stroke-opacity="0.35" />
        <path d="M48 74 H90" stroke-width="1.4" stroke-opacity="0.3" />
        <path d="M48 82 H80" stroke-width="1.4" stroke-opacity="0.25" />
        <path d="M48 90 H88" stroke-width="1.4" stroke-opacity="0.22" />
        <path d="M48 98 H76" stroke-width="1.4" stroke-opacity="0.18" />
      </g>

      <!-- Right page lines (inking in) -->
      <g class="docs-gen-lines docs-gen-lines--right" stroke="var(--ui-primary)" stroke-linecap="round">
        <path class="docs-gen-ink docs-gen-ink--1" d="M128 56 H172" stroke-width="2" />
        <path class="docs-gen-ink docs-gen-ink--2" d="M128 66 H166" stroke-width="1.4" />
        <path class="docs-gen-ink docs-gen-ink--3" d="M128 74 H170" stroke-width="1.4" />
        <path class="docs-gen-ink docs-gen-ink--4" d="M128 82 H160" stroke-width="1.4" />
        <path class="docs-gen-ink docs-gen-ink--5" d="M128 90 H168" stroke-width="1.4" />
        <path class="docs-gen-ink docs-gen-ink--6" d="M128 98 H154" stroke-width="1.4" />
      </g>

      <!-- Pen nib tracing the right page -->
      <g class="docs-gen-pen">
        <path
          d="M168 64 L176 52 L180 54 L172 66 Z"
          fill="var(--ui-primary)"
          fill-opacity="0.9"
        />
        <path
          d="M176 52 L186 36"
          stroke="var(--ui-primary)"
          stroke-width="2"
          stroke-linecap="round"
        />
        <circle cx="168" cy="66" r="2.2" fill="var(--ui-primary)" />
      </g>

      <!-- Markdown glyphs lifting off the page -->
      <text class="docs-gen-glyph docs-gen-glyph--1" x="58" y="44">#</text>
      <text class="docs-gen-glyph docs-gen-glyph--2" x="150" y="40">##</text>
      <text class="docs-gen-glyph docs-gen-glyph--3" x="96" y="28">md</text>

      <!-- Sparkles -->
      <circle class="docs-gen-spark docs-gen-spark--1" cx="40" cy="48" r="1.6" fill="var(--ui-primary)" />
      <circle class="docs-gen-spark docs-gen-spark--2" cx="188" cy="56" r="1.4" fill="var(--ui-primary)" />
      <circle class="docs-gen-spark docs-gen-spark--3" cx="74" cy="30" r="1.2" fill="var(--ui-primary)" />
    </svg>
  </div>
</template>

<style scoped>
.docs-gen-svg {
  width: 100%;
  height: auto;
  overflow: visible;
}

.docs-gen-glow {
  position: absolute;
  inset: 18% 12% 22%;
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-primary) 28%, transparent);
  filter: blur(22px);
  animation: docs-gen-glow 2.8s ease-in-out infinite;
}

.docs-gen-orbit {
  position: absolute;
  inset: 8% 6% 14%;
  border-radius: 9999px;
  border: 1px dashed color-mix(in oklch, var(--ui-primary) 35%, transparent);
  animation: docs-gen-orbit 10s linear infinite;
}

.docs-gen-cover--left,
.docs-gen-cover--right {
  transform-origin: 110px 78px;
  animation: docs-gen-breathe 3.4s ease-in-out infinite;
}

.docs-gen-cover--right {
  animation-delay: 0.15s;
}

.docs-gen-ink {
  stroke-dasharray: 48;
  stroke-dashoffset: 48;
  animation: docs-gen-write 3.6s ease-in-out infinite;
}

.docs-gen-ink--1 { animation-delay: 0s; stroke-opacity: 0.7; }
.docs-gen-ink--2 { animation-delay: 0.22s; stroke-opacity: 0.45; }
.docs-gen-ink--3 { animation-delay: 0.44s; stroke-opacity: 0.4; }
.docs-gen-ink--4 { animation-delay: 0.66s; stroke-opacity: 0.35; }
.docs-gen-ink--5 { animation-delay: 0.88s; stroke-opacity: 0.3; }
.docs-gen-ink--6 { animation-delay: 1.1s; stroke-opacity: 0.25; }

.docs-gen-pen {
  transform-origin: 168px 66px;
  animation: docs-gen-pen 3.6s ease-in-out infinite;
}

.docs-gen-glyph {
  fill: var(--ui-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  font-weight: 700;
  opacity: 0;
  animation: docs-gen-glyph 3.6s ease-in-out infinite;
}

.docs-gen-glyph--1 { animation-delay: 0.2s; }
.docs-gen-glyph--2 { animation-delay: 0.9s; }
.docs-gen-glyph--3 { animation-delay: 1.6s; }

.docs-gen-spark {
  opacity: 0.2;
  animation: docs-gen-spark 2.4s ease-in-out infinite;
}

.docs-gen-spark--2 { animation-delay: 0.6s; }
.docs-gen-spark--3 { animation-delay: 1.2s; }

@keyframes docs-gen-glow {
  0%,
  100% {
    opacity: 0.45;
    transform: scale(0.92);
  }
  50% {
    opacity: 0.95;
    transform: scale(1.08);
  }
}

@keyframes docs-gen-orbit {
  to {
    transform: rotate(360deg);
  }
}

@keyframes docs-gen-breathe {
  0%,
  100% {
    transform: scale(1);
  }
  50% {
    transform: scale(1.015);
  }
}

@keyframes docs-gen-write {
  0% {
    stroke-dashoffset: 48;
  }
  35%,
  70% {
    stroke-dashoffset: 0;
  }
  100% {
    stroke-dashoffset: 48;
  }
}

@keyframes docs-gen-pen {
  0% {
    transform: translate(0, 0) rotate(-8deg);
  }
  18% {
    transform: translate(10px, 2px) rotate(4deg);
  }
  36% {
    transform: translate(2px, 10px) rotate(-4deg);
  }
  54% {
    transform: translate(12px, 18px) rotate(6deg);
  }
  72% {
    transform: translate(-2px, 28px) rotate(-6deg);
  }
  100% {
    transform: translate(0, 0) rotate(-8deg);
  }
}

@keyframes docs-gen-glyph {
  0%,
  12% {
    opacity: 0;
    transform: translateY(6px);
  }
  28%,
  48% {
    opacity: 0.7;
    transform: translateY(-4px);
  }
  70%,
  100% {
    opacity: 0;
    transform: translateY(-14px);
  }
}

@keyframes docs-gen-spark {
  0%,
  100% {
    opacity: 0.15;
    transform: scale(0.7);
  }
  50% {
    opacity: 0.95;
    transform: scale(1.35);
  }
}

@media (prefers-reduced-motion: reduce) {
  .docs-gen-glow,
  .docs-gen-orbit,
  .docs-gen-cover--left,
  .docs-gen-cover--right,
  .docs-gen-ink,
  .docs-gen-pen,
  .docs-gen-glyph,
  .docs-gen-spark {
    animation: none;
  }

  .docs-gen-glow {
    opacity: 0.55;
  }

  .docs-gen-orbit {
    opacity: 0.35;
  }

  .docs-gen-ink {
    stroke-dashoffset: 0;
  }

  .docs-gen-glyph {
    opacity: 0.45;
  }

  .docs-gen-spark {
    opacity: 0.5;
  }
}
</style>
