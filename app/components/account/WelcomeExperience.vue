<script setup lang="ts">
// The "wow" — the immersive, committed-dark welcome moment. A living constellation
// (community / signals / agents), drifting aurora, a count-up on the free credits,
// one featured Live card (Sync) + the roadmap grid, and the local-first promise.
// Rendered inside UModal's #content, so its own onMounted/onBeforeUnmount cleanly
// drive the canvas + count-up each time the modal opens. Emits create / dismiss.
import { BENEFITS } from './benefits'

const emit = defineEmits<{ create: [], dismiss: [] }>()

const net = useTemplateRef<HTMLCanvasElement>('net')
const credits = ref(0)
const CREDIT_TARGET = 10000

const featured = BENEFITS.find(b => b.featured)!
const rest = BENEFITS.filter(b => !b.featured)

let rafNet = 0
let rafNum = 0
let onResize: (() => void) | null = null

onMounted(() => {
  const reduce = import.meta.client && window.matchMedia('(prefers-reduced-motion: reduce)').matches

  // Count-up (or jump straight to the target when motion is reduced).
  if (reduce) {
    credits.value = CREDIT_TARGET
  } else {
    let start = 0
    const dur = 1500
    const tick = (ts: number) => {
      if (!start) start = ts
      const p = Math.min((ts - start) / dur, 1)
      credits.value = Math.round(CREDIT_TARGET * (1 - Math.pow(1 - p, 3)))
      if (p < 1) rafNum = requestAnimationFrame(tick)
    }
    rafNum = requestAnimationFrame(tick)
  }

  // Constellation.
  const canvas = net.value
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx) return

  let w = 0
  let h = 0
  let nodes: { x: number, y: number, vx: number, vy: number }[] = []

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    w = canvas.clientWidth
    h = canvas.clientHeight
    canvas.width = w * dpr
    canvas.height = h * dpr
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const count = Math.max(24, Math.min(70, Math.floor((w * h) / 20000)))
    nodes = Array.from({ length: count }, () => ({
      x: Math.random() * w,
      y: Math.random() * h,
      vx: (Math.random() - 0.5) * 0.22,
      vy: (Math.random() - 0.5) * 0.22
    }))
  }

  const draw = () => {
    ctx.clearRect(0, 0, w, h)
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!
      n.x += n.vx
      n.y += n.vy
      if (n.x < 0 || n.x > w) n.vx *= -1
      if (n.y < 0 || n.y > h) n.vy *= -1
      for (let j = i + 1; j < nodes.length; j++) {
        const m = nodes[j]!
        const d = Math.hypot(n.x - m.x, n.y - m.y)
        if (d < 130) {
          ctx.strokeStyle = `rgba(120,165,255,${(1 - d / 130) * 0.3})`
          ctx.lineWidth = 1
          ctx.beginPath()
          ctx.moveTo(n.x, n.y)
          ctx.lineTo(m.x, m.y)
          ctx.stroke()
        }
      }
    }
    ctx.fillStyle = 'rgba(160,200,255,0.7)'
    for (const n of nodes) {
      ctx.beginPath()
      ctx.arc(n.x, n.y, 1.5, 0, Math.PI * 2)
      ctx.fill()
    }
    if (!reduce) rafNet = requestAnimationFrame(draw)
  }

  resize()
  draw()
  if (!reduce) {
    onResize = resize
    window.addEventListener('resize', onResize)
  }
})

onBeforeUnmount(() => {
  cancelAnimationFrame(rafNet)
  cancelAnimationFrame(rafNum)
  if (onResize) window.removeEventListener('resize', onResize)
})

const creditsText = computed(() => credits.value.toLocaleString())
</script>

