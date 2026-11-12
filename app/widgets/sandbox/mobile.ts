// The phone "rescue" stylesheet the mobile embed injects into the sandbox document, and the
// `// nexow:mobile-ready` opt-out that skips it. Used by sandboxSrcdoc() in ~/widgets/sandbox.

// The phone "rescue" stylesheet the mobile embed (/embed/w, /embed/ws, /embed/p → Runtime's
// fill-viewport) adds to every widget that has NOT declared itself mobile-ready (see
// MOBILE_READY_DIRECTIVE). It exists to keep sloppy generated widgets usable on a phone: no
// horizontal overflow, scrollable content, 16px inputs so iOS does not zoom.
//
// It used to be blunt (`#root *{max-width:100%!important}`, a canvas/svg height cap, forced
// button min-width/font-size, `overflow-wrap:anywhere`, dialog/fixed-overlay width caps) and
// that broke well-built widgets in the iOS app: grey Leaflet maps (absolute panes have no width,
// so their tiles collapsed), canvas circles drawn as ellipses, crushed edge-to-edge scrollers,
// inflated chips, labels wrapping mid-word, narrowed bottom sheets. So the rules are now:
// - wrapped in :where() wherever possible — ZERO specificity and no !important, so they act as
//   defaults and any rule the widget writes itself wins;
// - never applied inside a map library's container (MAP_EXCLUDE);
// - never touching canvas internals or arbitrary descendants (`*`).
const MAP_EXCLUDE = ':not(:where(.leaflet-container *,.maplibregl-map *,.mapboxgl-map *))'
const MOBILE_EMBED_CSS = [
  // Viewport lock: the document itself never scrolls or rubber-bands; #root is the scroller.
  'body{position:fixed;inset:0;width:100%;height:100%;overscroll-behavior:contain}',
  // #root fills the phone viewport exactly (forced, so a widget hard-coding its mount size still
  // fills the screen). Scrolling, touch and safe-area padding are defaults a widget may override
  // on ctx.mount (an inline style wins), so a widget that runs its own scroller is not doubled.
  '#root{height:100%!important;min-height:100%!important;width:100%!important;max-width:100vw!important;box-sizing:border-box!important}',
  ':where(#root){overflow:auto;-webkit-overflow-scrolling:touch;touch-action:manipulation;padding-bottom:max(0px,env(safe-area-inset-bottom))}',
  // A hard-coded desktop root layout (`width:900px`) is capped to the phone. Top level only:
  // capping every descendant crushed horizontal scroll strips and collapsed absolute panes.
  ':where(#root>*){max-width:100%;min-width:0}',
  // `width:100%` plus padding must not overflow by the padding (the most common sloppy-widget
  // overflow). Zero specificity, so a widget or library that wants content-box keeps it.
  `:where(#root *)${MAP_EXCLUDE}{box-sizing:border-box}`,
  // A single root element at least fills the viewport (backgrounds, centred empty states).
  // Its overflow is left alone: forcing it visible killed widgets' own scroll containers.
  ':where(#root>:only-child){min-height:100%}',
  // Intrinsically-sized media never overflow the width; height follows so aspect is kept.
  // Canvas and svg are deliberately absent — a widget sizes those itself (see the next rule).
  `:where(#root) :where(img,video,iframe)${MAP_EXCLUDE}{max-width:100%}`,
  `:where(#root) :where(img,video)${MAP_EXCLUDE}{height:auto}`,
  // The lone, UNSIZED canvas (#root > div > canvas, no inline height): give its wrapper a sane
  // phone height and fit the bitmap inside it without distortion. A canvas the widget sizes
  // (inline style height, or anything nested deeper) is not touched.
  '@supports selector(:has(*)){#root:has(>div>canvas:only-child:not([style*="height"]))>div:has(>canvas:only-child:not([style*="height"])){flex:0 0 min(48dvh,360px)!important;height:min(48dvh,360px)!important;min-height:180px!important;max-height:min(48dvh,360px)!important}#root>div>canvas:only-child:not([style*="height"]){max-width:100%;max-height:100%;object-fit:contain}}',
  // Wide tables scroll sideways inside their own box instead of widening the page.
  ':where(#root) :where(table){display:block;max-width:100%;overflow-x:auto;border-collapse:collapse}',
  // Form controls: readable font and a usable height by default...
  ':where(#root) :where(input,select,textarea,button){max-width:100%;font-family:inherit}',
  ':where(#root) :where(input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=hidden]),select,textarea){min-height:40px}',
  ':where(#root) :where(textarea){resize:vertical}',
  // ...and 16px text in text fields is FORCED (id specificity): below 16px iOS zooms the whole
  // page on focus. Buttons are not included — they never trigger the zoom, and forcing their
  // size inflated chips and segmented controls.
  '#root input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=hidden]),#root select,#root textarea{font-size:max(16px,1em)}',
  // Tap targets: a minimum HEIGHT on real buttons only (no min-width, no [role=button] — that
  // inflated heat-map cells and icon chips). A widget's own min-height still wins.
  ':where(#root) :where(button,input[type=button],input[type=submit],input[type=reset]){min-height:44px;touch-action:manipulation}',
  // Modals never exceed the viewport height (they scroll instead). No width cap: a full-width
  // bottom sheet must stay full width.
  ':where(#root) :where(dialog,[role="dialog"],[data-modal],.modal){max-height:calc(100dvh - 24px);overflow:auto}',
  // An unbreakable token (URL, hash) in running text wraps instead of widening the page.
  // break-word, not anywhere: it does not shrink min-content, so labels never split mid-word.
  ':where(#root) :where(p,h1,h2,h3,h4,h5,h6,li){overflow-wrap:break-word}'
].join('')

/** The opt-out: an entry module that carries this comment on its own line (within its first
 *  MOBILE_READY_SCAN_LINES lines) gets NO rescue stylesheet in the mobile embed — it is trusted
 *  to handle phone layout, scrolling and safe areas itself. */
export const MOBILE_READY_DIRECTIVE = '// nexow:mobile-ready'
const MOBILE_READY_SCAN_LINES = 20
const MOBILE_READY_LINE = /^\s*\/\/\s*nexow:mobile-ready\s*$/

/** True when the entry module's source opts out of the mobile rescue stylesheet. */
export function isMobileReady(entryCode: string | null | undefined): boolean {
  if (!entryCode) return false
  return entryCode.split('\n', MOBILE_READY_SCAN_LINES).some((line) => MOBILE_READY_LINE.test(line))
}

export function withMobileFillRoot(srcdoc: string): string {
  if (srcdoc.includes(MOBILE_EMBED_CSS)) return srcdoc
  return srcdoc.replace('</style>', `${MOBILE_EMBED_CSS}</style>`)
}