<template>
  <section class="exp">
    <canvas ref="net" class="net" aria-hidden="true" />
    <div class="aurora" aria-hidden="true"><i class="a" /><i class="b" /><i class="c" /></div>
    <div class="veil" aria-hidden="true" />

    <!-- a11y label for the dialog -->
    <h2 class="sr-only">{{ $t('account.welcome.a11yTitle') }}</h2>
    <p class="sr-only">{{ $t('account.welcome.sub') }}</p>

    <button type="button" class="x" :aria-label="$t('account.welcome.close')" @click="emit('dismiss')">
      <UIcon name="i-lucide-x" class="size-4" />
    </button>

    <div class="inner">
      <!-- Hero -->
      <div class="hero">
        <span class="eyebrow"><span class="spark" />{{ $t('account.welcome.eyebrow') }}</span>
        <h1>{{ $t('account.welcome.headline') }} <span class="grad">{{ $t('account.welcome.headlineAccent') }}</span>.</h1>
        <p class="sub">{{ $t('account.welcome.sub') }}</p>
      </div>

      <!-- Credits stat -->
      <div class="stat">
        <span class="num">{{ creditsText }}</span>
        <span class="cap">{{ $t('account.welcome.creditsLabel') }}</span>
      </div>

      <!-- Featured (Live) -->
      <div class="tile feat" :style="{ '--a': featured.accent }">
        <span class="ico"><UIcon :name="featured.icon" class="glyph size-[26px]" /></span>
        <div class="body">
          <div class="row1">
            <span class="name">{{ $t(`account.benefits.items.${featured.key}.title`) }}</span>
            <span class="badge live"><span class="d" />{{ $t('account.benefits.live') }}</span>
          </div>
          <p class="desc">{{ $t(`account.benefits.items.${featured.key}.desc`) }}</p>
        </div>
      </div>

      <!-- Roadmap grid -->
      <div class="grid">
        <div v-for="b in rest" :key="b.key" class="tile" :style="{ '--a': b.accent }">
          <span class="ico"><UIcon :name="b.icon" class="glyph size-[22px]" /></span>
          <div class="body">
            <div class="row1">
              <span class="name">{{ $t(`account.benefits.items.${b.key}.title`) }}</span>
              <span class="badge soon">{{ $t('account.benefits.soon') }}</span>
            </div>
            <p class="desc">{{ $t(`account.benefits.items.${b.key}.desc`) }}</p>
          </div>
        </div>
      </div>

      <!-- Local-first promise -->
      <div class="note">
        <span class="lk"><UIcon name="i-lucide-shield-check" class="size-[18px]" /></span>
        <p>{{ $t('account.welcome.localNote') }}</p>
      </div>

      <!-- Actions -->
      <div class="actions">
        <button type="button" class="btn primary" @click="emit('create')">
          <UIcon name="i-lucide-sparkles" class="size-[18px]" />{{ $t('account.welcome.createAccount') }}
        </button>
        <button type="button" class="btn ghost" @click="emit('dismiss')">
          <UIcon name="i-lucide-monitor" class="size-[18px]" />{{ $t('account.welcome.continueLocal') }}
        </button>
      </div>
      <p class="reassure">{{ $t('account.welcome.reassure') }}</p>
    </div>
  </section>
</template>

<style scoped>
.exp {
  position: relative;
  color: #c4cae0;
  background: #06070e;
  overflow: hidden;
  --hair: rgba(150, 174, 255, 0.14);
  --hair-strong: rgba(150, 174, 255, 0.3);
  --hi: #f3f6ff;
  --dim: #808aa6;
}
.net { position: absolute; inset: 0; width: 100%; height: 100%; z-index: 0; }
.aurora { position: absolute; inset: -20%; z-index: 0; pointer-events: none; filter: blur(70px); opacity: 0.55; }
.aurora i { position: absolute; display: block; border-radius: 50%; mix-blend-mode: screen; animation: drift 26s ease-in-out infinite; }
.aurora .a { width: 46%; height: 46%; left: -6%; top: 4%; background: radial-gradient(circle, rgba(34,211,238,0.55), transparent 62%); }
.aurora .b { width: 40%; height: 40%; right: -4%; top: -6%; background: radial-gradient(circle, rgba(176,114,255,0.5), transparent 62%); animation-delay: -8s; }
.aurora .c { width: 38%; height: 38%; left: 38%; bottom: -14%; background: radial-gradient(circle, rgba(91,140,255,0.42), transparent 64%); animation-delay: -15s; }
.veil {
  position: absolute; inset: 0; z-index: 1; pointer-events: none;
  background:
    radial-gradient(120% 80% at 50% -10%, transparent 42%, rgba(6,7,14,0.5) 80%, #06070e 100%),
    linear-gradient(180deg, rgba(6,7,14,0.15), rgba(6,7,14,0.55));
}

.x {
  position: absolute; z-index: 3; top: 14px; right: 14px;
  display: grid; place-items: center; width: 32px; height: 32px;
  border-radius: 9px; color: rgba(255,255,255,0.6); cursor: pointer;
  background: rgba(255,255,255,0.04); border: 1px solid var(--hair);
  transition: color .2s, background-color .2s, border-color .2s;
}
.x:hover { color: #fff; background: rgba(255,255,255,0.1); border-color: var(--hair-strong); }
.x:focus-visible { outline: 2px solid #22d3ee; outline-offset: 2px; }

.inner { position: relative; z-index: 2; padding: clamp(22px, 4vw, 38px); }

.hero { text-align: center; max-width: 40rem; margin: 6px auto 0; }
.eyebrow {
  display: inline-flex; align-items: center; gap: 8px;
  font-size: 10.5px; font-weight: 600; letter-spacing: 0.2em; text-transform: uppercase;
  color: #a9b6e6; padding: 6px 13px; border-radius: 999px;
  border: 1px solid var(--hair); background: rgba(255,255,255,0.02);
}
.eyebrow .spark { width: 6px; height: 6px; border-radius: 50%; background: #22d3ee; box-shadow: 0 0 10px 2px rgba(34,211,238,0.8); }
h1 {
  margin: 16px 0 0; font-weight: 800; letter-spacing: -0.035em; line-height: 1.03;
  font-size: clamp(28px, 5vw, 46px); text-wrap: balance;
  background: linear-gradient(180deg, #fff 10%, #d6def8 55%, #93a6e6 100%);
  -webkit-background-clip: text; background-clip: text; color: transparent;
}
h1 .grad {
  background: linear-gradient(100deg, #22d3ee, #5b8cff 46%, #b072ff);
  -webkit-background-clip: text; background-clip: text; color: transparent;
}
.sub { margin: 14px auto 0; max-width: 44ch; font-size: clamp(13px, 1.6vw, 15px); line-height: 1.6; color: var(--dim); }

.stat { display: flex; align-items: baseline; justify-content: center; gap: 12px; flex-wrap: wrap; text-align: center; margin: clamp(16px, 3vw, 26px) 0; }
.stat .num {
  font-weight: 800; letter-spacing: -0.04em; font-variant-numeric: tabular-nums;
  font-size: clamp(34px, 7vw, 60px); line-height: 1;
  background: linear-gradient(120deg, #fff, #22d3ee 55%, #b072ff);
  -webkit-background-clip: text; background-clip: text; color: transparent;
  filter: drop-shadow(0 4px 26px rgba(34,211,238,0.35));
}
.stat .cap { max-width: 24ch; text-align: left; font-size: 13px; line-height: 1.45; color: var(--dim); }

.grid { display: grid; grid-template-columns: 1fr; gap: 10px; margin-top: 10px; }
@media (min-width: 560px) { .grid { grid-template-columns: 1fr 1fr; } }

.tile {
  position: relative; display: flex; gap: 13px; align-items: flex-start;
  padding: 14px; border-radius: 15px;
  background: rgba(20,23,38,0.55); border: 1px solid var(--hair);
  transition: transform .3s cubic-bezier(.2,.7,.2,1), border-color .3s, background-color .3s, box-shadow .3s;
}
.tile.feat { align-items: center; }
.tile:hover { transform: translateY(-2px); border-color: var(--hair-strong); background: rgba(28,32,52,0.5); box-shadow: 0 22px 46px -28px rgba(0,0,0,0.8); }

/* --a is inherited from the parent .tile (set inline per benefit). */
.ico {
  flex: 0 0 auto; width: 44px; height: 44px; border-radius: 13px;
  display: grid; place-items: center;
  background: radial-gradient(120% 120% at 30% 20%, color-mix(in oklch, var(--a) 26%, transparent), rgba(255,255,255,0.02));
  border: 1px solid color-mix(in oklch, var(--a) 30%, var(--hair));
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.12), 0 0 22px -6px color-mix(in oklch, var(--a) 55%, transparent);
  transition: box-shadow .3s, transform .3s;
}
.feat .ico { width: 52px; height: 52px; }
.tile:hover .ico { transform: scale(1.06); box-shadow: inset 0 1px 0 rgba(255,255,255,0.16), 0 0 32px -4px color-mix(in oklch, var(--a) 75%, transparent); }
.glyph { color: #eaf1ff; filter: drop-shadow(0 0 6px color-mix(in oklch, var(--a) 60%, transparent)); }

.body { min-width: 0; flex: 1; }
.row1 { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; }
.name { font-size: 14px; font-weight: 650; color: var(--hi); letter-spacing: -0.01em; }
.feat .name { font-size: 16px; }
.desc { margin: 4px 0 0; font-size: 12px; line-height: 1.5; color: var(--dim); }
.feat .desc { font-size: 13px; }

.badge {
  display: inline-flex; align-items: center; gap: 6px; flex: 0 0 auto;
  font-size: 9.5px; font-weight: 700; letter-spacing: 0.07em; text-transform: uppercase;
  padding: 3px 8px; border-radius: 999px;
}
.badge.live { color: #35e6b0; background: rgba(53,230,176,0.13); border: 1px solid rgba(53,230,176,0.32); }
.badge.live .d { width: 6px; height: 6px; border-radius: 50%; background: #35e6b0; animation: pulse 2.4s ease-out infinite; }
.badge.soon { color: #9aa3bd; background: rgba(255,255,255,0.04); border: 1px solid var(--hair); }

.note {
  display: flex; align-items: center; gap: 13px; margin-top: 12px;
  padding: 13px 15px; border-radius: 14px;
  background: linear-gradient(90deg, rgba(53,230,176,0.06), rgba(53,230,176,0.01));
  border: 1px solid rgba(53,230,176,0.22);
}
.note .lk {
  flex: 0 0 auto; width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center;
  color: #35e6b0; background: rgba(53,230,176,0.1); border: 1px solid rgba(53,230,176,0.26);
}
.note p { margin: 0; font-size: 12px; line-height: 1.5; color: #c4cae0; }

.actions { display: flex; gap: 11px; margin-top: 18px; flex-wrap: wrap; }
.actions > * { flex: 1 1 190px; }
.btn {
  position: relative; overflow: hidden;
  display: inline-flex; align-items: center; justify-content: center; gap: 9px;
  font: inherit; font-size: 14.5px; font-weight: 650; cursor: pointer;
  padding: 13px 18px; border-radius: 12px; border: 0; letter-spacing: -0.01em;
}
.btn.primary {
  color: #04121b;
  background: linear-gradient(100deg, #22d3ee, #5b8cff 48%, #b072ff);
  box-shadow: 0 14px 40px -12px rgba(64,120,255,0.6), inset 0 1px 0 rgba(255,255,255,0.35);
}
.btn.primary::after {
  content: ""; position: absolute; top: 0; left: -60%; width: 45%; height: 100%;
  background: linear-gradient(100deg, transparent, rgba(255,255,255,0.5), transparent);
  transform: skewX(-18deg); animation: sheen 4.6s ease-in-out infinite;
}
.btn.primary:hover { filter: brightness(1.07); }
.btn.ghost { color: var(--hi); background: rgba(255,255,255,0.03); border: 1px solid var(--hair-strong); }
.btn.ghost:hover { border-color: rgba(150,174,255,0.45); background: rgba(255,255,255,0.06); }
.btn:focus-visible { outline: 2px solid #22d3ee; outline-offset: 3px; }
.reassure { margin: 11px 0 0; text-align: center; font-size: 11.5px; color: #6f7791; }

@keyframes drift { 0%, 100% { transform: translate(0,0) scale(1); } 33% { transform: translate(4%,3%) scale(1.08); } 66% { transform: translate(-3%,2%) scale(0.96); } }
@keyframes sheen { 0%, 62% { left: -60%; } 84%, 100% { left: 130%; } }
@keyframes pulse { 0% { box-shadow: 0 0 0 0 rgba(53,230,176,0.6); } 70%, 100% { box-shadow: 0 0 0 7px rgba(53,230,176,0); } }

@media (prefers-reduced-motion: reduce) {
  .aurora i, .btn.primary::after, .badge.live .d { animation: none !important; }
}
</style>
