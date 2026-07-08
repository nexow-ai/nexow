# Changelog

All notable changes to this project are documented here. This file is generated from the commit history by semantic-release — do not edit it by hand.

# [0.5.0-dev.1](https://github.com/nexow-ai/nexow/compare/v0.4.0...v0.5.0-dev.1) (2026-07-08)


### Bug Fixes

* **account:** align OAuth provider icon and label in auth buttons ([e75cdac](https://github.com/nexow-ai/nexow/commit/e75cdaca47976d6f8fecbf0b4accd428170481d2))
* **account:** gate welcome modal to fresh installs only ([1b6f8c9](https://github.com/nexow-ai/nexow/commit/1b6f8c9549f9f9b237a145c23a62e12a116b4885))
* **app:** delay splash fade until progress bar completes ([e2d3b01](https://github.com/nexow-ai/nexow/commit/e2d3b015a0f25417369077a5a3a99f73642b5ee4))
* **backup:** use shallowRef for pending import bundle ([c0904de](https://github.com/nexow-ai/nexow/commit/c0904de48415e2df4e54547a3d803af27f86b2d5))
* **build:** add wrangler dev environment for nexow-dev worker ([8678787](https://github.com/nexow-ai/nexow/commit/867878751a4529adb77d5f0aaa1b3ac417bb3e2f))
* **build:** raise Node heap limit for Cloudflare Nitro bundling ([87f26d7](https://github.com/nexow-ai/nexow/commit/87f26d75e0d40b467343ba10860cf4c48d1ed2eb))
* **build:** raise Workbox precache size cap for large app chunk ([e5af858](https://github.com/nexow-ai/nexow/commit/e5af85805d5b42c3839e94da73d9bfeaa0996414))
* **ci:** allow nuxt prepare without Supabase env vars ([d9b3f92](https://github.com/nexow-ai/nexow/commit/d9b3f92a8216973a86b9b700f04f13854b3fd700))
* **connections:** cast polymarket portfolio fetch response ([ae33097](https://github.com/nexow-ai/nexow/commit/ae330977dc3a1f1401260453d88f89f70f5ee7d4))
* **connectors:** centralize direct-flag keys and sync across tabs ([7596c1d](https://github.com/nexow-ai/nexow/commit/7596c1de6dbb722f69444bdb6aac243be71a9f2d))
* **dashboard:** merge borders during cascade resize ([db89db3](https://github.com/nexow-ai/nexow/commit/db89db37c2608adea42f738e43c3e2d75c2971ba))
* **dashboard:** stop canvas drop event propagation ([45bb9c7](https://github.com/nexow-ai/nexow/commit/45bb9c7026687963c31eb9cba6ffe8ce599c12d0))
* **docs:** scroll doc pages within the viewport ([1840df2](https://github.com/nexow-ai/nexow/commit/1840df2998bef2e6928db8fb7c8cfdd1f6ff3e2c))
* **header:** tighten toolbar/panel layout and empty-state popovers ([34b7849](https://github.com/nexow-ai/nexow/commit/34b784936520a8d4a5538f28701c411bec4f9410))
* **i18n:** clarify widget vs group edit prompt labels ([d4c1326](https://github.com/nexow-ai/nexow/commit/d4c132690c26b5bf5bf995a138a46c4d09c46a96))
* **layout:** ignore border-merge seam in cascade overlap tests ([6661d61](https://github.com/nexow-ai/nexow/commit/6661d6173756ad16eabc0b9b90c0d41d8aca2a73))
* **nuxt:** ignore editor temp files from module scan ([3e5a324](https://github.com/nexow-ai/nexow/commit/3e5a324e0dc23e9886753c1dc79a4b75b3a516ff))
* **panels:** ease app column when overlay activates ([5df59b2](https://github.com/nexow-ai/nexow/commit/5df59b28d085d68ec3c9e3ee895c56534532dd54))
* persist widget logs as plain data ([3de1f33](https://github.com/nexow-ai/nexow/commit/3de1f33af470884cc5e4f931e51f2ed99f85ed84))
* **profile:** use icon-only banner upload button ([ef14ce0](https://github.com/nexow-ai/nexow/commit/ef14ce04c84a67d4013a86ebce52f1fdd4879527))
* **pwa:** use light-mode favicon on light color scheme ([07f45ec](https://github.com/nexow-ai/nexow/commit/07f45ec7ef66b263c5d992a9b8d88b1dc2f17ed3))
* **server:** read codegen secret from runtimeConfig ([42b8550](https://github.com/nexow-ai/nexow/commit/42b855073ad873629bd3ac023a3b10c9af39e6c9))
* **server:** read env from Cloudflare Workers binding on request ([795836c](https://github.com/nexow-ai/nexow/commit/795836c7765bdd16c8b5922060fae34112836b3c))
* **settings:** add explicit imports to useAppearance ([bff0311](https://github.com/nexow-ai/nexow/commit/bff0311d8226b77210d12b65751538e70929e20c))
* **shortcuts:** include agents panel in panel-open guard ([486cac4](https://github.com/nexow-ai/nexow/commit/486cac4288164036c154c447c9d426973c396d24))
* **supabase:** grant profile and storage access for avatar uploads ([c9990e7](https://github.com/nexow-ai/nexow/commit/c9990e77338b7841d58fdbd09cec0e4cf298ed74))
* **supabase:** harden user_sync grants and sync_push permissions ([2803ce9](https://github.com/nexow-ai/nexow/commit/2803ce9189d4b3e2c8bb611f43fef3cdc524a14a))
* **sync:** add server-side guard against empty snapshot overwrites ([cc00940](https://github.com/nexow-ai/nexow/commit/cc0094078b0520342a71aef25f8747028c05c62e))
* **sync:** guard against empty snapshot cloud poisoning ([98dcdb5](https://github.com/nexow-ai/nexow/commit/98dcdb5793810ca76bc536f44594c2ea33e9c963))
* **sync:** prevent infinite pull-reload loop ([336e7a4](https://github.com/nexow-ai/nexow/commit/336e7a4540721030e558d8582d01547ab27918e6))
* **sync:** refresh expired tokens before storage operations ([51c9f97](https://github.com/nexow-ai/nexow/commit/51c9f9716dc8f9e16563fc88aa7741577648ed70))
* **sync:** scope baseline per account and only prompt on true divergence ([981aaec](https://github.com/nexow-ai/nexow/commit/981aaec3133fcbd41beb0c5a82f155b5e6c8197a))
* **sync:** seed cloud from settings-only local state ([b746bb2](https://github.com/nexow-ai/nexow/commit/b746bb27d731444967c9c0d094beb50c2fb0ab22))
* **sync:** stop infinite reload when local snapshot is content-empty ([8981711](https://github.com/nexow-ai/nexow/commit/898171182973405ecbe67b84bedfc5223a9f0c96))
* **sync:** stop reconcile modal loop and missing-object errors ([86a1839](https://github.com/nexow-ai/nexow/commit/86a1839c8f472f80072e9af45ad48ced6909836c)), closes [#16](https://github.com/nexow-ai/nexow/issues/16)
* **types:** resolve community and profile feed typecheck errors ([c244b06](https://github.com/nexow-ai/nexow/commit/c244b06cbc6b16b4cc446a0732f2928f55680437))
* **ui:** nudge panel resize handle grip toward the seam ([413db91](https://github.com/nexow-ai/nexow/commit/413db91a9b2d6a5e52cb9ef05092592cafd90786))
* **ui:** nudge panel resize handle grip toward the seam ([47cde6f](https://github.com/nexow-ai/nexow/commit/47cde6f0839325de3bb35533b43a43e337d34401))
* **ui:** restore modal button interactions ([b281af1](https://github.com/nexow-ai/nexow/commit/b281af1cf5f92358332003a7db5023f5e481aa87))
* **ui:** restore push-mode panel layout when overlay is off ([722900c](https://github.com/nexow-ai/nexow/commit/722900ccd91ccca07a62ecfc783936121958bcd0))
* **ui:** show tooltips on icon-only segmented control buttons ([bf371e5](https://github.com/nexow-ai/nexow/commit/bf371e5f4aa00fc8c753c9243801532065e936c2))
* **ui:** tighten panel resize handle grip alignment ([4ae4db0](https://github.com/nexow-ai/nexow/commit/4ae4db0bd228c59c966986383200b5d47888bb3a))
* **ui:** use favicon-tinted fill for NexowMarkIcon ([1ab39b4](https://github.com/nexow-ai/nexow/commit/1ab39b4811e5977694e385d013851d8268357ed4))
* **ui:** use native title for icon-only segmented tabs ([475c9a7](https://github.com/nexow-ai/nexow/commit/475c9a7278411e72076d5db786da6f11e92253d5))
* **widgets:** keep drag and resize smooth over widget iframes ([3b6eb79](https://github.com/nexow-ai/nexow/commit/3b6eb792113f8e203bd1243c53007cab1b6f0b3e))
* **widgets:** treat magnet snap as 1px merged-border overlap ([9a81431](https://github.com/nexow-ai/nexow/commit/9a81431681ac020ea7c119d2bf8c25d12e61dd2f))


### Features

* **account:** add animated plans tab with billing toggle ([9d6b592](https://github.com/nexow-ai/nexow/commit/9d6b592c89bb51ef5a60c627d374877217e882cf))
* **account:** add bots tab with inbox and cloud broker management ([937c268](https://github.com/nexow-ai/nexow/commit/937c2689aaa9d792220ddb8e5767ed4328ec12bd))
* **account:** add community usernames and sign-in onboarding ([3ee7265](https://github.com/nexow-ai/nexow/commit/3ee72658eab012858cc0940cc5a740fe6888cdd9))
* **account:** add multi-provider OAuth picker to auth modal ([9373e66](https://github.com/nexow-ai/nexow/commit/9373e6676e3a96765658bc4e301ca488e8e4ba2f))
* **account:** add per-provider OAuth shortcuts in auth modal ([82a0eb1](https://github.com/nexow-ai/nexow/commit/82a0eb1447ed7f393040ec8d2fa08f14235dfccd))
* **account:** add Plans tab with coming soon placeholder ([3f9e502](https://github.com/nexow-ai/nexow/commit/3f9e5022a768d49a882b882847ba2a1650d14933))
* **account:** add public profile feed with SSR username pages ([21b7b90](https://github.com/nexow-ai/nexow/commit/21b7b90e03906dbe06ca54706eaa69853517d9c5))
* **account:** add save-to-cloud confirmation and unsaved-changes indicator ([e4a5463](https://github.com/nexow-ai/nexow/commit/e4a5463256ddd0107c5d9f1cf32ed6b3f9df1950))
* **account:** add sign-out choice to keep or wipe local data ([46b7286](https://github.com/nexow-ai/nexow/commit/46b7286baa76b563a089ee89570c96a71b4dfb74))
* **account:** add Supabase auth, profiles, and cloud sync ([a3bdd1c](https://github.com/nexow-ai/nexow/commit/a3bdd1c7038e285602f9e42e90c88406ada4cafb))
* **account:** add undo banner for reversible cloud sync adopts ([41601b0](https://github.com/nexow-ai/nexow/commit/41601b089b3ef3e7f17f0246f9939ed0c6339c2f))
* **account:** add usage history UI and persist generation token spend ([ad0e30b](https://github.com/nexow-ai/nexow/commit/ad0e30bf7c1e30e3d30d8101a584039ac57c72b4))
* **account:** confirm before toggling credential cloud sync ([59e87fc](https://github.com/nexow-ai/nexow/commit/59e87fc863e24ba5919f76967809e7baed8a5bde))
* **account:** extract UsernameField and gate OAuth users without handles ([a7ade60](https://github.com/nexow-ai/nexow/commit/a7ade60fff36119139e471e76488fe4aa7dd470c))
* **account:** redesign auth modal with step visuals and password field ([4f0a3c7](https://github.com/nexow-ai/nexow/commit/4f0a3c789890edd6c0b15b791626058e951277a4))
* **account:** redesign welcome onboarding and sign-in benefits ([6770444](https://github.com/nexow-ai/nexow/commit/67704441f759b78be52a660d085ccc44ddecf3f7))
* **account:** show current plan badge on plans tab ([a6c3ea8](https://github.com/nexow-ai/nexow/commit/a6c3ea881f76c782ef02b63564b76172f162721b))
* **account:** show meta+enter shortcut on password step ([09b3c96](https://github.com/nexow-ai/nexow/commit/09b3c9608592c944fdfffbba4240053a305c85e4))
* **account:** split usage tab by widgets, bots, copilot, and community ([002963a](https://github.com/nexow-ai/nexow/commit/002963a353fb95a60aad10f7589e3aa564633706))
* **account:** use Nexow brand mark in auth and benefits hero ([527aa46](https://github.com/nexow-ai/nexow/commit/527aa46a2ca4a7856dcbc2dafb8a666c7452a36d))
* **agents:** add panel UI with radial harness editor ([d0af9f6](https://github.com/nexow-ai/nexow/commit/d0af9f6059888931b82b2a2bb1ba047ed9207785))
* **agents:** scaffold local-first store and panel chrome ([d932051](https://github.com/nexow-ai/nexow/commit/d93205135e02016cf20e7e081ad834df9779ed71))
* **ai-codegen:** propagate token usage through codegen pipeline ([d7016a5](https://github.com/nexow-ai/nexow/commit/d7016a51c253160ef5900197e1da0f9053f17ad5))
* **app:** add boot splash with smooth fade handoff ([29a707b](https://github.com/nexow-ai/nexow/commit/29a707bc7c76b1a52e80205e86ad7f6b03851a9e))
* **app:** add determinate progress to boot splash ([6e496e6](https://github.com/nexow-ai/nexow/commit/6e496e677e123d403bf35f928f5410cc6c1e6575))
* **appearance:** per-theme accents and full header logo mode ([0102662](https://github.com/nexow-ai/nexow/commit/010266252e4f08a9a1901fa736185cea15bf5eb4))
* **backup:** passphrase-protect secrets in exported backup files ([6e18864](https://github.com/nexow-ai/nexow/commit/6e18864455ea2b544a8064f3277dd82018e76db0))
* **bots/db:** migrate bots delivery to multi-target text array ([006e271](https://github.com/nexow-ai/nexow/commit/006e271dd3d5cf51c30ff6bcb2259e364ed84ab2))
* **bots:** add AI codegen prompt and composable ([7f692c1](https://github.com/nexow-ai/nexow/commit/7f692c11b76835728444cc5321c112ce552baaa1))
* **bots:** add bot contract and provider adapters ([ec7c90f](https://github.com/nexow-ai/nexow/commit/ec7c90fdfa4499bf44973e0f1b719182abb0cb70))
* **bots:** add client composables and widget signal delivery ([63f8427](https://github.com/nexow-ai/nexow/commit/63f8427e4b642e2072429616644433e148052847))
* **bots:** add server runtime, credential vault, API routes, and scheduler ([db1eb99](https://github.com/nexow-ai/nexow/commit/db1eb99fec77003fd4f0e10ac2dec2951af574d5))
* **bots:** add Supabase schema for bots, runs, signals, and connections ([c5e54d8](https://github.com/nexow-ai/nexow/commit/c5e54d8716122a1d452a5ad669e8e3861f6b83a1))
* **bots:** add visual builder stage with multi-output hub ([e90f71f](https://github.com/nexow-ai/nexow/commit/e90f71fe5f23f1174d7879db63b3e96d3af338d6))
* **bots:** add visual hub builder model and components ([e7b6b73](https://github.com/nexow-ai/nexow/commit/e7b6b738322d374ca21a73d1fdba7edecdc3b61d))
* **bots:** show sign-in benefits when signed out instead of gating panel ([3b9986b](https://github.com/nexow-ai/nexow/commit/3b9986bff4c3094b1e67b6ab5a81a6e7289e6f79))
* **community/db:** add kind filter to community_feed RPC ([3dc0563](https://github.com/nexow-ai/nexow/commit/3dc05634179f4ee4a36793062ae2c1b96bc7e099))
* **community/db:** add profile notifications with triggers ([4d9649f](https://github.com/nexow-ai/nexow/commit/4d9649f7271027e425dc198baab0bdbc2f6ff224))
* **community/db:** add widget artifacts to profile posts ([fa3c7bd](https://github.com/nexow-ai/nexow/commit/fa3c7bd01085be937f107798c4b1d8b509d736d3))
* **community:** add comment thread composable ([3c79aa1](https://github.com/nexow-ai/nexow/commit/3c79aa1484773d7b1e57716605fd90976446b7bf))
* **community:** add composer and like/follow interactions ([0ca7dd4](https://github.com/nexow-ai/nexow/commit/0ca7dd466e46f68c9468f39343477028aa78588c))
* **community:** add discover and following feed with realtime ([6f62bcd](https://github.com/nexow-ai/nexow/commit/6f62bcd126b9407824008c0059e03d19f052a59a))
* **community:** add inline comments and people discovery ([d6fa6ca](https://github.com/nexow-ai/nexow/commit/d6fa6ca16987dfe981289351042eddffc4a66512))
* **community:** add marketplace tab for shared widgets ([9c7fbee](https://github.com/nexow-ai/nexow/commit/9c7fbee1894db18defe4d6fa22308da41731603f))
* **community:** add notifications inbox tab with realtime ([b48843f](https://github.com/nexow-ai/nexow/commit/b48843f188448053852b9b03730c47549db78756))
* **community:** share and import widget artifacts in feed ([caa3fc3](https://github.com/nexow-ai/nexow/commit/caa3fc39aa7fcb4bfa5719ce8413d0d79a284fe9))
* **community:** wire composer and auth-gated like/follow in panel ([accbe71](https://github.com/nexow-ai/nexow/commit/accbe71d25c8fc6068360d23a2c73d5daa6dbb4a))
* **connections:** add Browserbase service connector ([6662139](https://github.com/nexow-ai/nexow/commit/666213946db865da000ef9b9f0defb24fd7569ef))
* **connections:** add Discord, Telegram, X, and YouTube feeds ([3d10f0d](https://github.com/nexow-ai/nexow/commit/3d10f0d10c8e04cee96c024f4f70ff27b8551c00))
* **connections:** add Finance, Socials, and Data tabs ([c78083d](https://github.com/nexow-ai/nexow/commit/c78083df4b6c612af682464f4b664b8f9978ecea))
* **connections:** add Spotify and cross-type venue filters ([23ad6d9](https://github.com/nexow-ai/nexow/commit/23ad6d9f23736af4deafa10134fdbdd21ae6debc))
* **copilot:** add chat panel UI with file attachments ([ec2e4e1](https://github.com/nexow-ai/nexow/commit/ec2e4e120fb1e3794b1bfb2e4e068fd8298728de))
* **copilot:** add mock chat composables and widget snapshot API ([85b8432](https://github.com/nexow-ai/nexow/commit/85b843293d2d65d056c2b701ddf1edc692a7c666))
* **copilot:** add send-to-copilot items on widget context menu ([e7255c0](https://github.com/nexow-ai/nexow/commit/e7255c08c8cc6ee88beadf68fecbdc73d83e8847))
* **copilot:** add tabbed panel with extracted chat view ([27e977e](https://github.com/nexow-ai/nexow/commit/27e977e7235182243ad282089a518e010c8c06ba))
* **copilot:** mount panel in app shell and header strip ([84e6b2d](https://github.com/nexow-ai/nexow/commit/84e6b2da747a6900fe4c0656cc966abae1bc60ad))
* **copilot:** register copilot panel in chrome switcher ([ebfa9d8](https://github.com/nexow-ai/nexow/commit/ebfa9d817ba273f47c9425a6644f53e520917749))
* **copilot:** send group screenshots via snapshotComposite ([6d2afec](https://github.com/nexow-ai/nexow/commit/6d2afec11be6060967fb01b59cc0d4d5ff28e42b))
* **copilot:** switch to sparkles icon and improve prompt UX ([f139f82](https://github.com/nexow-ai/nexow/commit/f139f82197a3f4d05e9fc748eea28d0283ffa453))
* **dashboard:** add flex-wrap reflow for narrow canvases ([c301e6b](https://github.com/nexow-ai/nexow/commit/c301e6b61e005e062bc9e6ebfe8c5e98d935d7ce))
* **dashboard:** bootstrap two workspaces with three default screens ([b508e08](https://github.com/nexow-ai/nexow/commit/b508e080f43912fc5126c5b7e842b8a2acf6ba9a))
* **dashboard:** push neighbors from any resize edge ([74227a3](https://github.com/nexow-ai/nexow/commit/74227a32bc87e1be9f941e124dc21f0b0cdd9e16))
* **dashboard:** show connection logos inline in widget headers ([980bbb6](https://github.com/nexow-ai/nexow/commit/980bbb69ad3dd46ce6842de2992124d1feaf5796))
* **dnd:** smooth library-to-canvas drag with drop shield ([0cdaf8f](https://github.com/nexow-ai/nexow/commit/0cdaf8f176bd354f7bfe94e2924d342bb2f3899e))
* **dnd:** use compact custom drag ghost for library rows ([b2da21f](https://github.com/nexow-ai/nexow/commit/b2da21fc711654f14a319e9561d2aacb7900d8c1))
* **docs:** add docs hub and privacy policy pages ([54c6042](https://github.com/nexow-ai/nexow/commit/54c6042609dad155f9642dbb161a4d7b28a7b6e9))
* **embeds:** add server and remote browser fallbacks ([06b4d97](https://github.com/nexow-ai/nexow/commit/06b4d9790a84f367abf32dea5c86767d101b008f))
* **header:** add panel button show/hide and toolbar context-menu zone ([31ba895](https://github.com/nexow-ai/nexow/commit/31ba8951f6b4acb3f143eb927b14422fa9a6faff))
* **header:** show signed-in indicator on account panel button ([5ac1966](https://github.com/nexow-ai/nexow/commit/5ac19660f7555faad771114c7495b8846fbf006d))
* **header:** show signed-out state on account panel indicator ([77aad00](https://github.com/nexow-ai/nexow/commit/77aad00772dfbeb033516002f0e762cd43e58786))
* **i18n:** add copilot locale strings for panel and widget menu ([60c95ea](https://github.com/nexow-ai/nexow/commit/60c95eaed61cdbc4c38eceec1cdd5e596b1f0abc))
* **i18n:** persist locale in localStorage for cloud sync ([e20c68f](https://github.com/nexow-ai/nexow/commit/e20c68fb3c431577d271601b57e74521f2cb886c))
* **library:** add welcome panels for empty widget tabs ([ea6813c](https://github.com/nexow-ai/nexow/commit/ea6813c1e20a7440fa30b0abfae1fec046ebad7a))
* merge web page embeds into main ([0c1be39](https://github.com/nexow-ai/nexow/commit/0c1be3950d14676d0f6920caff87f2f7b910f55b))
* **panels:** auto-close panels when the strip overflows ([9ff2db3](https://github.com/nexow-ai/nexow/commit/9ff2db3077cf4338a16f4be2578ee08f5635d820))
* **panels:** auto-enable overlay when push mode cramps header ([93f1646](https://github.com/nexow-ai/nexow/commit/93f164692a0444d1807c72282e872fa0b12b81ee))
* **persistence:** reconcile workspaces and links across tabs ([ede629a](https://github.com/nexow-ai/nexow/commit/ede629af7645df8995181112d1a1b591c6a3f1f3))
* **release:** add version highlights banner and changelog page ([d1fbae9](https://github.com/nexow-ai/nexow/commit/d1fbae9fcfea3ab72405c19eb09962e5e15c772b))
* **release:** parse highlights from CHANGELOG at build time ([0a2ff21](https://github.com/nexow-ai/nexow/commit/0a2ff2181f7e5c88c7d9e0934216fc440e37cfa2))
* **security:** encrypt secrets and connections at rest in IndexedDB ([a75660e](https://github.com/nexow-ai/nexow/commit/a75660e03a0aa24c051069525ef27def3e3457b2))
* **security:** gate broker orders behind host confirmation ([4ab967a](https://github.com/nexow-ai/nexow/commit/4ab967a5516cbea78c7c70aafc9c8e79c7822e50))
* **security:** seal recovery snapshot credentials at rest ([920e82b](https://github.com/nexow-ai/nexow/commit/920e82b7a94e37b702faabdebd59c00337c4ebb6))
* **settings:** add boot splash loader prefs and green default accent ([28d81fd](https://github.com/nexow-ai/nexow/commit/28d81fd6025677a513342a27cdfdcf7a32604f45))
* **settings:** add minimum widget width appearance control ([eef2395](https://github.com/nexow-ai/nexow/commit/eef239594d9b5421fd1dd9f997a74305d7530db7))
* **settings:** let signed-in users choose platform AI keys ([ab24b24](https://github.com/nexow-ai/nexow/commit/ab24b240ce21210b1db6e65e08beec83188d956b))
* **shortcuts:** add Copilot panel keyboard toggle ([dc9992a](https://github.com/nexow-ai/nexow/commit/dc9992a74a5a6aefa124d86323e8f0e84c901c77))
* **splash:** gate boot splash on first-run cookie consent ([9fbf189](https://github.com/nexow-ai/nexow/commit/9fbf189ff7aae9ce519d75c07d713ace54f3ef40))
* **supabase:** add profile feed posts and media schema ([e4f9d03](https://github.com/nexow-ai/nexow/commit/e4f9d03ebe27ce9b4b14d40e5aa453ab326cbd90))
* support live media embed links ([c688f5a](https://github.com/nexow-ai/nexow/commit/c688f5afd12ede00b7d0c0fa7ff5fae0c8a64f38))
* support web page embeds ([a9cc508](https://github.com/nexow-ai/nexow/commit/a9cc5083eb07d3494f9b99ab6371c1565e1fa5b9))
* **sync:** seal cloud-sync credentials in encrypted server vault ([6f271ac](https://github.com/nexow-ai/nexow/commit/6f271acdad2b490a9110b4594bb9da519de96a1d))
* **sync:** stash pre-pull snapshot for one-click cloud adopt recovery ([7ad751a](https://github.com/nexow-ai/nexow/commit/7ad751a84c8eb2668a7c76a8d625d941a33aeb4f))
* **ui:** add gradient NexowMarkIcon for header and settings ([9625582](https://github.com/nexow-ai/nexow/commit/962558202e8560898c64aff90ba9e3115d374a7d))
* **ui:** add panel info context menu on right-click ([48ad0f3](https://github.com/nexow-ai/nexow/commit/48ad0f37d1f26a7411d5f1d9acf12bda227c231f))
* **ui:** add resizable side panels with overlay and single-panel switcher ([74f0fc3](https://github.com/nexow-ai/nexow/commit/74f0fc3768d46e937ad5f51ab76112cf1e1e26b4))
* **ui:** add SegmentedControl fill mode for equal icon tabs ([e0350d7](https://github.com/nexow-ai/nexow/commit/e0350d7622be48307aa3658ebc9a67a32d200bdb))
* **ui:** add UiModal with Esc close affordance ([40b4311](https://github.com/nexow-ai/nexow/commit/40b431190aa4d9825800652875e29ed9b1323f34))
* **ui:** enable panel resize by default ([06241bd](https://github.com/nexow-ai/nexow/commit/06241bd4ef233540530397f2a280758cd9a0fbaa))
* **ui:** show segmented tab labels when fill row has room ([b85b618](https://github.com/nexow-ai/nexow/commit/b85b6183a9f08bd137382938d768de210ef759d4))
* **widget:** offer sign-in and platform paths in keyless nudge ([b57e083](https://github.com/nexow-ai/nexow/commit/b57e083d8049d2aafa6d3c92ae9bdc2e4ecef804))
* **widgets:** add Alt+L shortcut to lock focused widget ([39b10b0](https://github.com/nexow-ai/nexow/commit/39b10b01232af260557d962e1b6517b37f568a8c))
* **widgets:** add corner resize handles on canvas boxes ([5255099](https://github.com/nexow-ai/nexow/commit/52550995ccc5c6466e71f8ea0a0cf3164930d2c8))
* **widgets:** add magnet snap and rAF-throttled widget drag ([0f059c5](https://github.com/nexow-ai/nexow/commit/0f059c56443f8b55eb318124ddd6cbecba5d05ec))
* **widgets:** add per-edge resize grips on canvas boxes ([4cd04c2](https://github.com/nexow-ai/nexow/commit/4cd04c230b9a1754044b9a7f51e8e12dc10c10de))
* **widgets:** add toggle to push neighbors when resizing ([d47fd96](https://github.com/nexow-ai/nexow/commit/d47fd96290fff2a1a8fda8dcaaa2e0e8d78ae624))
* **widgets:** forward keyboard shortcuts from sandboxed iframes ([1b01b47](https://github.com/nexow-ai/nexow/commit/1b01b4762970e78df3affe0b7db47e90445c66fc))
* **workspace:** drag-to-reorder workspaces in the rail ([a658f33](https://github.com/nexow-ai/nexow/commit/a658f336a40d6b22a3c1046139df897abf89d0d2))


### Performance Improvements

* **links:** index widget bus routes and fix echo suppression ([b0c150c](https://github.com/nexow-ai/nexow/commit/b0c150cb3d563cacd5be28aba942b5674b6d5e24))
* **scalability:** gate widget runtimes per screen and share data feeds ([8c381b4](https://github.com/nexow-ai/nexow/commit/8c381b46ca26b8840903272096b3dff14edbb061))

# [0.4.0-dev.9](https://github.com/nexow-ai/nexow/compare/v0.4.0-dev.8...v0.4.0-dev.9) (2026-07-08)


### Bug Fixes

* **ui:** restore modal button interactions ([b281af1](https://github.com/nexow-ai/nexow/commit/b281af1cf5f92358332003a7db5023f5e481aa87))


### Features

* **connections:** add Browserbase service connector ([6662139](https://github.com/nexow-ai/nexow/commit/666213946db865da000ef9b9f0defb24fd7569ef))
* **embeds:** add server and remote browser fallbacks ([06b4d97](https://github.com/nexow-ai/nexow/commit/06b4d9790a84f367abf32dea5c86767d101b008f))

# [0.4.0-dev.8](https://github.com/nexow-ai/nexow/compare/v0.4.0-dev.7...v0.4.0-dev.8) (2026-07-08)


### Bug Fixes

* **layout:** ignore border-merge seam in cascade overlap tests ([6661d61](https://github.com/nexow-ai/nexow/commit/6661d6173756ad16eabc0b9b90c0d41d8aca2a73))
* **server:** read env from Cloudflare Workers binding on request ([795836c](https://github.com/nexow-ai/nexow/commit/795836c7765bdd16c8b5922060fae34112836b3c))
* **sync:** prevent infinite pull-reload loop ([336e7a4](https://github.com/nexow-ai/nexow/commit/336e7a4540721030e558d8582d01547ab27918e6))
* **sync:** scope baseline per account and only prompt on true divergence ([981aaec](https://github.com/nexow-ai/nexow/commit/981aaec3133fcbd41beb0c5a82f155b5e6c8197a))
* **ui:** show tooltips on icon-only segmented control buttons ([bf371e5](https://github.com/nexow-ai/nexow/commit/bf371e5f4aa00fc8c753c9243801532065e936c2))


### Features

* **account:** add save-to-cloud confirmation and unsaved-changes indicator ([e4a5463](https://github.com/nexow-ai/nexow/commit/e4a5463256ddd0107c5d9f1cf32ed6b3f9df1950))

# [0.4.0-dev.7](https://github.com/nexow-ai/nexow/compare/v0.4.0-dev.6...v0.4.0-dev.7) (2026-07-08)


### Bug Fixes

* **sync:** stop reconcile modal loop and missing-object errors ([86a1839](https://github.com/nexow-ai/nexow/commit/86a1839c8f472f80072e9af45ad48ced6909836c)), closes [#16](https://github.com/nexow-ai/nexow/issues/16)

# [0.4.0-dev.6](https://github.com/nexow-ai/nexow/compare/v0.4.0-dev.5...v0.4.0-dev.6) (2026-07-08)


### Bug Fixes

* **docs:** scroll doc pages within the viewport ([1840df2](https://github.com/nexow-ai/nexow/commit/1840df2998bef2e6928db8fb7c8cfdd1f6ff3e2c))
* **panels:** ease app column when overlay activates ([5df59b2](https://github.com/nexow-ai/nexow/commit/5df59b28d085d68ec3c9e3ee895c56534532dd54))
* **shortcuts:** include agents panel in panel-open guard ([486cac4](https://github.com/nexow-ai/nexow/commit/486cac4288164036c154c447c9d426973c396d24))
* **types:** resolve community and profile feed typecheck errors ([c244b06](https://github.com/nexow-ai/nexow/commit/c244b06cbc6b16b4cc446a0732f2928f55680437))
* **ui:** use native title for icon-only segmented tabs ([475c9a7](https://github.com/nexow-ai/nexow/commit/475c9a7278411e72076d5db786da6f11e92253d5))


### Features

* **account:** add animated plans tab with billing toggle ([9d6b592](https://github.com/nexow-ai/nexow/commit/9d6b592c89bb51ef5a60c627d374877217e882cf))
* **account:** show current plan badge on plans tab ([a6c3ea8](https://github.com/nexow-ai/nexow/commit/a6c3ea881f76c782ef02b63564b76172f162721b))
* **agents:** add panel UI with radial harness editor ([d0af9f6](https://github.com/nexow-ai/nexow/commit/d0af9f6059888931b82b2a2bb1ba047ed9207785))
* **agents:** scaffold local-first store and panel chrome ([d932051](https://github.com/nexow-ai/nexow/commit/d93205135e02016cf20e7e081ad834df9779ed71))
* **bots/db:** migrate bots delivery to multi-target text array ([006e271](https://github.com/nexow-ai/nexow/commit/006e271dd3d5cf51c30ff6bcb2259e364ed84ab2))
* **bots:** add visual builder stage with multi-output hub ([e90f71f](https://github.com/nexow-ai/nexow/commit/e90f71fe5f23f1174d7879db63b3e96d3af338d6))
* **bots:** add visual hub builder model and components ([e7b6b73](https://github.com/nexow-ai/nexow/commit/e7b6b738322d374ca21a73d1fdba7edecdc3b61d))
* **community/db:** add kind filter to community_feed RPC ([3dc0563](https://github.com/nexow-ai/nexow/commit/3dc05634179f4ee4a36793062ae2c1b96bc7e099))
* **community/db:** add profile notifications with triggers ([4d9649f](https://github.com/nexow-ai/nexow/commit/4d9649f7271027e425dc198baab0bdbc2f6ff224))
* **community/db:** add widget artifacts to profile posts ([fa3c7bd](https://github.com/nexow-ai/nexow/commit/fa3c7bd01085be937f107798c4b1d8b509d736d3))
* **community:** add comment thread composable ([3c79aa1](https://github.com/nexow-ai/nexow/commit/3c79aa1484773d7b1e57716605fd90976446b7bf))
* **community:** add composer and like/follow interactions ([0ca7dd4](https://github.com/nexow-ai/nexow/commit/0ca7dd466e46f68c9468f39343477028aa78588c))
* **community:** add discover and following feed with realtime ([6f62bcd](https://github.com/nexow-ai/nexow/commit/6f62bcd126b9407824008c0059e03d19f052a59a))
* **community:** add inline comments and people discovery ([d6fa6ca](https://github.com/nexow-ai/nexow/commit/d6fa6ca16987dfe981289351042eddffc4a66512))
* **community:** add marketplace tab for shared widgets ([9c7fbee](https://github.com/nexow-ai/nexow/commit/9c7fbee1894db18defe4d6fa22308da41731603f))
* **community:** add notifications inbox tab with realtime ([b48843f](https://github.com/nexow-ai/nexow/commit/b48843f188448053852b9b03730c47549db78756))
* **community:** share and import widget artifacts in feed ([caa3fc3](https://github.com/nexow-ai/nexow/commit/caa3fc39aa7fcb4bfa5719ce8413d0d79a284fe9))
* **community:** wire composer and auth-gated like/follow in panel ([accbe71](https://github.com/nexow-ai/nexow/commit/accbe71d25c8fc6068360d23a2c73d5daa6dbb4a))
* **connections:** add Discord, Telegram, X, and YouTube feeds ([3d10f0d](https://github.com/nexow-ai/nexow/commit/3d10f0d10c8e04cee96c024f4f70ff27b8551c00))
* **connections:** add Finance, Socials, and Data tabs ([c78083d](https://github.com/nexow-ai/nexow/commit/c78083df4b6c612af682464f4b664b8f9978ecea))
* **connections:** add Spotify and cross-type venue filters ([23ad6d9](https://github.com/nexow-ai/nexow/commit/23ad6d9f23736af4deafa10134fdbdd21ae6debc))
* **copilot:** add tabbed panel with extracted chat view ([27e977e](https://github.com/nexow-ai/nexow/commit/27e977e7235182243ad282089a518e010c8c06ba))
* **copilot:** switch to sparkles icon and improve prompt UX ([f139f82](https://github.com/nexow-ai/nexow/commit/f139f82197a3f4d05e9fc748eea28d0283ffa453))
* **docs:** add docs hub and privacy policy pages ([54c6042](https://github.com/nexow-ai/nexow/commit/54c6042609dad155f9642dbb161a4d7b28a7b6e9))
* **library:** add welcome panels for empty widget tabs ([ea6813c](https://github.com/nexow-ai/nexow/commit/ea6813c1e20a7440fa30b0abfae1fec046ebad7a))
* **panels:** auto-close panels when the strip overflows ([9ff2db3](https://github.com/nexow-ai/nexow/commit/9ff2db3077cf4338a16f4be2578ee08f5635d820))
* **panels:** auto-enable overlay when push mode cramps header ([93f1646](https://github.com/nexow-ai/nexow/commit/93f164692a0444d1807c72282e872fa0b12b81ee))
* **release:** add version highlights banner and changelog page ([d1fbae9](https://github.com/nexow-ai/nexow/commit/d1fbae9fcfea3ab72405c19eb09962e5e15c772b))
* **release:** parse highlights from CHANGELOG at build time ([0a2ff21](https://github.com/nexow-ai/nexow/commit/0a2ff2181f7e5c88c7d9e0934216fc440e37cfa2))
* **settings:** let signed-in users choose platform AI keys ([ab24b24](https://github.com/nexow-ai/nexow/commit/ab24b240ce21210b1db6e65e08beec83188d956b))
* **shortcuts:** add Copilot panel keyboard toggle ([dc9992a](https://github.com/nexow-ai/nexow/commit/dc9992a74a5a6aefa124d86323e8f0e84c901c77))
* **splash:** gate boot splash on first-run cookie consent ([9fbf189](https://github.com/nexow-ai/nexow/commit/9fbf189ff7aae9ce519d75c07d713ace54f3ef40))
* **ui:** add SegmentedControl fill mode for equal icon tabs ([e0350d7](https://github.com/nexow-ai/nexow/commit/e0350d7622be48307aa3658ebc9a67a32d200bdb))
* **ui:** add UiModal with Esc close affordance ([40b4311](https://github.com/nexow-ai/nexow/commit/40b431190aa4d9825800652875e29ed9b1323f34))
* **ui:** enable panel resize by default ([06241bd](https://github.com/nexow-ai/nexow/commit/06241bd4ef233540530397f2a280758cd9a0fbaa))
* **ui:** show segmented tab labels when fill row has room ([b85b618](https://github.com/nexow-ai/nexow/commit/b85b6183a9f08bd137382938d768de210ef759d4))
* **widget:** offer sign-in and platform paths in keyless nudge ([b57e083](https://github.com/nexow-ai/nexow/commit/b57e083d8049d2aafa6d3c92ae9bdc2e4ecef804))

# [0.4.0-dev.5](https://github.com/nexow-ai/nexow/compare/v0.4.0-dev.4...v0.4.0-dev.5) (2026-07-07)


### Bug Fixes

* **build:** raise Node heap limit for Cloudflare Nitro bundling ([87f26d7](https://github.com/nexow-ai/nexow/commit/87f26d75e0d40b467343ba10860cf4c48d1ed2eb))

# [0.4.0-dev.4](https://github.com/nexow-ai/nexow/compare/v0.4.0-dev.3...v0.4.0-dev.4) (2026-07-07)


### Bug Fixes

* **account:** align OAuth provider icon and label in auth buttons ([e75cdac](https://github.com/nexow-ai/nexow/commit/e75cdaca47976d6f8fecbf0b4accd428170481d2))
* **account:** gate welcome modal to fresh installs only ([1b6f8c9](https://github.com/nexow-ai/nexow/commit/1b6f8c9549f9f9b237a145c23a62e12a116b4885))
* **app:** delay splash fade until progress bar completes ([e2d3b01](https://github.com/nexow-ai/nexow/commit/e2d3b015a0f25417369077a5a3a99f73642b5ee4))
* **backup:** use shallowRef for pending import bundle ([c0904de](https://github.com/nexow-ai/nexow/commit/c0904de48415e2df4e54547a3d803af27f86b2d5))
* **build:** add wrangler dev environment for nexow-dev worker ([8678787](https://github.com/nexow-ai/nexow/commit/867878751a4529adb77d5f0aaa1b3ac417bb3e2f))
* **build:** raise Workbox precache size cap for large app chunk ([e5af858](https://github.com/nexow-ai/nexow/commit/e5af85805d5b42c3839e94da73d9bfeaa0996414))
* **ci:** allow nuxt prepare without Supabase env vars ([d9b3f92](https://github.com/nexow-ai/nexow/commit/d9b3f92a8216973a86b9b700f04f13854b3fd700))
* **connections:** cast polymarket portfolio fetch response ([ae33097](https://github.com/nexow-ai/nexow/commit/ae330977dc3a1f1401260453d88f89f70f5ee7d4))
* **connectors:** centralize direct-flag keys and sync across tabs ([7596c1d](https://github.com/nexow-ai/nexow/commit/7596c1de6dbb722f69444bdb6aac243be71a9f2d))
* **dashboard:** merge borders during cascade resize ([db89db3](https://github.com/nexow-ai/nexow/commit/db89db37c2608adea42f738e43c3e2d75c2971ba))
* **dashboard:** stop canvas drop event propagation ([45bb9c7](https://github.com/nexow-ai/nexow/commit/45bb9c7026687963c31eb9cba6ffe8ce599c12d0))
* **header:** tighten toolbar/panel layout and empty-state popovers ([34b7849](https://github.com/nexow-ai/nexow/commit/34b784936520a8d4a5538f28701c411bec4f9410))
* **i18n:** clarify widget vs group edit prompt labels ([d4c1326](https://github.com/nexow-ai/nexow/commit/d4c132690c26b5bf5bf995a138a46c4d09c46a96))
* **nuxt:** ignore editor temp files from module scan ([3e5a324](https://github.com/nexow-ai/nexow/commit/3e5a324e0dc23e9886753c1dc79a4b75b3a516ff))
* **profile:** use icon-only banner upload button ([ef14ce0](https://github.com/nexow-ai/nexow/commit/ef14ce04c84a67d4013a86ebce52f1fdd4879527))
* **pwa:** use light-mode favicon on light color scheme ([07f45ec](https://github.com/nexow-ai/nexow/commit/07f45ec7ef66b263c5d992a9b8d88b1dc2f17ed3))
* **server:** read codegen secret from runtimeConfig ([42b8550](https://github.com/nexow-ai/nexow/commit/42b855073ad873629bd3ac023a3b10c9af39e6c9))
* **settings:** add explicit imports to useAppearance ([bff0311](https://github.com/nexow-ai/nexow/commit/bff0311d8226b77210d12b65751538e70929e20c))
* **supabase:** grant profile and storage access for avatar uploads ([c9990e7](https://github.com/nexow-ai/nexow/commit/c9990e77338b7841d58fdbd09cec0e4cf298ed74))
* **supabase:** harden user_sync grants and sync_push permissions ([2803ce9](https://github.com/nexow-ai/nexow/commit/2803ce9189d4b3e2c8bb611f43fef3cdc524a14a))
* **sync:** add server-side guard against empty snapshot overwrites ([cc00940](https://github.com/nexow-ai/nexow/commit/cc0094078b0520342a71aef25f8747028c05c62e))
* **sync:** guard against empty snapshot cloud poisoning ([98dcdb5](https://github.com/nexow-ai/nexow/commit/98dcdb5793810ca76bc536f44594c2ea33e9c963))
* **sync:** refresh expired tokens before storage operations ([51c9f97](https://github.com/nexow-ai/nexow/commit/51c9f9716dc8f9e16563fc88aa7741577648ed70))
* **sync:** seed cloud from settings-only local state ([b746bb2](https://github.com/nexow-ai/nexow/commit/b746bb27d731444967c9c0d094beb50c2fb0ab22))
* **sync:** stop infinite reload when local snapshot is content-empty ([8981711](https://github.com/nexow-ai/nexow/commit/898171182973405ecbe67b84bedfc5223a9f0c96))
* **ui:** nudge panel resize handle grip toward the seam ([413db91](https://github.com/nexow-ai/nexow/commit/413db91a9b2d6a5e52cb9ef05092592cafd90786))
* **ui:** nudge panel resize handle grip toward the seam ([47cde6f](https://github.com/nexow-ai/nexow/commit/47cde6f0839325de3bb35533b43a43e337d34401))
* **ui:** restore push-mode panel layout when overlay is off ([722900c](https://github.com/nexow-ai/nexow/commit/722900ccd91ccca07a62ecfc783936121958bcd0))
* **ui:** tighten panel resize handle grip alignment ([4ae4db0](https://github.com/nexow-ai/nexow/commit/4ae4db0bd228c59c966986383200b5d47888bb3a))
* **ui:** use favicon-tinted fill for NexowMarkIcon ([1ab39b4](https://github.com/nexow-ai/nexow/commit/1ab39b4811e5977694e385d013851d8268357ed4))
* **widgets:** keep drag and resize smooth over widget iframes ([3b6eb79](https://github.com/nexow-ai/nexow/commit/3b6eb792113f8e203bd1243c53007cab1b6f0b3e))
* **widgets:** treat magnet snap as 1px merged-border overlap ([9a81431](https://github.com/nexow-ai/nexow/commit/9a81431681ac020ea7c119d2bf8c25d12e61dd2f))


### Features

* **account:** add bots tab with inbox and cloud broker management ([937c268](https://github.com/nexow-ai/nexow/commit/937c2689aaa9d792220ddb8e5767ed4328ec12bd))
* **account:** add community usernames and sign-in onboarding ([3ee7265](https://github.com/nexow-ai/nexow/commit/3ee72658eab012858cc0940cc5a740fe6888cdd9))
* **account:** add multi-provider OAuth picker to auth modal ([9373e66](https://github.com/nexow-ai/nexow/commit/9373e6676e3a96765658bc4e301ca488e8e4ba2f))
* **account:** add per-provider OAuth shortcuts in auth modal ([82a0eb1](https://github.com/nexow-ai/nexow/commit/82a0eb1447ed7f393040ec8d2fa08f14235dfccd))
* **account:** add Plans tab with coming soon placeholder ([3f9e502](https://github.com/nexow-ai/nexow/commit/3f9e5022a768d49a882b882847ba2a1650d14933))
* **account:** add public profile feed with SSR username pages ([21b7b90](https://github.com/nexow-ai/nexow/commit/21b7b90e03906dbe06ca54706eaa69853517d9c5))
* **account:** add sign-out choice to keep or wipe local data ([46b7286](https://github.com/nexow-ai/nexow/commit/46b7286baa76b563a089ee89570c96a71b4dfb74))
* **account:** add Supabase auth, profiles, and cloud sync ([a3bdd1c](https://github.com/nexow-ai/nexow/commit/a3bdd1c7038e285602f9e42e90c88406ada4cafb))
* **account:** add undo banner for reversible cloud sync adopts ([41601b0](https://github.com/nexow-ai/nexow/commit/41601b089b3ef3e7f17f0246f9939ed0c6339c2f))
* **account:** add usage history UI and persist generation token spend ([ad0e30b](https://github.com/nexow-ai/nexow/commit/ad0e30bf7c1e30e3d30d8101a584039ac57c72b4))
* **account:** confirm before toggling credential cloud sync ([59e87fc](https://github.com/nexow-ai/nexow/commit/59e87fc863e24ba5919f76967809e7baed8a5bde))
* **account:** extract UsernameField and gate OAuth users without handles ([a7ade60](https://github.com/nexow-ai/nexow/commit/a7ade60fff36119139e471e76488fe4aa7dd470c))
* **account:** redesign auth modal with step visuals and password field ([4f0a3c7](https://github.com/nexow-ai/nexow/commit/4f0a3c789890edd6c0b15b791626058e951277a4))
* **account:** redesign welcome onboarding and sign-in benefits ([6770444](https://github.com/nexow-ai/nexow/commit/67704441f759b78be52a660d085ccc44ddecf3f7))
* **account:** show meta+enter shortcut on password step ([09b3c96](https://github.com/nexow-ai/nexow/commit/09b3c9608592c944fdfffbba4240053a305c85e4))
* **account:** split usage tab by widgets, bots, copilot, and community ([002963a](https://github.com/nexow-ai/nexow/commit/002963a353fb95a60aad10f7589e3aa564633706))
* **account:** use Nexow brand mark in auth and benefits hero ([527aa46](https://github.com/nexow-ai/nexow/commit/527aa46a2ca4a7856dcbc2dafb8a666c7452a36d))
* **ai-codegen:** propagate token usage through codegen pipeline ([d7016a5](https://github.com/nexow-ai/nexow/commit/d7016a51c253160ef5900197e1da0f9053f17ad5))
* **app:** add boot splash with smooth fade handoff ([29a707b](https://github.com/nexow-ai/nexow/commit/29a707bc7c76b1a52e80205e86ad7f6b03851a9e))
* **app:** add determinate progress to boot splash ([6e496e6](https://github.com/nexow-ai/nexow/commit/6e496e677e123d403bf35f928f5410cc6c1e6575))
* **appearance:** per-theme accents and full header logo mode ([0102662](https://github.com/nexow-ai/nexow/commit/010266252e4f08a9a1901fa736185cea15bf5eb4))
* **backup:** passphrase-protect secrets in exported backup files ([6e18864](https://github.com/nexow-ai/nexow/commit/6e18864455ea2b544a8064f3277dd82018e76db0))
* **bots:** add AI codegen prompt and composable ([7f692c1](https://github.com/nexow-ai/nexow/commit/7f692c11b76835728444cc5321c112ce552baaa1))
* **bots:** add bot contract and provider adapters ([ec7c90f](https://github.com/nexow-ai/nexow/commit/ec7c90fdfa4499bf44973e0f1b719182abb0cb70))
* **bots:** add client composables and widget signal delivery ([63f8427](https://github.com/nexow-ai/nexow/commit/63f8427e4b642e2072429616644433e148052847))
* **bots:** add server runtime, credential vault, API routes, and scheduler ([db1eb99](https://github.com/nexow-ai/nexow/commit/db1eb99fec77003fd4f0e10ac2dec2951af574d5))
* **bots:** add Supabase schema for bots, runs, signals, and connections ([c5e54d8](https://github.com/nexow-ai/nexow/commit/c5e54d8716122a1d452a5ad669e8e3861f6b83a1))
* **bots:** show sign-in benefits when signed out instead of gating panel ([3b9986b](https://github.com/nexow-ai/nexow/commit/3b9986bff4c3094b1e67b6ab5a81a6e7289e6f79))
* **copilot:** add chat panel UI with file attachments ([ec2e4e1](https://github.com/nexow-ai/nexow/commit/ec2e4e120fb1e3794b1bfb2e4e068fd8298728de))
* **copilot:** add mock chat composables and widget snapshot API ([85b8432](https://github.com/nexow-ai/nexow/commit/85b843293d2d65d056c2b701ddf1edc692a7c666))
* **copilot:** add send-to-copilot items on widget context menu ([e7255c0](https://github.com/nexow-ai/nexow/commit/e7255c08c8cc6ee88beadf68fecbdc73d83e8847))
* **copilot:** mount panel in app shell and header strip ([84e6b2d](https://github.com/nexow-ai/nexow/commit/84e6b2da747a6900fe4c0656cc966abae1bc60ad))
* **copilot:** register copilot panel in chrome switcher ([ebfa9d8](https://github.com/nexow-ai/nexow/commit/ebfa9d817ba273f47c9425a6644f53e520917749))
* **copilot:** send group screenshots via snapshotComposite ([6d2afec](https://github.com/nexow-ai/nexow/commit/6d2afec11be6060967fb01b59cc0d4d5ff28e42b))
* **dashboard:** add flex-wrap reflow for narrow canvases ([c301e6b](https://github.com/nexow-ai/nexow/commit/c301e6b61e005e062bc9e6ebfe8c5e98d935d7ce))
* **dashboard:** bootstrap two workspaces with three default screens ([b508e08](https://github.com/nexow-ai/nexow/commit/b508e080f43912fc5126c5b7e842b8a2acf6ba9a))
* **dashboard:** push neighbors from any resize edge ([74227a3](https://github.com/nexow-ai/nexow/commit/74227a32bc87e1be9f941e124dc21f0b0cdd9e16))
* **dashboard:** show connection logos inline in widget headers ([980bbb6](https://github.com/nexow-ai/nexow/commit/980bbb69ad3dd46ce6842de2992124d1feaf5796))
* **dnd:** smooth library-to-canvas drag with drop shield ([0cdaf8f](https://github.com/nexow-ai/nexow/commit/0cdaf8f176bd354f7bfe94e2924d342bb2f3899e))
* **dnd:** use compact custom drag ghost for library rows ([b2da21f](https://github.com/nexow-ai/nexow/commit/b2da21fc711654f14a319e9561d2aacb7900d8c1))
* **header:** add panel button show/hide and toolbar context-menu zone ([31ba895](https://github.com/nexow-ai/nexow/commit/31ba8951f6b4acb3f143eb927b14422fa9a6faff))
* **header:** show signed-in indicator on account panel button ([5ac1966](https://github.com/nexow-ai/nexow/commit/5ac19660f7555faad771114c7495b8846fbf006d))
* **header:** show signed-out state on account panel indicator ([77aad00](https://github.com/nexow-ai/nexow/commit/77aad00772dfbeb033516002f0e762cd43e58786))
* **i18n:** add copilot locale strings for panel and widget menu ([60c95ea](https://github.com/nexow-ai/nexow/commit/60c95eaed61cdbc4c38eceec1cdd5e596b1f0abc))
* **i18n:** persist locale in localStorage for cloud sync ([e20c68f](https://github.com/nexow-ai/nexow/commit/e20c68fb3c431577d271601b57e74521f2cb886c))
* **persistence:** reconcile workspaces and links across tabs ([ede629a](https://github.com/nexow-ai/nexow/commit/ede629af7645df8995181112d1a1b591c6a3f1f3))
* **security:** encrypt secrets and connections at rest in IndexedDB ([a75660e](https://github.com/nexow-ai/nexow/commit/a75660e03a0aa24c051069525ef27def3e3457b2))
* **security:** gate broker orders behind host confirmation ([4ab967a](https://github.com/nexow-ai/nexow/commit/4ab967a5516cbea78c7c70aafc9c8e79c7822e50))
* **security:** seal recovery snapshot credentials at rest ([920e82b](https://github.com/nexow-ai/nexow/commit/920e82b7a94e37b702faabdebd59c00337c4ebb6))
* **settings:** add boot splash loader prefs and green default accent ([28d81fd](https://github.com/nexow-ai/nexow/commit/28d81fd6025677a513342a27cdfdcf7a32604f45))
* **settings:** add minimum widget width appearance control ([eef2395](https://github.com/nexow-ai/nexow/commit/eef239594d9b5421fd1dd9f997a74305d7530db7))
* **supabase:** add profile feed posts and media schema ([e4f9d03](https://github.com/nexow-ai/nexow/commit/e4f9d03ebe27ce9b4b14d40e5aa453ab326cbd90))
* **sync:** seal cloud-sync credentials in encrypted server vault ([6f271ac](https://github.com/nexow-ai/nexow/commit/6f271acdad2b490a9110b4594bb9da519de96a1d))
* **sync:** stash pre-pull snapshot for one-click cloud adopt recovery ([7ad751a](https://github.com/nexow-ai/nexow/commit/7ad751a84c8eb2668a7c76a8d625d941a33aeb4f))
* **ui:** add gradient NexowMarkIcon for header and settings ([9625582](https://github.com/nexow-ai/nexow/commit/962558202e8560898c64aff90ba9e3115d374a7d))
* **ui:** add panel info context menu on right-click ([48ad0f3](https://github.com/nexow-ai/nexow/commit/48ad0f37d1f26a7411d5f1d9acf12bda227c231f))
* **ui:** add resizable side panels with overlay and single-panel switcher ([74f0fc3](https://github.com/nexow-ai/nexow/commit/74f0fc3768d46e937ad5f51ab76112cf1e1e26b4))
* **widgets:** add Alt+L shortcut to lock focused widget ([39b10b0](https://github.com/nexow-ai/nexow/commit/39b10b01232af260557d962e1b6517b37f568a8c))
* **widgets:** add corner resize handles on canvas boxes ([5255099](https://github.com/nexow-ai/nexow/commit/52550995ccc5c6466e71f8ea0a0cf3164930d2c8))
* **widgets:** add magnet snap and rAF-throttled widget drag ([0f059c5](https://github.com/nexow-ai/nexow/commit/0f059c56443f8b55eb318124ddd6cbecba5d05ec))
* **widgets:** add per-edge resize grips on canvas boxes ([4cd04c2](https://github.com/nexow-ai/nexow/commit/4cd04c230b9a1754044b9a7f51e8e12dc10c10de))
* **widgets:** add toggle to push neighbors when resizing ([d47fd96](https://github.com/nexow-ai/nexow/commit/d47fd96290fff2a1a8fda8dcaaa2e0e8d78ae624))
* **widgets:** forward keyboard shortcuts from sandboxed iframes ([1b01b47](https://github.com/nexow-ai/nexow/commit/1b01b4762970e78df3affe0b7db47e90445c66fc))
* **workspace:** drag-to-reorder workspaces in the rail ([a658f33](https://github.com/nexow-ai/nexow/commit/a658f336a40d6b22a3c1046139df897abf89d0d2))


### Performance Improvements

* **links:** index widget bus routes and fix echo suppression ([b0c150c](https://github.com/nexow-ai/nexow/commit/b0c150cb3d563cacd5be28aba942b5674b6d5e24))
* **scalability:** gate widget runtimes per screen and share data feeds ([8c381b4](https://github.com/nexow-ai/nexow/commit/8c381b46ca26b8840903272096b3dff14edbb061))

# [0.4.0-dev.3](https://github.com/nexow-ai/nexow/compare/v0.4.0-dev.2...v0.4.0-dev.3) (2026-07-06)


### Bug Fixes

* persist widget logs as plain data ([3de1f33](https://github.com/nexow-ai/nexow/commit/3de1f33af470884cc5e4f931e51f2ed99f85ed84))


### Features

* support web page embeds ([a9cc508](https://github.com/nexow-ai/nexow/commit/a9cc5083eb07d3494f9b99ab6371c1565e1fa5b9))

# [0.5.0](https://github.com/nexow-ai/nexow/compare/v0.4.0...v0.5.0) (2026-07-06)


### Bug Fixes

* persist widget logs as plain data ([3de1f33](https://github.com/nexow-ai/nexow/commit/3de1f33af470884cc5e4f931e51f2ed99f85ed84))


### Features

* support live media embed links ([c688f5a](https://github.com/nexow-ai/nexow/commit/c688f5afd12ede00b7d0c0fa7ff5fae0c8a64f38))
* support web page embeds ([a9cc508](https://github.com/nexow-ai/nexow/commit/a9cc5083eb07d3494f9b99ab6371c1565e1fa5b9))

# [0.4.0-dev.2](https://github.com/nexow-ai/nexow/compare/v0.4.0-dev.1...v0.4.0-dev.2) (2026-07-02)


### Features

* support live media embed links ([c688f5a](https://github.com/nexow-ai/nexow/commit/c688f5afd12ede00b7d0c0fa7ff5fae0c8a64f38))

# [0.4.0-dev.1](https://github.com/nexow-ai/nexow/compare/v0.3.6...v0.4.0-dev.1) (2026-07-02)


### Bug Fixes

* **build:** harden Cloudflare Workers bundle for wrangler deploy ([0110331](https://github.com/nexow-ai/nexow/commit/01103317d61ea9fe3a51e8ea1e44f29cc7569831))
* **build:** include .mjs chunks in wrangler module upload ([dc68883](https://github.com/nexow-ai/nexow/commit/dc688837fd7c1819486081d417370ff4ee3aeb86))
* type ib gateway fetch options ([4a285d5](https://github.com/nexow-ai/nexow/commit/4a285d5c550b8870a7c55b7be5fe846bfeb2da75))


### Features

* add widget media embeds ([ec8ef71](https://github.com/nexow-ai/nexow/commit/ec8ef7162ca6d293d6b769e736ab624535a8e9aa))

## [0.3.6](https://github.com/nexow-ai/nexow/compare/v0.3.5...v0.3.6) (2026-07-02)


### Bug Fixes

* **build:** disable Nitro deployConfig override on Cloudflare CI ([da17cac](https://github.com/nexow-ai/nexow/commit/da17cac7bc3a48cbda9635b8e1a56165a076d110))

## [0.3.5](https://github.com/nexow-ai/nexow/compare/v0.3.4...v0.3.5) (2026-07-02)


### Bug Fixes

* **build:** clear .wrangler cache before Cloudflare build ([89281ac](https://github.com/nexow-ai/nexow/commit/89281acbd98235bcaf092847cfcbd0ff7109d6f4))

## [0.3.4](https://github.com/nexow-ai/nexow/compare/v0.3.3...v0.3.4) (2026-07-02)


### Bug Fixes

* **build:** run nuxt cleanup before production build ([a65c8a2](https://github.com/nexow-ai/nexow/commit/a65c8a224fb5a9e2b918e60adff0a6d1d1151233))

## [0.3.3](https://github.com/nexow-ai/nexow/compare/v0.3.2...v0.3.3) (2026-07-02)


### Bug Fixes

* **build:** use cloudflare_module preset for Nuxt build ([10e368e](https://github.com/nexow-ai/nexow/commit/10e368e7dfb4fa5dfb93d4fb83fdc774f805cc05))

## [0.3.2](https://github.com/nexow-ai/nexow/compare/v0.3.1...v0.3.2) (2026-07-02)


### Bug Fixes

* **build:** configure Cloudflare Workers preset and wrangler ([94e4a2c](https://github.com/nexow-ai/nexow/commit/94e4a2cf4b78d263c97f0b164b22e8abd6fdaf38))
* **ci:** prevent release loop without blocking Cloudflare deploys ([6dadf12](https://github.com/nexow-ai/nexow/commit/6dadf12dcb502bfdf21310a4ab83cdb937c14a13))

## [0.3.1](https://github.com/nexow-ai/nexow/compare/v0.3.0...v0.3.1) (2026-07-02)


### Bug Fixes

* **build:** stub pg-native for Cloudflare Pages bundle ([99e2534](https://github.com/nexow-ai/nexow/commit/99e253461c6c1809432621ec61f5fc88488ee235))

# [0.3.0](https://github.com/nexow-ai/nexow/compare/v0.2.0...v0.3.0) (2026-07-02)


### Bug Fixes

* **connectors:** align venue card badges and pluralize connection count ([2491f86](https://github.com/nexow-ai/nexow/commit/2491f8699a8e7699209a37bced02e4cd97737854))
* **connectors:** apply white logo tile only for contain fit ([735f880](https://github.com/nexow-ai/nexow/commit/735f880826ceb22b51bf343643dcc02c9c9718fa))
* **connectors:** prioritize capability traits on venue cards ([66d268c](https://github.com/nexow-ai/nexow/commit/66d268c5757d61bf01a36491f444b27ddfaff45a))
* **connectors:** replace Alpha Vantage icon with jpg asset ([dd49162](https://github.com/nexow-ai/nexow/commit/dd49162698a18410a85761ee03c6ca18aacb9c78))
* **header:** tighten responsive header chrome spacing ([6c6f55b](https://github.com/nexow-ai/nexow/commit/6c6f55b8a7f388cc39d6182a17a29d70e2e11bd5))
* **links:** guard against concurrent link generation ([24f7c55](https://github.com/nexow-ai/nexow/commit/24f7c552f54aa3137dd88d74e2a3be3e22f5203e))
* **links:** use real clock fallback in widget bus echo cancellation ([acf4084](https://github.com/nexow-ai/nexow/commit/acf40848e039249c1cc9eb7ef9c6a0f5de381412))
* **settings:** validate appearance enums with own-property check ([b2b594a](https://github.com/nexow-ai/nexow/commit/b2b594a57289919ea74f6ebace301e51fc07a8d3))
* **shortcuts:** ignore keydown events during IME composition ([9506c37](https://github.com/nexow-ai/nexow/commit/9506c3740d373ba21288d4eb20b3fcfc25032723))
* **shortcuts:** suppress canvas shortcuts when overlay panels are open ([de4a6e4](https://github.com/nexow-ai/nexow/commit/de4a6e4137866694dc8c7172d3c45319ac86bc7a))
* **ui:** clamp widget context menu inside the viewport ([4fb96cd](https://github.com/nexow-ai/nexow/commit/4fb96cd827f09181ef1fc265fc75f0c40d1fd8b2))
* **ui:** shift context menu to stay on-screen at cursor ([235e25c](https://github.com/nexow-ai/nexow/commit/235e25cbf99555e1055347e92d1bc3ee32d69932))
* update missed import paths after module split ([f13d092](https://github.com/nexow-ai/nexow/commit/f13d09281ceab766e0f40be2a5f4434737e9b8fe))
* **widgets:** await in-flight recycle before undo restore ([578fd69](https://github.com/nexow-ai/nexow/commit/578fd692ac18c3f30355ae32cc07f1af73ad1b06))
* **widgets:** capture pointer during widget drag and resize ([db43530](https://github.com/nexow-ai/nexow/commit/db43530f3a0ffb16789b7c6caeba30386c10c1b4))
* **widgets:** guard against concurrent widget generation ([5d1c785](https://github.com/nexow-ai/nexow/commit/5d1c785506538e25c16c3c914dcb2a3ddb6e1e85))
* **widgets:** list download image before zoom in context menu ([722d7f0](https://github.com/nexow-ai/nexow/commit/722d7f0c44e1de9c3e1623bf8441bfc765c80d94))
* **widgets:** reply with error for unknown bridge data methods ([51a88bb](https://github.com/nexow-ai/nexow/commit/51a88bbd9b3ed540ac22bf5f131079837f2fe207))
* **widgets:** use persistent background on connections popover rows ([b75a7ba](https://github.com/nexow-ai/nexow/commit/b75a7ba8d3d7e41b691d3516de1fd8d7d6df3616))


### Features

* **codegen:** add stop button to cancel in-flight widget and link generation ([dcda8b0](https://github.com/nexow-ai/nexow/commit/dcda8b0c7fabf825932bc095c43a68b331865551))
* **connectors/coinbase:** stream live market data via public WebSocket ([4076fa7](https://github.com/nexow-ai/nexow/commit/4076fa789912f780b1d6265bdc149cc10dc2fea4))
* **connectors/ib:** add bracket orders and market fill polling ([61a1731](https://github.com/nexow-ai/nexow/commit/61a17317b5c62f6118c7c4d50cd9d7c5ce68cea5))
* **connectors/intrinio:** add Intrinio market data connector ([dbf6652](https://github.com/nexow-ai/nexow/commit/dbf665264ce7c055bfc8be76f1513b4472d58963))
* **connectors:** add Alpaca banner assets and native venue logos ([9425e80](https://github.com/nexow-ai/nexow/commit/9425e80d3fc6137df9b7c23a395858cf158c3796))
* **connectors:** add animated border for connected venue cards ([07c6a8c](https://github.com/nexow-ai/nexow/commit/07c6a8c273ff8136db24ddade602ac3830165db5))
* **connectors:** add banner logos, logoFit, and outbound links to venue catalog ([d919ce1](https://github.com/nexow-ai/nexow/commit/d919ce1dc463f2f6b6c0ab36572f49ab14f3ccf8))
* **connectors:** add BitMEX, Coinbase, FXCM, and Interactive Brokers ([c0301d1](https://github.com/nexow-ai/nexow/commit/c0301d1dcc8bc03ccff76fcb6708725cc7020ba0))
* **connectors:** add ClickHouse, PostgreSQL and Trading Economics adapters ([fe2584c](https://github.com/nexow-ai/nexow/commit/fe2584ceff555c0969ce826a20655e15bdec9bf9))
* **connectors:** add connected-only catalog filter ([cc8311f](https://github.com/nexow-ai/nexow/commit/cc8311fa67373a5759b0ce024d8ca6e471851aed))
* **connectors:** add facet hints and styled chips on venue detail ([cf6f6d4](https://github.com/nexow-ai/nexow/commit/cf6f6d44275ac0ee43dcce6342afee1571fdb06d))
* **connectors:** add facet tooltips to connections catalog filters ([b978935](https://github.com/nexow-ai/nexow/commit/b9789353e9a7d82b4bd9deb42a83924740b7764c))
* **connectors:** add IQFeed brand assets and refine capability facets ([365a8ac](https://github.com/nexow-ai/nexow/commit/365a8ac8222e4817a05883654f8ca5e7cc574db2))
* **connectors:** add Kalshi prediction-market adapter (unregistered) ([70385b5](https://github.com/nexow-ai/nexow/commit/70385b5f3da2f0776362144bb0e9448945543c7d))
* **connectors:** add Kraken Futures market data and trading support ([2dc7c8a](https://github.com/nexow-ai/nexow/commit/2dc7c8aedcfa5e4a59b0e0de0927f0497c64093e))
* **connectors:** add LMAX Account API trading support ([1385bd9](https://github.com/nexow-ai/nexow/commit/1385bd9f1f6b8df53654512bd1c4748a99c56c03))
* **connectors:** add LMAX, Kraken, Deribit and IQFeed provider adapters ([5eb4a19](https://github.com/nexow-ai/nexow/commit/5eb4a19ba9af588e60a4e28c6d0ee6f8fadeb93e))
* **connectors:** add Polymarket adapter and promote Kalshi in catalog ([848fedc](https://github.com/nexow-ai/nexow/commit/848fedcd3f3355ec3ef2762c87294497d3f6d4c0))
* **connectors:** add Qdrant vector database adapter ([84b6cd4](https://github.com/nexow-ai/nexow/commit/84b6cd4bb8459f4ed69912b9ce68a9714fa92ff4))
* **connectors:** add read-only SQL query contract for database widgets ([1ca59c0](https://github.com/nexow-ai/nexow/commit/1ca59c072f007200158302469637a93615c3ce8a))
* **connectors:** add TradeStation, Rithmic and Polygon.io adapters ([9a605b0](https://github.com/nexow-ai/nexow/commit/9a605b0769b72aaac85164eca1626bc2d3df315d))
* **connectors:** add vector database contract for widget bridge ([72d0cda](https://github.com/nexow-ai/nexow/commit/72d0cda18312c8e68dfe6eb1c9e6139ce033f29a))
* **connectors:** add website links and folder-based venue brand assets ([e3e9ceb](https://github.com/nexow-ai/nexow/commit/e3e9cebdaba9ad61c7e2e3661900e6f3f024e459))
* **connectors:** animate catalog list and venue detail transitions ([d83f45b](https://github.com/nexow-ai/nexow/commit/d83f45b1712ad8100efe79acceeb2669eb4df4d8))
* **connectors:** block FXCM browser-direct toggle with explanation ([7536f26](https://github.com/nexow-ai/nexow/commit/7536f266219107e680f5fe6fa07a9700c85ce7ed))
* **connectors:** color-code catalog facets and enrich venue card tooltips ([30a4141](https://github.com/nexow-ai/nexow/commit/30a4141b7082bf263b1acd9daa1d56d5e01f35f4))
* **connectors:** expand direct-connect blocked and local venue UI ([cfb68e0](https://github.com/nexow-ai/nexow/commit/cfb68e06a42ff8e77240acdd88d591d1df7cb1a5))
* **connectors:** expand venue catalog with 28 new providers ([4a82935](https://github.com/nexow-ai/nexow/commit/4a829356e31ecbe449329969e08c20a1cb0f8b4f))
* **connectors:** explain BitMEX partial browser-direct routing ([8d617d9](https://github.com/nexow-ai/nexow/commit/8d617d9876eeb88eb2e61fb530642161f21dca2d))
* **connectors:** extend Kraken catalog for dual spot and Futures credentials ([cdf0b68](https://github.com/nexow-ai/nexow/commit/cdf0b683d85c857f159f77bb1a2fbc8443f72fcd))
* **connectors:** finish folder-based venue logo migration ([2a2c310](https://github.com/nexow-ai/nexow/commit/2a2c3109a4c09aa193c92192a7485d7d2b3b2f55))
* **connectors:** improve direct-connect UI for local and partly-direct venues ([990f807](https://github.com/nexow-ai/nexow/commit/990f80729be6999d643f950f98830c6d260fbb90))
* **connectors:** migrate more venue logos and support webp assets ([6c55b91](https://github.com/nexow-ai/nexow/commit/6c55b91936c323c19ce2cc2a92c4101c892c1dbe))
* **connectors:** promote database venues and Trading Economics in catalog ([38daa3c](https://github.com/nexow-ai/nexow/commit/38daa3c42825f9c0f1d678178076a649e1865836))
* **connectors:** promote LMAX, Kraken, Deribit and IQFeed in venue catalog ([b2d128d](https://github.com/nexow-ai/nexow/commit/b2d128d2abe4fc01484e31c962b870abada6c7f0))
* **connectors:** promote Qdrant to available in venue catalog ([6009e02](https://github.com/nexow-ai/nexow/commit/6009e023b6b110d9689ed35ea567718bce27a700))
* **connectors:** refine catalog filters and venue badges ([ea659d9](https://github.com/nexow-ai/nexow/commit/ea659d9336c8ecf206c03251d374f7fc485a069e))
* **connectors:** refine venue detail header layout ([40413c4](https://github.com/nexow-ai/nexow/commit/40413c4c85fa7d0d5193edb3c95c6ff711d79447))
* **connectors:** replace facet tooltips with hover popover hints ([1d8490e](https://github.com/nexow-ai/nexow/commit/1d8490e0ecb01aaf00ec234c03b7cfc3ed3f0ce1))
* **connectors:** show BETA badge on untested available venues ([711b95d](https://github.com/nexow-ai/nexow/commit/711b95da0f4623f22dfa027fbffede1a024b2474))
* **connectors:** show blocked direct-connect toggle for proxy-only venues ([14f3fdb](https://github.com/nexow-ai/nexow/commit/14f3fdb5ea6bb4dacde9fb348857faee1d61273b))
* **connectors:** show matching venue counts on catalog facet hints ([182f85f](https://github.com/nexow-ai/nexow/commit/182f85f4a8b2f7b5bec50f8b9c7c8ef6634af21b))
* **connectors:** stream IQFeed interval bars over SSE ([542ee9d](https://github.com/nexow-ai/nexow/commit/542ee9dd1d40fdd63c7848b10fa27c2e38fda97c))
* **connectors:** update direct-connect routing for LMAX, TradeStation and Polygon ([86fbcc4](https://github.com/nexow-ai/nexow/commit/86fbcc4db907e581a4027ed58b678854d82c2efe))
* **header:** add responsive chrome with overflow screen tabs ([cefabd0](https://github.com/nexow-ai/nexow/commit/cefabd080ffe5f841b5c8b905e68f1f098acddd7))
* **library:** add icons to library panel tabs ([a8cd7bd](https://github.com/nexow-ai/nexow/commit/a8cd7bd9be3609cec22369257d0f03fe10d742ab))
* **pwa:** add installable PWA support with @vite-pwa/nuxt ([aefc1df](https://github.com/nexow-ai/nexow/commit/aefc1df3e56847828c275b7cebdc2c819077c8cb))
* **settings:** add PWA install section to General tab ([be9f622](https://github.com/nexow-ai/nexow/commit/be9f622da1421c090e84bf29363fedfb4700f5c7))
* **ui-chrome:** persist sidebar panel state across reloads ([225b957](https://github.com/nexow-ai/nexow/commit/225b957236f2fc567131fc9b5b4e4f236ded246c))
* **widgets:** add connections popover to widget header ([a0ed308](https://github.com/nexow-ai/nexow/commit/a0ed3089d02b20be1bef3cf7cbeff4401871c4f6))
* **widgets:** add download image for widgets and groups ([2ae6ab6](https://github.com/nexow-ai/nexow/commit/2ae6ab6b11b3a95a94470b24f98bd70be3a5be3f))
* **widgets:** extend connections popover to widget groups ([de8597f](https://github.com/nexow-ai/nexow/commit/de8597f087717aabddf51ef5f9e99bca821e5f89))
* **workspaces:** add vertical overflow to the workspace rail ([a2aae60](https://github.com/nexow-ai/nexow/commit/a2aae606fbbc0152aa2e0e68a8a3939def143b0e))

# [0.2.0](https://github.com/nexow-ai/nexow/compare/v0.1.0...v0.2.0) (2026-06-29)


### Bug Fixes

* **client:** clear ephemeral state when widgets and links are removed ([d933476](https://github.com/nexow-ai/nexow/commit/d9334764fa4398fa1a8c8722c529f1757028f81d))
* **client:** debounce dashboard persistence and surface storage failures ([d8a5024](https://github.com/nexow-ai/nexow/commit/d8a5024bcda9d8b13db3201a5ffb45504a44e9bb))
* **client:** harden IndexedDB lifecycle across tabs ([7902ea9](https://github.com/nexow-ai/nexow/commit/7902ea9d5486bf0aba0a85af219f8a95e8c17df1))
* **client:** reconnect Binance websocket on disconnect ([1452d35](https://github.com/nexow-ai/nexow/commit/1452d35446af6355890770d0338ab287aef4eb8f))
* **codegen:** lint for render export and guard contract/runtime drift ([73cce4e](https://github.com/nexow-ai/nexow/commit/73cce4e16429a29270b5b0eb351022be090869fb))
* **connectors:** trim API keys at persistence boundary ([89b6a37](https://github.com/nexow-ai/nexow/commit/89b6a37ac744c788f6fc8ec125e473d8b6e1379b))
* **providers:** drop invalid candles and stop hammering on fatal poll errors ([95c6ccb](https://github.com/nexow-ai/nexow/commit/95c6ccbd1d797d6a57c747e870b84ce5ef87d676))
* **server:** disable platform codegen unless explicitly enabled ([6cc7449](https://github.com/nexow-ai/nexow/commit/6cc7449377af7e3227427fcca86ae43caef38eda))
* **server:** harden guard middleware against bypass and budget sharing ([a7cb63b](https://github.com/nexow-ai/nexow/commit/a7cb63be91dfbf4719f53e29073d63684db95b73))
* **settings:** show app version separately in bug report UI ([0110b59](https://github.com/nexow-ai/nexow/commit/0110b59b027af829b708e603aaa6c59105339469))
* **shortcuts:** polish settings panel reset controls ([bc2a00d](https://github.com/nexow-ai/nexow/commit/bc2a00d90b2fc1f0c0cb53caecc618d0de28255e))
* **ui:** size confirm modal action icon consistently ([15d5ce6](https://github.com/nexow-ai/nexow/commit/15d5ce66e93cf13c910e3110162332be42ecc8d4))
* **vite:** add @anthropic-ai/sdk to optimizeDeps ([ae81aa5](https://github.com/nexow-ai/nexow/commit/ae81aa50ad85685a6c5b1d317fc706390dc4f11e))
* **widgets:** tighten sandbox CSP and stabilize iframe keys ([1b8f1cf](https://github.com/nexow-ai/nexow/commit/1b8f1cfc2555694ae8d10393b27f6c806d4e5926))
* **widgets:** validate bridge messages and surface subscription errors ([abe3c01](https://github.com/nexow-ai/nexow/commit/abe3c0130ccf48a70321bb24d988834473867e35))
* **workspaces:** unify persisted state and add rail auto-hide ([afbd909](https://github.com/nexow-ai/nexow/commit/afbd909a95853dfab39af51a3e75cae62f77fc2f))


### Features

* **ai:** add IndexedDB API key storage and private mode ([a69d257](https://github.com/nexow-ai/nexow/commit/a69d2576a9b85644f0cdf19c096fd9e2b72451ec))
* **ai:** unify codegen streaming for platform and private modes ([e043b9b](https://github.com/nexow-ai/nexow/commit/e043b9b02bf925c13ad7bafa83fd9eb406c3b95e))
* **appearance:** add ColorPopover and polish settings UI ([219d225](https://github.com/nexow-ai/nexow/commit/219d2253a4a343ed139a18c8f1ffcfad36876d5c))
* **appearance:** add saved themes and import/export workflow ([0464e7b](https://github.com/nexow-ai/nexow/commit/0464e7bccdd98b2e8590546da2837f1bcb8be94c))
* **appearance:** add text colors, custom neutrals, logo, and fonts ([f69269c](https://github.com/nexow-ai/nexow/commit/f69269c1054ff5bf83e57eeabd67c67e32904522))
* **appearance:** add theme engine, presets, and settings UI ([a52dc34](https://github.com/nexow-ai/nexow/commit/a52dc340a601a483f36c6a06cb477f6b5c076a37))
* **appearance:** integrate theme settings across app and widgets ([0b4a28e](https://github.com/nexow-ai/nexow/commit/0b4a28eadf0b4927840247e90afd34c7401dfb48))
* **appearance:** sanitize theme prefs and derive light neutral background ([7a1b4cf](https://github.com/nexow-ai/nexow/commit/7a1b4cfb968c4b384ddc8251179860a98765b9e0))
* **client:** default to private BYOK mode and guide keyless users ([7ebdba4](https://github.com/nexow-ai/nexow/commit/7ebdba46c1c84dfdaa04e48284b7141eff9c0382))
* **client:** surface storage failures via notification channel ([50b312a](https://github.com/nexow-ai/nexow/commit/50b312a3fc5421cc1d6a0a98b850f2cbca139e60))
* **codegen:** add widget tool loop for on-demand doc retrieval ([a5e25b2](https://github.com/nexow-ai/nexow/commit/a5e25b2ab852f1e10b19a99e9766a7a74251caea))
* **codegen:** centralize token cap, thinking config and prompt caching ([7f5a6c6](https://github.com/nexow-ai/nexow/commit/7f5a6c6190209c4a871978f68161d05ae8517a09))
* **codegen:** expose connection docs as Nitro server assets ([5d9690d](https://github.com/nexow-ai/nexow/commit/5d9690dbd917e5830c0dac7f14c3a78c5f0cffd3))
* **codegen:** lint-then-repair pass for hallucinated provider ids ([41c98ca](https://github.com/nexow-ai/nexow/commit/41c98caa691f1975b8fc3640fa97ff56adaecfe9))
* **codegen:** structured provider capability cards for generation prompt ([3d365a9](https://github.com/nexow-ai/nexow/commit/3d365a93b5e504bfaab9c81bc22b92e6677c37b0))
* **codegen:** validate bodies, honor model choice, and abort abandoned streams ([342609b](https://github.com/nexow-ai/nexow/commit/342609b0522e75d1adb7ee0eabc943d3011151b0))
* **codegen:** wire get_venue_doc tool into generation pipeline ([50b09ad](https://github.com/nexow-ai/nexow/commit/50b09ad9668d3281ce7f590853a6479032bd7792))
* **connections:** add capability facet and update catalog UI ([c1a3225](https://github.com/nexow-ai/nexow/commit/c1a32258703346b1523dff97ebb4b1e2dfbe2954))
* **connections:** add venue logos ([c8049ee](https://github.com/nexow-ai/nexow/commit/c8049eed01d0e5c43149c7d313ff23ab1a84f4e0))
* **connections:** enrich venue catalog with status, scope and auth metadata ([1cd9cb9](https://github.com/nexow-ai/nexow/commit/1cd9cb90b9fef48f99867c2d0b098a3eed93a047))
* **connections:** multi-account connection model with catalog UI ([3ef67cf](https://github.com/nexow-ai/nexow/commit/3ef67cf56eccdc434900e213a8695cc4ceb99ca2))
* **connections:** multi-account model with sub-account discovery ([4f4b362](https://github.com/nexow-ai/nexow/commit/4f4b3628f3724a025bf3dc04304c474a31938684))
* **connectors:** add Alpaca broker proxy and promote to available ([82a1ab9](https://github.com/nexow-ai/nexow/commit/82a1ab924ce1d697184d95dff52daed3131725e9))
* **connectors:** add Alpha Vantage data provider ([3099c1d](https://github.com/nexow-ai/nexow/commit/3099c1d895cad22b59b2f8030ece666b6060071d))
* **connectors:** add Binance trading adapter with spot and USD-M futures ([137d49f](https://github.com/nexow-ai/nexow/commit/137d49f9272628f3ab524bd93670029768902b0d))
* **connectors:** add browser-direct toggle to venue detail UI ([3357d84](https://github.com/nexow-ai/nexow/commit/3357d84547924f95e095a3e08c94c4490f768988))
* **connectors:** flag-gated browser-direct transport for venues ([9e8b8e8](https://github.com/nexow-ai/nexow/commit/9e8b8e809faa49ebe7b909d7563a229509d6778c))
* **context-menu:** add overlay menu component and shared state composables ([a4df6d8](https://github.com/nexow-ai/nexow/commit/a4df6d8932b5a21591c9d5826eaf3eb6d0063937))
* **dashboard:** add undo/redo with gesture coalescing ([0fd043d](https://github.com/nexow-ai/nexow/commit/0fd043d5d8de9173528c1cf3d24d357af61e54a0))
* **dashboard:** cascade dashboard lock and auto-title Group/Join ([0913bc0](https://github.com/nexow-ai/nexow/commit/0913bc057e41e0496b0aee0aba96a114da930fc6))
* **dashboard:** integrate links, undo, focus, and shortcuts on canvas ([f84b0e0](https://github.com/nexow-ai/nexow/commit/f84b0e0c6617d3215296067a9e5e2586526c5e35))
* **dashboard:** restore deleted widget data on undo via recycle bin ([b764033](https://github.com/nexow-ai/nexow/commit/b764033394e4b97b3d0b52f6c9671124ce8c6076))
* **groups:** add widget groups with join, tabs, and mosaic layouts ([68f360f](https://github.com/nexow-ai/nexow/commit/68f360f93ccc6bb91e7cfbce7e178905f4f825cf))
* **header:** add auto-hide toggle with top-edge reveal ([a39f234](https://github.com/nexow-ai/nexow/commit/a39f2347c3e41cb470f932c50c457f618e172fbb))
* **header:** add configurable toolbar with undo, lock, and clean ([426b1ee](https://github.com/nexow-ai/nexow/commit/426b1ee7849199cb9bcc24f77fa4dfdd6db75867))
* **i18n:** add @nuxtjs/i18n with English and Spanish locales ([3b62a13](https://github.com/nexow-ai/nexow/commit/3b62a13fa7f50d6fe72ac8d2537ad744f6030104))
* **i18n:** add locale strings for widgets, appearance, and panels ([6f4d01a](https://github.com/nexow-ai/nexow/commit/6f4d01a332321b509521b5144a1fbfd6d87a2e6c))
* **i18n:** add workspace icon and toolbar sidebar translations ([1c4402e](https://github.com/nexow-ai/nexow/commit/1c4402eae80e28ddf78b18b2bd94612022654585))
* **i18n:** add workspace, header, zoom and catalog translations ([b1afb7e](https://github.com/nexow-ai/nexow/commit/b1afb7ef1fd0d29afe6fa0139fefcea4c3d0620a))
* **i18n:** adopt translations across app components ([63d2816](https://github.com/nexow-ai/nexow/commit/63d2816d8af2a08ca1419b94d74fc70706555115))
* **links:** add link persistence, routing, codegen, and editor tab ([7941e80](https://github.com/nexow-ai/nexow/commit/7941e8081675ad05449f993b30ec10a1685e32bb))
* **links:** add runtime logs panel for link debugging ([b7ebd0f](https://github.com/nexow-ai/nexow/commit/b7ebd0f0d3666bbad65c72e9557350aca1bc435c))
* **panels:** add account and community placeholder panels ([427a760](https://github.com/nexow-ai/nexow/commit/427a7603a8788e2244e1a0292a3bd174d45ee1bc))
* **server:** add community bug report endpoint with log persistence ([da831d6](https://github.com/nexow-ai/nexow/commit/da831d6f1eaa21b84eb96efec911ab4e74be0447))
* **server:** add rate limiting and request guards for API routes ([049e2f9](https://github.com/nexow-ai/nexow/commit/049e2f9354f9001006bc94f71c98db5f8544f794))
* **settings:** add backup and restore for local browser state ([da4f4ec](https://github.com/nexow-ai/nexow/commit/da4f4ec40d321c8992220a822f6732e55c58eb37))
* **settings:** add configurable codegen model selector ([980a0bb](https://github.com/nexow-ai/nexow/commit/980a0bb5133f3d74da62e293b90ec7c72ac681cb))
* **settings:** add general tab for language and AI provider ([aa6d059](https://github.com/nexow-ai/nexow/commit/aa6d05983ffc6b38d7c3a37c7fead9007a485892))
* **settings:** add version footer and GitHub bug report modal ([4da2d31](https://github.com/nexow-ai/nexow/commit/4da2d313b2ee63373b82b922be4fffab19bc3045))
* **settings:** confirm before resetting appearance or shortcuts ([b105c7c](https://github.com/nexow-ai/nexow/commit/b105c7c455a1f671a5cb88e021ff72428e01c6b3))
* **settings:** submit bug reports to the community API ([75826dd](https://github.com/nexow-ai/nexow/commit/75826dd2894f1a1405e2255e37dfbdfe00ce46dd))
* **shortcuts:** add keyboard shortcuts, widget focus, and settings panel ([bd8e1b9](https://github.com/nexow-ai/nexow/commit/bd8e1b9b60fbe33158174b83ceac2e63424cd908))
* **ui:** add 3xs button size for inline controls ([a21e379](https://github.com/nexow-ai/nexow/commit/a21e37952810d96999a9ee770021505e9d6672ed))
* **ui:** add checkbox items to context menu ([5324625](https://github.com/nexow-ai/nexow/commit/532462582e5f1e5e73a44fa2c33c62898b201a71))
* **ui:** wire side panels, shortcuts, and i18n across shell ([b5f44a7](https://github.com/nexow-ai/nexow/commit/b5f44a744c7ffe42e3b5ac046d4565cd79a8d93d))
* **widget:** add content zoom controls ([767187d](https://github.com/nexow-ai/nexow/commit/767187dbc884adb37558d856a2921b4b675f54f1))
* **widget:** add emit/on inter-widget event bus to sandbox ([2bfb5cf](https://github.com/nexow-ai/nexow/commit/2bfb5cf4c68204657dd5823a0f7e7c221ad61e88))
* **widget:** add persisted runtime state via ctx.setState ([537e307](https://github.com/nexow-ai/nexow/commit/537e307ce6b7cd3bd455b49e188d07353f97436e))
* **widget:** shared generation state survives prompt panel unmount ([f3fa0c9](https://github.com/nexow-ai/nexow/commit/f3fa0c94388d072436c5bb927e48bf8ba575cecf))
* **workspaces:** add workspace layer with vertical switching ([4da70b6](https://github.com/nexow-ai/nexow/commit/4da70b68cc98871581a8f791d4a0942c6c67b184))
* **workspaces:** implement rail auto-hide with left-edge reveal ([dd2110f](https://github.com/nexow-ai/nexow/commit/dd2110f485552ecc92357fde4f1556ca55cf7fc6))
* **workspaces:** wire rail auto-hide template with spacer and trigger strip ([08934d0](https://github.com/nexow-ai/nexow/commit/08934d0ebf1bf50a48c7836d14dcaa0b45d06ad6))


### Performance Improvements

* **codegen:** scope venue briefs to prompt-relevant venues ([a374f41](https://github.com/nexow-ai/nexow/commit/a374f416f21b70f34953da2d30a81140404d0e02))
* **dashboard:** virtualize off-screen workspaces and throttle resize ([bd59756](https://github.com/nexow-ai/nexow/commit/bd597562fea39ad01eb8f6e998657b2c21b2f664))
* **widget:** debounce theme recolor iframe rebuilds ([96223e4](https://github.com/nexow-ai/nexow/commit/96223e4f2d5b98d49fdd478ba0d28df4dc7e34b5))
* **widgets:** centralize iframe messaging and push live theme updates ([e1aa390](https://github.com/nexow-ai/nexow/commit/e1aa390998465e358ebbf4edbccd0cece983799f))

# [0.2.0-dev.1](https://github.com/nexow-ai/nexow/compare/v0.1.0...v0.2.0-dev.1) (2026-06-29)


### Bug Fixes

* **client:** clear ephemeral state when widgets and links are removed ([d933476](https://github.com/nexow-ai/nexow/commit/d9334764fa4398fa1a8c8722c529f1757028f81d))
* **client:** debounce dashboard persistence and surface storage failures ([d8a5024](https://github.com/nexow-ai/nexow/commit/d8a5024bcda9d8b13db3201a5ffb45504a44e9bb))
* **client:** harden IndexedDB lifecycle across tabs ([7902ea9](https://github.com/nexow-ai/nexow/commit/7902ea9d5486bf0aba0a85af219f8a95e8c17df1))
* **client:** reconnect Binance websocket on disconnect ([1452d35](https://github.com/nexow-ai/nexow/commit/1452d35446af6355890770d0338ab287aef4eb8f))
* **codegen:** lint for render export and guard contract/runtime drift ([73cce4e](https://github.com/nexow-ai/nexow/commit/73cce4e16429a29270b5b0eb351022be090869fb))
* **connectors:** trim API keys at persistence boundary ([89b6a37](https://github.com/nexow-ai/nexow/commit/89b6a37ac744c788f6fc8ec125e473d8b6e1379b))
* **providers:** drop invalid candles and stop hammering on fatal poll errors ([95c6ccb](https://github.com/nexow-ai/nexow/commit/95c6ccbd1d797d6a57c747e870b84ce5ef87d676))
* **server:** disable platform codegen unless explicitly enabled ([6cc7449](https://github.com/nexow-ai/nexow/commit/6cc7449377af7e3227427fcca86ae43caef38eda))
* **server:** harden guard middleware against bypass and budget sharing ([a7cb63b](https://github.com/nexow-ai/nexow/commit/a7cb63be91dfbf4719f53e29073d63684db95b73))
* **settings:** show app version separately in bug report UI ([0110b59](https://github.com/nexow-ai/nexow/commit/0110b59b027af829b708e603aaa6c59105339469))
* **shortcuts:** polish settings panel reset controls ([bc2a00d](https://github.com/nexow-ai/nexow/commit/bc2a00d90b2fc1f0c0cb53caecc618d0de28255e))
* **ui:** size confirm modal action icon consistently ([15d5ce6](https://github.com/nexow-ai/nexow/commit/15d5ce66e93cf13c910e3110162332be42ecc8d4))
* **vite:** add @anthropic-ai/sdk to optimizeDeps ([ae81aa5](https://github.com/nexow-ai/nexow/commit/ae81aa50ad85685a6c5b1d317fc706390dc4f11e))
* **widgets:** tighten sandbox CSP and stabilize iframe keys ([1b8f1cf](https://github.com/nexow-ai/nexow/commit/1b8f1cfc2555694ae8d10393b27f6c806d4e5926))
* **widgets:** validate bridge messages and surface subscription errors ([abe3c01](https://github.com/nexow-ai/nexow/commit/abe3c0130ccf48a70321bb24d988834473867e35))
* **workspaces:** unify persisted state and add rail auto-hide ([afbd909](https://github.com/nexow-ai/nexow/commit/afbd909a95853dfab39af51a3e75cae62f77fc2f))


### Features

* **ai:** add IndexedDB API key storage and private mode ([a69d257](https://github.com/nexow-ai/nexow/commit/a69d2576a9b85644f0cdf19c096fd9e2b72451ec))
* **ai:** unify codegen streaming for platform and private modes ([e043b9b](https://github.com/nexow-ai/nexow/commit/e043b9b02bf925c13ad7bafa83fd9eb406c3b95e))
* **appearance:** add ColorPopover and polish settings UI ([219d225](https://github.com/nexow-ai/nexow/commit/219d2253a4a343ed139a18c8f1ffcfad36876d5c))
* **appearance:** add saved themes and import/export workflow ([0464e7b](https://github.com/nexow-ai/nexow/commit/0464e7bccdd98b2e8590546da2837f1bcb8be94c))
* **appearance:** add text colors, custom neutrals, logo, and fonts ([f69269c](https://github.com/nexow-ai/nexow/commit/f69269c1054ff5bf83e57eeabd67c67e32904522))
* **appearance:** add theme engine, presets, and settings UI ([a52dc34](https://github.com/nexow-ai/nexow/commit/a52dc340a601a483f36c6a06cb477f6b5c076a37))
* **appearance:** integrate theme settings across app and widgets ([0b4a28e](https://github.com/nexow-ai/nexow/commit/0b4a28eadf0b4927840247e90afd34c7401dfb48))
* **appearance:** sanitize theme prefs and derive light neutral background ([7a1b4cf](https://github.com/nexow-ai/nexow/commit/7a1b4cfb968c4b384ddc8251179860a98765b9e0))
* **client:** default to private BYOK mode and guide keyless users ([7ebdba4](https://github.com/nexow-ai/nexow/commit/7ebdba46c1c84dfdaa04e48284b7141eff9c0382))
* **client:** surface storage failures via notification channel ([50b312a](https://github.com/nexow-ai/nexow/commit/50b312a3fc5421cc1d6a0a98b850f2cbca139e60))
* **codegen:** add widget tool loop for on-demand doc retrieval ([a5e25b2](https://github.com/nexow-ai/nexow/commit/a5e25b2ab852f1e10b19a99e9766a7a74251caea))
* **codegen:** centralize token cap, thinking config and prompt caching ([7f5a6c6](https://github.com/nexow-ai/nexow/commit/7f5a6c6190209c4a871978f68161d05ae8517a09))
* **codegen:** expose connection docs as Nitro server assets ([5d9690d](https://github.com/nexow-ai/nexow/commit/5d9690dbd917e5830c0dac7f14c3a78c5f0cffd3))
* **codegen:** lint-then-repair pass for hallucinated provider ids ([41c98ca](https://github.com/nexow-ai/nexow/commit/41c98caa691f1975b8fc3640fa97ff56adaecfe9))
* **codegen:** structured provider capability cards for generation prompt ([3d365a9](https://github.com/nexow-ai/nexow/commit/3d365a93b5e504bfaab9c81bc22b92e6677c37b0))
* **codegen:** validate bodies, honor model choice, and abort abandoned streams ([342609b](https://github.com/nexow-ai/nexow/commit/342609b0522e75d1adb7ee0eabc943d3011151b0))
* **codegen:** wire get_venue_doc tool into generation pipeline ([50b09ad](https://github.com/nexow-ai/nexow/commit/50b09ad9668d3281ce7f590853a6479032bd7792))
* **connections:** add capability facet and update catalog UI ([c1a3225](https://github.com/nexow-ai/nexow/commit/c1a32258703346b1523dff97ebb4b1e2dfbe2954))
* **connections:** add venue logos ([c8049ee](https://github.com/nexow-ai/nexow/commit/c8049eed01d0e5c43149c7d313ff23ab1a84f4e0))
* **connections:** enrich venue catalog with status, scope and auth metadata ([1cd9cb9](https://github.com/nexow-ai/nexow/commit/1cd9cb90b9fef48f99867c2d0b098a3eed93a047))
* **connections:** multi-account connection model with catalog UI ([3ef67cf](https://github.com/nexow-ai/nexow/commit/3ef67cf56eccdc434900e213a8695cc4ceb99ca2))
* **connections:** multi-account model with sub-account discovery ([4f4b362](https://github.com/nexow-ai/nexow/commit/4f4b3628f3724a025bf3dc04304c474a31938684))
* **connectors:** add Alpaca broker proxy and promote to available ([82a1ab9](https://github.com/nexow-ai/nexow/commit/82a1ab924ce1d697184d95dff52daed3131725e9))
* **connectors:** add Alpha Vantage data provider ([3099c1d](https://github.com/nexow-ai/nexow/commit/3099c1d895cad22b59b2f8030ece666b6060071d))
* **connectors:** add Binance trading adapter with spot and USD-M futures ([137d49f](https://github.com/nexow-ai/nexow/commit/137d49f9272628f3ab524bd93670029768902b0d))
* **connectors:** add browser-direct toggle to venue detail UI ([3357d84](https://github.com/nexow-ai/nexow/commit/3357d84547924f95e095a3e08c94c4490f768988))
* **connectors:** flag-gated browser-direct transport for venues ([9e8b8e8](https://github.com/nexow-ai/nexow/commit/9e8b8e809faa49ebe7b909d7563a229509d6778c))
* **context-menu:** add overlay menu component and shared state composables ([a4df6d8](https://github.com/nexow-ai/nexow/commit/a4df6d8932b5a21591c9d5826eaf3eb6d0063937))
* **dashboard:** add undo/redo with gesture coalescing ([0fd043d](https://github.com/nexow-ai/nexow/commit/0fd043d5d8de9173528c1cf3d24d357af61e54a0))
* **dashboard:** cascade dashboard lock and auto-title Group/Join ([0913bc0](https://github.com/nexow-ai/nexow/commit/0913bc057e41e0496b0aee0aba96a114da930fc6))
* **dashboard:** integrate links, undo, focus, and shortcuts on canvas ([f84b0e0](https://github.com/nexow-ai/nexow/commit/f84b0e0c6617d3215296067a9e5e2586526c5e35))
* **dashboard:** restore deleted widget data on undo via recycle bin ([b764033](https://github.com/nexow-ai/nexow/commit/b764033394e4b97b3d0b52f6c9671124ce8c6076))
* **groups:** add widget groups with join, tabs, and mosaic layouts ([68f360f](https://github.com/nexow-ai/nexow/commit/68f360f93ccc6bb91e7cfbce7e178905f4f825cf))
* **header:** add auto-hide toggle with top-edge reveal ([a39f234](https://github.com/nexow-ai/nexow/commit/a39f2347c3e41cb470f932c50c457f618e172fbb))
* **header:** add configurable toolbar with undo, lock, and clean ([426b1ee](https://github.com/nexow-ai/nexow/commit/426b1ee7849199cb9bcc24f77fa4dfdd6db75867))
* **i18n:** add @nuxtjs/i18n with English and Spanish locales ([3b62a13](https://github.com/nexow-ai/nexow/commit/3b62a13fa7f50d6fe72ac8d2537ad744f6030104))
* **i18n:** add locale strings for widgets, appearance, and panels ([6f4d01a](https://github.com/nexow-ai/nexow/commit/6f4d01a332321b509521b5144a1fbfd6d87a2e6c))
* **i18n:** add workspace icon and toolbar sidebar translations ([1c4402e](https://github.com/nexow-ai/nexow/commit/1c4402eae80e28ddf78b18b2bd94612022654585))
* **i18n:** add workspace, header, zoom and catalog translations ([b1afb7e](https://github.com/nexow-ai/nexow/commit/b1afb7ef1fd0d29afe6fa0139fefcea4c3d0620a))
* **i18n:** adopt translations across app components ([63d2816](https://github.com/nexow-ai/nexow/commit/63d2816d8af2a08ca1419b94d74fc70706555115))
* **links:** add link persistence, routing, codegen, and editor tab ([7941e80](https://github.com/nexow-ai/nexow/commit/7941e8081675ad05449f993b30ec10a1685e32bb))
* **links:** add runtime logs panel for link debugging ([b7ebd0f](https://github.com/nexow-ai/nexow/commit/b7ebd0f0d3666bbad65c72e9557350aca1bc435c))
* **panels:** add account and community placeholder panels ([427a760](https://github.com/nexow-ai/nexow/commit/427a7603a8788e2244e1a0292a3bd174d45ee1bc))
* **server:** add community bug report endpoint with log persistence ([da831d6](https://github.com/nexow-ai/nexow/commit/da831d6f1eaa21b84eb96efec911ab4e74be0447))
* **server:** add rate limiting and request guards for API routes ([049e2f9](https://github.com/nexow-ai/nexow/commit/049e2f9354f9001006bc94f71c98db5f8544f794))
* **settings:** add backup and restore for local browser state ([da4f4ec](https://github.com/nexow-ai/nexow/commit/da4f4ec40d321c8992220a822f6732e55c58eb37))
* **settings:** add configurable codegen model selector ([980a0bb](https://github.com/nexow-ai/nexow/commit/980a0bb5133f3d74da62e293b90ec7c72ac681cb))
* **settings:** add general tab for language and AI provider ([aa6d059](https://github.com/nexow-ai/nexow/commit/aa6d05983ffc6b38d7c3a37c7fead9007a485892))
* **settings:** add version footer and GitHub bug report modal ([4da2d31](https://github.com/nexow-ai/nexow/commit/4da2d313b2ee63373b82b922be4fffab19bc3045))
* **settings:** confirm before resetting appearance or shortcuts ([b105c7c](https://github.com/nexow-ai/nexow/commit/b105c7c455a1f671a5cb88e021ff72428e01c6b3))
* **settings:** submit bug reports to the community API ([75826dd](https://github.com/nexow-ai/nexow/commit/75826dd2894f1a1405e2255e37dfbdfe00ce46dd))
* **shortcuts:** add keyboard shortcuts, widget focus, and settings panel ([bd8e1b9](https://github.com/nexow-ai/nexow/commit/bd8e1b9b60fbe33158174b83ceac2e63424cd908))
* **ui:** add 3xs button size for inline controls ([a21e379](https://github.com/nexow-ai/nexow/commit/a21e37952810d96999a9ee770021505e9d6672ed))
* **ui:** add checkbox items to context menu ([5324625](https://github.com/nexow-ai/nexow/commit/532462582e5f1e5e73a44fa2c33c62898b201a71))
* **ui:** wire side panels, shortcuts, and i18n across shell ([b5f44a7](https://github.com/nexow-ai/nexow/commit/b5f44a744c7ffe42e3b5ac046d4565cd79a8d93d))
* **widget:** add content zoom controls ([767187d](https://github.com/nexow-ai/nexow/commit/767187dbc884adb37558d856a2921b4b675f54f1))
* **widget:** add emit/on inter-widget event bus to sandbox ([2bfb5cf](https://github.com/nexow-ai/nexow/commit/2bfb5cf4c68204657dd5823a0f7e7c221ad61e88))
* **widget:** add persisted runtime state via ctx.setState ([537e307](https://github.com/nexow-ai/nexow/commit/537e307ce6b7cd3bd455b49e188d07353f97436e))
* **widget:** shared generation state survives prompt panel unmount ([f3fa0c9](https://github.com/nexow-ai/nexow/commit/f3fa0c94388d072436c5bb927e48bf8ba575cecf))
* **workspaces:** add workspace layer with vertical switching ([4da70b6](https://github.com/nexow-ai/nexow/commit/4da70b68cc98871581a8f791d4a0942c6c67b184))
* **workspaces:** implement rail auto-hide with left-edge reveal ([dd2110f](https://github.com/nexow-ai/nexow/commit/dd2110f485552ecc92357fde4f1556ca55cf7fc6))
* **workspaces:** wire rail auto-hide template with spacer and trigger strip ([08934d0](https://github.com/nexow-ai/nexow/commit/08934d0ebf1bf50a48c7836d14dcaa0b45d06ad6))


### Performance Improvements

* **codegen:** scope venue briefs to prompt-relevant venues ([a374f41](https://github.com/nexow-ai/nexow/commit/a374f416f21b70f34953da2d30a81140404d0e02))
* **dashboard:** virtualize off-screen workspaces and throttle resize ([bd59756](https://github.com/nexow-ai/nexow/commit/bd597562fea39ad01eb8f6e998657b2c21b2f664))
* **widget:** debounce theme recolor iframe rebuilds ([96223e4](https://github.com/nexow-ai/nexow/commit/96223e4f2d5b98d49fdd478ba0d28df4dc7e34b5))
* **widgets:** centralize iframe messaging and push live theme updates ([e1aa390](https://github.com/nexow-ai/nexow/commit/e1aa390998465e358ebbf4edbccd0cece983799f))

# [0.1.0-dev.3](https://github.com/nexow-ai/nexow/compare/v0.1.0-dev.2...v0.1.0-dev.3) (2026-06-29)


### Bug Fixes

* **client:** clear ephemeral state when widgets and links are removed ([d933476](https://github.com/nexow-ai/nexow/commit/d9334764fa4398fa1a8c8722c529f1757028f81d))
* **client:** debounce dashboard persistence and surface storage failures ([d8a5024](https://github.com/nexow-ai/nexow/commit/d8a5024bcda9d8b13db3201a5ffb45504a44e9bb))
* **client:** harden IndexedDB lifecycle across tabs ([7902ea9](https://github.com/nexow-ai/nexow/commit/7902ea9d5486bf0aba0a85af219f8a95e8c17df1))
* **client:** reconnect Binance websocket on disconnect ([1452d35](https://github.com/nexow-ai/nexow/commit/1452d35446af6355890770d0338ab287aef4eb8f))
* **codegen:** lint for render export and guard contract/runtime drift ([73cce4e](https://github.com/nexow-ai/nexow/commit/73cce4e16429a29270b5b0eb351022be090869fb))
* **providers:** drop invalid candles and stop hammering on fatal poll errors ([95c6ccb](https://github.com/nexow-ai/nexow/commit/95c6ccbd1d797d6a57c747e870b84ce5ef87d676))
* **server:** disable platform codegen unless explicitly enabled ([6cc7449](https://github.com/nexow-ai/nexow/commit/6cc7449377af7e3227427fcca86ae43caef38eda))
* **server:** harden guard middleware against bypass and budget sharing ([a7cb63b](https://github.com/nexow-ai/nexow/commit/a7cb63be91dfbf4719f53e29073d63684db95b73))
* **settings:** show app version separately in bug report UI ([0110b59](https://github.com/nexow-ai/nexow/commit/0110b59b027af829b708e603aaa6c59105339469))
* **widgets:** tighten sandbox CSP and stabilize iframe keys ([1b8f1cf](https://github.com/nexow-ai/nexow/commit/1b8f1cfc2555694ae8d10393b27f6c806d4e5926))
* **widgets:** validate bridge messages and surface subscription errors ([abe3c01](https://github.com/nexow-ai/nexow/commit/abe3c0130ccf48a70321bb24d988834473867e35))


### Features

* **client:** default to private BYOK mode and guide keyless users ([7ebdba4](https://github.com/nexow-ai/nexow/commit/7ebdba46c1c84dfdaa04e48284b7141eff9c0382))
* **client:** surface storage failures via notification channel ([50b312a](https://github.com/nexow-ai/nexow/commit/50b312a3fc5421cc1d6a0a98b850f2cbca139e60))
* **codegen:** centralize token cap, thinking config and prompt caching ([7f5a6c6](https://github.com/nexow-ai/nexow/commit/7f5a6c6190209c4a871978f68161d05ae8517a09))
* **codegen:** validate bodies, honor model choice, and abort abandoned streams ([342609b](https://github.com/nexow-ai/nexow/commit/342609b0522e75d1adb7ee0eabc943d3011151b0))
* **dashboard:** restore deleted widget data on undo via recycle bin ([b764033](https://github.com/nexow-ai/nexow/commit/b764033394e4b97b3d0b52f6c9671124ce8c6076))
* **server:** add community bug report endpoint with log persistence ([da831d6](https://github.com/nexow-ai/nexow/commit/da831d6f1eaa21b84eb96efec911ab4e74be0447))
* **server:** add rate limiting and request guards for API routes ([049e2f9](https://github.com/nexow-ai/nexow/commit/049e2f9354f9001006bc94f71c98db5f8544f794))
* **settings:** add backup and restore for local browser state ([da4f4ec](https://github.com/nexow-ai/nexow/commit/da4f4ec40d321c8992220a822f6732e55c58eb37))
* **settings:** add version footer and GitHub bug report modal ([4da2d31](https://github.com/nexow-ai/nexow/commit/4da2d313b2ee63373b82b922be4fffab19bc3045))
* **settings:** submit bug reports to the community API ([75826dd](https://github.com/nexow-ai/nexow/commit/75826dd2894f1a1405e2255e37dfbdfe00ce46dd))


### Performance Improvements

* **dashboard:** virtualize off-screen workspaces and throttle resize ([bd59756](https://github.com/nexow-ai/nexow/commit/bd597562fea39ad01eb8f6e998657b2c21b2f664))
* **widgets:** centralize iframe messaging and push live theme updates ([e1aa390](https://github.com/nexow-ai/nexow/commit/e1aa390998465e358ebbf4edbccd0cece983799f))

# [0.1.0-dev.2](https://github.com/nexow-ai/nexow/compare/v0.1.0-dev.1...v0.1.0-dev.2) (2026-06-27)


### Bug Fixes

* **vite:** add @anthropic-ai/sdk to optimizeDeps ([ae81aa5](https://github.com/nexow-ai/nexow/commit/ae81aa50ad85685a6c5b1d317fc706390dc4f11e))
* **workspaces:** unify persisted state and add rail auto-hide ([afbd909](https://github.com/nexow-ai/nexow/commit/afbd909a95853dfab39af51a3e75cae62f77fc2f))


### Features

* **codegen:** add widget tool loop for on-demand doc retrieval ([a5e25b2](https://github.com/nexow-ai/nexow/commit/a5e25b2ab852f1e10b19a99e9766a7a74251caea))
* **codegen:** expose connection docs as Nitro server assets ([5d9690d](https://github.com/nexow-ai/nexow/commit/5d9690dbd917e5830c0dac7f14c3a78c5f0cffd3))
* **codegen:** lint-then-repair pass for hallucinated provider ids ([41c98ca](https://github.com/nexow-ai/nexow/commit/41c98caa691f1975b8fc3640fa97ff56adaecfe9))
* **codegen:** structured provider capability cards for generation prompt ([3d365a9](https://github.com/nexow-ai/nexow/commit/3d365a93b5e504bfaab9c81bc22b92e6677c37b0))
* **codegen:** wire get_venue_doc tool into generation pipeline ([50b09ad](https://github.com/nexow-ai/nexow/commit/50b09ad9668d3281ce7f590853a6479032bd7792))
* **connections:** add capability facet and update catalog UI ([c1a3225](https://github.com/nexow-ai/nexow/commit/c1a32258703346b1523dff97ebb4b1e2dfbe2954))
* **connections:** add venue logos ([c8049ee](https://github.com/nexow-ai/nexow/commit/c8049eed01d0e5c43149c7d313ff23ab1a84f4e0))
* **connections:** enrich venue catalog with status, scope and auth metadata ([1cd9cb9](https://github.com/nexow-ai/nexow/commit/1cd9cb90b9fef48f99867c2d0b098a3eed93a047))
* **connections:** multi-account connection model with catalog UI ([3ef67cf](https://github.com/nexow-ai/nexow/commit/3ef67cf56eccdc434900e213a8695cc4ceb99ca2))
* **connections:** multi-account model with sub-account discovery ([4f4b362](https://github.com/nexow-ai/nexow/commit/4f4b3628f3724a025bf3dc04304c474a31938684))
* **connectors:** add Alpaca broker proxy and promote to available ([82a1ab9](https://github.com/nexow-ai/nexow/commit/82a1ab924ce1d697184d95dff52daed3131725e9))
* **connectors:** add Alpha Vantage data provider ([3099c1d](https://github.com/nexow-ai/nexow/commit/3099c1d895cad22b59b2f8030ece666b6060071d))
* **connectors:** add Binance trading adapter with spot and USD-M futures ([137d49f](https://github.com/nexow-ai/nexow/commit/137d49f9272628f3ab524bd93670029768902b0d))
* **connectors:** add browser-direct toggle to venue detail UI ([3357d84](https://github.com/nexow-ai/nexow/commit/3357d84547924f95e095a3e08c94c4490f768988))
* **connectors:** flag-gated browser-direct transport for venues ([9e8b8e8](https://github.com/nexow-ai/nexow/commit/9e8b8e809faa49ebe7b909d7563a229509d6778c))
* **header:** add auto-hide toggle with top-edge reveal ([a39f234](https://github.com/nexow-ai/nexow/commit/a39f2347c3e41cb470f932c50c457f618e172fbb))
* **i18n:** add workspace icon and toolbar sidebar translations ([1c4402e](https://github.com/nexow-ai/nexow/commit/1c4402eae80e28ddf78b18b2bd94612022654585))
* **i18n:** add workspace, header, zoom and catalog translations ([b1afb7e](https://github.com/nexow-ai/nexow/commit/b1afb7ef1fd0d29afe6fa0139fefcea4c3d0620a))
* **widget:** add content zoom controls ([767187d](https://github.com/nexow-ai/nexow/commit/767187dbc884adb37558d856a2921b4b675f54f1))
* **widget:** shared generation state survives prompt panel unmount ([f3fa0c9](https://github.com/nexow-ai/nexow/commit/f3fa0c94388d072436c5bb927e48bf8ba575cecf))
* **workspaces:** add workspace layer with vertical switching ([4da70b6](https://github.com/nexow-ai/nexow/commit/4da70b68cc98871581a8f791d4a0942c6c67b184))
* **workspaces:** implement rail auto-hide with left-edge reveal ([dd2110f](https://github.com/nexow-ai/nexow/commit/dd2110f485552ecc92357fde4f1556ca55cf7fc6))
* **workspaces:** wire rail auto-hide template with spacer and trigger strip ([08934d0](https://github.com/nexow-ai/nexow/commit/08934d0ebf1bf50a48c7836d14dcaa0b45d06ad6))


### Performance Improvements

* **codegen:** scope venue briefs to prompt-relevant venues ([a374f41](https://github.com/nexow-ai/nexow/commit/a374f416f21b70f34953da2d30a81140404d0e02))

# [0.1.0-dev.1](https://github.com/nexow-ai/nexow/compare/v0.0.0...v0.1.0-dev.1) (2026-06-25)


### Bug Fixes

* **connectors:** trim API keys at persistence boundary ([89b6a37](https://github.com/nexow-ai/nexow/commit/89b6a37ac744c788f6fc8ec125e473d8b6e1379b))
* **shortcuts:** polish settings panel reset controls ([bc2a00d](https://github.com/nexow-ai/nexow/commit/bc2a00d90b2fc1f0c0cb53caecc618d0de28255e))
* **ui:** size confirm modal action icon consistently ([15d5ce6](https://github.com/nexow-ai/nexow/commit/15d5ce66e93cf13c910e3110162332be42ecc8d4))
* **vite:** pre-bundle CodeMirror, idb, and shiki deps ([6885a5f](https://github.com/nexow-ai/nexow/commit/6885a5f6043326258f87d73fca7fde74e068b304))
* **widgets:** keep raised z-index during minimize animation ([768ef62](https://github.com/nexow-ai/nexow/commit/768ef62038907bcc0494e36fcfad5570bc71bd32))


### Features

* **ai:** add IndexedDB API key storage and private mode ([a69d257](https://github.com/nexow-ai/nexow/commit/a69d2576a9b85644f0cdf19c096fd9e2b72451ec))
* **ai:** unify codegen streaming for platform and private modes ([e043b9b](https://github.com/nexow-ai/nexow/commit/e043b9b02bf925c13ad7bafa83fd9eb406c3b95e))
* **api:** add OANDA REST proxy for connector requests ([a2fc726](https://github.com/nexow-ai/nexow/commit/a2fc7262e75b60cb75b59dc85613756076f8efb7))
* **api:** add streaming widget codegen proxy ([6c488e7](https://github.com/nexow-ai/nexow/commit/6c488e7568eedf0ad10d213d03a5e721048bf6a4))
* **api:** add widget title generation endpoint ([e002e25](https://github.com/nexow-ai/nexow/commit/e002e25bd2bdd1c48a84b89d57f20cd8d229ffd6))
* **api:** support OANDA write methods in proxy ([99c1e19](https://github.com/nexow-ai/nexow/commit/99c1e19ccf6e6888dfbecc73668542b6d08caeae))
* **appearance:** add ColorPopover and polish settings UI ([219d225](https://github.com/nexow-ai/nexow/commit/219d2253a4a343ed139a18c8f1ffcfad36876d5c))
* **appearance:** add saved themes and import/export workflow ([0464e7b](https://github.com/nexow-ai/nexow/commit/0464e7bccdd98b2e8590546da2837f1bcb8be94c))
* **appearance:** add text colors, custom neutrals, logo, and fonts ([f69269c](https://github.com/nexow-ai/nexow/commit/f69269c1054ff5bf83e57eeabd67c67e32904522))
* **appearance:** add theme engine, presets, and settings UI ([a52dc34](https://github.com/nexow-ai/nexow/commit/a52dc340a601a483f36c6a06cb477f6b5c076a37))
* **appearance:** integrate theme settings across app and widgets ([0b4a28e](https://github.com/nexow-ai/nexow/commit/0b4a28eadf0b4927840247e90afd34c7401dfb48))
* **appearance:** sanitize theme prefs and derive light neutral background ([7a1b4cf](https://github.com/nexow-ai/nexow/commit/7a1b4cfb968c4b384ddc8251179860a98765b9e0))
* **app:** wire multi-screen sliding dashboard shell ([35d39bf](https://github.com/nexow-ai/nexow/commit/35d39bf5ea21fbfb769e2d81bb4c6bbc30ece5d0))
* **canvas:** add context menu with lock and clear actions ([837d17c](https://github.com/nexow-ai/nexow/commit/837d17c81f1b80b912b702748893d1bf9e5200f3))
* **canvas:** add dashboard canvas with widget layout ([24dd2c8](https://github.com/nexow-ai/nexow/commit/24dd2c8d3d8a90bb08c0fa4b3e2d0dccde9c13a9))
* **connections:** add provider assets catalog ([caa1759](https://github.com/nexow-ai/nexow/commit/caa175994c49c68b34971e9212d00b5be916110d))
* **connectors:** add connector menu in header ([f658d8d](https://github.com/nexow-ai/nexow/commit/f658d8df51dfb1420eed54dd477fee6ebaa3c6b4))
* **connectors:** add OANDA account and positions fetching ([bf66b63](https://github.com/nexow-ai/nexow/commit/bf66b63dbd580f4e634362b0f53a5f6cdb10103e))
* **connectors:** add OANDA order execution ([df39f24](https://github.com/nexow-ai/nexow/commit/df39f24af7edfdaeb8dee428fd9dc07d99904462))
* **connectors:** add provider registry and connection store ([f1452fd](https://github.com/nexow-ai/nexow/commit/f1452fdaa3aa5e3026d490726d673dab139fe2f2))
* **context-menu:** add overlay menu component and shared state composables ([a4df6d8](https://github.com/nexow-ai/nexow/commit/a4df6d8932b5a21591c9d5826eaf3eb6d0063937))
* **dashboard:** add undo/redo with gesture coalescing ([0fd043d](https://github.com/nexow-ai/nexow/commit/0fd043d5d8de9173528c1cf3d24d357af61e54a0))
* **dashboard:** cascade dashboard lock and auto-title Group/Join ([0913bc0](https://github.com/nexow-ai/nexow/commit/0913bc057e41e0496b0aee0aba96a114da930fc6))
* **dashboard:** integrate links, undo, focus, and shortcuts on canvas ([f84b0e0](https://github.com/nexow-ai/nexow/commit/f84b0e0c6617d3215296067a9e5e2586526c5e35))
* **dashboards:** add lock, cascade resize, and split-on-full add ([461b02c](https://github.com/nexow-ai/nexow/commit/461b02cd883ae5bf0ed5c8d79f7289897bac7333))
* **dashboards:** add moveDashboard for screen reordering ([c518f01](https://github.com/nexow-ai/nexow/commit/c518f01aa0be6931420cb5f3d2604a9f8deab5c2))
* **dashboards:** add per-widget lock and header visibility ([7728feb](https://github.com/nexow-ai/nexow/commit/7728febb06e2c8e5cf79929befb8bdbe06ca8fb2))
* **dashboards:** add state composable with localStorage persistence ([6a72924](https://github.com/nexow-ai/nexow/commit/6a72924e9d525a2b2301e635f860a9f23fb108bb))
* **dashboards:** store widget geometry as canvas fractions ([805a463](https://github.com/nexow-ai/nexow/commit/805a463da8b9932ac266426496d2e7e8af581c30))
* **groups:** add widget groups with join, tabs, and mosaic layouts ([68f360f](https://github.com/nexow-ai/nexow/commit/68f360f93ccc6bb91e7cfbce7e178905f4f825cf))
* **header:** add configurable toolbar with undo, lock, and clean ([426b1ee](https://github.com/nexow-ai/nexow/commit/426b1ee7849199cb9bcc24f77fa4dfdd6db75867))
* **header:** add screen tabs with rename and theme toggle ([980e740](https://github.com/nexow-ai/nexow/commit/980e7408d9ede3594ee0bc34ddf62d761b679304))
* **header:** add tab context menu and close confirmation ([16e06f5](https://github.com/nexow-ai/nexow/commit/16e06f55d2378393feb4d4b3e072c83498f2fb8f))
* **header:** disable add widget when screen is full ([3334bea](https://github.com/nexow-ai/nexow/commit/3334bea92964e346c194bdaa1afd0a68ce0c58f6))
* **header:** drag-to-reorder screen tabs ([431f9c3](https://github.com/nexow-ai/nexow/commit/431f9c32875a079177a54d61de53731c9f1401d1))
* **header:** polish tab bar and theme-aware logo ([6b6280c](https://github.com/nexow-ai/nexow/commit/6b6280ce2337a6083928ca9b5826bfa9e73d4e47))
* **i18n:** add @nuxtjs/i18n with English and Spanish locales ([3b62a13](https://github.com/nexow-ai/nexow/commit/3b62a13fa7f50d6fe72ac8d2537ad744f6030104))
* **i18n:** add locale strings for widgets, appearance, and panels ([6f4d01a](https://github.com/nexow-ai/nexow/commit/6f4d01a332321b509521b5144a1fbfd6d87a2e6c))
* **i18n:** adopt translations across app components ([63d2816](https://github.com/nexow-ai/nexow/commit/63d2816d8af2a08ca1419b94d74fc70706555115))
* **links:** add link persistence, routing, codegen, and editor tab ([7941e80](https://github.com/nexow-ai/nexow/commit/7941e8081675ad05449f993b30ec10a1685e32bb))
* **links:** add runtime logs panel for link debugging ([b7ebd0f](https://github.com/nexow-ai/nexow/commit/b7ebd0f0d3666bbad65c72e9557350aca1bc435c))
* **panels:** add account and community placeholder panels ([427a760](https://github.com/nexow-ai/nexow/commit/427a7603a8788e2244e1a0292a3bd174d45ee1bc))
* **settings:** add configurable codegen model selector ([980a0bb](https://github.com/nexow-ai/nexow/commit/980a0bb5133f3d74da62e293b90ec7c72ac681cb))
* **settings:** add general tab for language and AI provider ([aa6d059](https://github.com/nexow-ai/nexow/commit/aa6d05983ffc6b38d7c3a37c7fead9007a485892))
* **settings:** confirm before resetting appearance or shortcuts ([b105c7c](https://github.com/nexow-ai/nexow/commit/b105c7c455a1f671a5cb88e021ff72428e01c6b3))
* **shortcuts:** add keyboard shortcuts, widget focus, and settings panel ([bd8e1b9](https://github.com/nexow-ai/nexow/commit/bd8e1b9b60fbe33158174b83ceac2e63424cd908))
* **ui:** add 3xs button size for inline controls ([a21e379](https://github.com/nexow-ai/nexow/commit/a21e37952810d96999a9ee770021505e9d6672ed))
* **ui:** add checkbox items to context menu ([5324625](https://github.com/nexow-ai/nexow/commit/532462582e5f1e5e73a44fa2c33c62898b201a71))
* **ui:** configure theme and canvas grid styling ([7736ad7](https://github.com/nexow-ai/nexow/commit/7736ad7a4736b617177955e608687cd46b4b7bc9))
* **ui:** wire side panels, shortcuts, and i18n across shell ([b5f44a7](https://github.com/nexow-ai/nexow/commit/b5f44a744c7ffe42e3b5ac046d4565cd79a8d93d))
* **widget:** add account and position types to contract ([1ac86a5](https://github.com/nexow-ai/nexow/commit/1ac86a5ee1889f7994a21fa016cadc2fe49de278))
* **widget:** add client AI streaming composable ([c24f99c](https://github.com/nexow-ai/nexow/commit/c24f99c76ca4850712d3993849e7e1f987c6ac9b))
* **widget:** add CodeMirror editor with save actions ([95c2e69](https://github.com/nexow-ai/nexow/commit/95c2e69835d4c714e79ead824e1e023ff0049cc3))
* **widget:** add emit/on inter-widget event bus to sandbox ([2bfb5cf](https://github.com/nexow-ai/nexow/commit/2bfb5cf4c68204657dd5823a0f7e7c221ad61e88))
* **widget:** add in-place version code update ([9c2729b](https://github.com/nexow-ai/nexow/commit/9c2729b9182a0181dc459ef0b46d79b38366a1db))
* **widget:** add logs panel and editor tab ([62c9c31](https://github.com/nexow-ai/nexow/commit/62c9c31c80313834822729e058161f3684de13f1))
* **widget:** add market data adapter and IndexedDB version store ([92de1d4](https://github.com/nexow-ai/nexow/commit/92de1d490fa5d34b7fa45b8bacae37f29b49a2dc))
* **widget:** add persisted runtime state via ctx.setState ([537e307](https://github.com/nexow-ai/nexow/commit/537e307ce6b7cd3bd455b49e188d07353f97436e))
* **widget:** add prompt panel with version history ([90056ec](https://github.com/nexow-ai/nexow/commit/90056ec987e27f1276b20ff67ab465cea7f92d27))
* **widget:** add sandboxed iframe runtime ([808675f](https://github.com/nexow-ai/nexow/commit/808675ff55739d52f41be433ba5df21211d62ac1))
* **widget:** add Shiki syntax highlighting for code editor ([f792d29](https://github.com/nexow-ai/nexow/commit/f792d29579b3ef4c6b96a605414628a916b84761))
* **widget:** add trading types to widget contract ([092d0a0](https://github.com/nexow-ai/nexow/commit/092d0a0678e83607365f04fb2f9c7087ee8127ed))
* **widget:** add widget contract and codegen prompt ([1f03152](https://github.com/nexow-ai/nexow/commit/1f0315202c56828372a48c47a0e12d6910fe3737))
* **widget:** add widget library IndexedDB store ([ec5057b](https://github.com/nexow-ai/nexow/commit/ec5057b65a08a6f0a5b8e1eef37202f6ed50d0ab))
* **widget:** auto-name widgets on first prompt ([2c98829](https://github.com/nexow-ai/nexow/commit/2c98829ba46801ca112393d240d7e2be7f97072c))
* **widget:** capture sandbox console output ([a2a6709](https://github.com/nexow-ai/nexow/commit/a2a67091cf7a001ae3b9fdd13ea33255e2f6be6f))
* **widget:** expose account and positions in runtime bridge ([495a5db](https://github.com/nexow-ai/nexow/commit/495a5db8cd8457427cdc0ba490508be419d0c102))
* **widget:** expose trading in runtime bridge ([6c22cbd](https://github.com/nexow-ai/nexow/commit/6c22cbde42c3350334efabba024f2678bce651ff))
* **widget:** extend codegen for multi-provider data ([34ebcde](https://github.com/nexow-ai/nexow/commit/34ebcde02fc9773fd5e19b604f62192afe04d675))
* **widget:** forward context menu and dblclick from iframe ([8fc1023](https://github.com/nexow-ai/nexow/commit/8fc10237a2d928940182ad6f336222f5b4a4eebc))
* **widget:** persist per-version logs in IndexedDB ([c209839](https://github.com/nexow-ai/nexow/commit/c209839610380fbc8e68518ba15e43b1fe8d941e))
* **widget:** route runtime data through connected providers ([1a45929](https://github.com/nexow-ai/nexow/commit/1a45929b546e756a366727afa0f8abb414afaac6))
* **widgets:** add collision-aware drag and resize ([4dcdc8a](https://github.com/nexow-ai/nexow/commit/4dcdc8a79cc21f568b16f342f56ac9d041287fef))
* **widgets:** add draggable and resizable widget box ([8b8e9e9](https://github.com/nexow-ai/nexow/commit/8b8e9e914fe62a831c1e02b32cf7fef64ca1d673))
* **widgets:** add library panel with drag-and-drop deploy ([58f8504](https://github.com/nexow-ai/nexow/commit/58f850497f41b2ae23b5c454869cdf9d8d2f0446))
* **widgets:** add maximize and restore for widget boxes ([9b0958b](https://github.com/nexow-ai/nexow/commit/9b0958bc9a5eb90505c00b89523dfc9de5a55dc3))
* **widgets:** add right-click context menu for lock and header ([cfbce99](https://github.com/nexow-ai/nexow/commit/cfbce9922e28f393726c5ec9e21e25aad5c20174))
* **widgets:** integrate agentic codegen UI into widget boxes ([148c7d1](https://github.com/nexow-ai/nexow/commit/148c7d1cf78b1ab99b4133ad64aa4dd8f4a6d2c7))
* **widgets:** push neighbouring widgets when resizing ([a461ae6](https://github.com/nexow-ai/nexow/commit/a461ae62e38efe3b6a08f690147329ae6ea0ba04))
* **widgets:** wire logs, expand menu, and polish widget chrome ([4e07a56](https://github.com/nexow-ai/nexow/commit/4e07a56b8ced317a56afd21ed7bb5b808aa1a928))


### Performance Improvements

* **widget:** debounce theme recolor iframe rebuilds ([96223e4](https://github.com/nexow-ai/nexow/commit/96223e4f2d5b98d49fdd478ba0d28df4dc7e34b5))

# 1.0.0 (2026-06-22)


### Bug Fixes

* **vite:** pre-bundle CodeMirror, idb, and shiki deps ([6885a5f](https://github.com/nexow-ai/nexow/commit/6885a5f6043326258f87d73fca7fde74e068b304))
* **widgets:** keep raised z-index during minimize animation ([768ef62](https://github.com/nexow-ai/nexow/commit/768ef62038907bcc0494e36fcfad5570bc71bd32))


### Features

* **api:** add OANDA REST proxy for connector requests ([a2fc726](https://github.com/nexow-ai/nexow/commit/a2fc7262e75b60cb75b59dc85613756076f8efb7))
* **api:** add streaming widget codegen proxy ([6c488e7](https://github.com/nexow-ai/nexow/commit/6c488e7568eedf0ad10d213d03a5e721048bf6a4))
* **api:** add widget title generation endpoint ([e002e25](https://github.com/nexow-ai/nexow/commit/e002e25bd2bdd1c48a84b89d57f20cd8d229ffd6))
* **api:** support OANDA write methods in proxy ([99c1e19](https://github.com/nexow-ai/nexow/commit/99c1e19ccf6e6888dfbecc73668542b6d08caeae))
* **app:** wire multi-screen sliding dashboard shell ([35d39bf](https://github.com/nexow-ai/nexow/commit/35d39bf5ea21fbfb769e2d81bb4c6bbc30ece5d0))
* **canvas:** add context menu with lock and clear actions ([837d17c](https://github.com/nexow-ai/nexow/commit/837d17c81f1b80b912b702748893d1bf9e5200f3))
* **canvas:** add dashboard canvas with widget layout ([24dd2c8](https://github.com/nexow-ai/nexow/commit/24dd2c8d3d8a90bb08c0fa4b3e2d0dccde9c13a9))
* **connections:** add provider assets catalog ([caa1759](https://github.com/nexow-ai/nexow/commit/caa175994c49c68b34971e9212d00b5be916110d))
* **connectors:** add connector menu in header ([f658d8d](https://github.com/nexow-ai/nexow/commit/f658d8df51dfb1420eed54dd477fee6ebaa3c6b4))
* **connectors:** add OANDA account and positions fetching ([bf66b63](https://github.com/nexow-ai/nexow/commit/bf66b63dbd580f4e634362b0f53a5f6cdb10103e))
* **connectors:** add OANDA order execution ([df39f24](https://github.com/nexow-ai/nexow/commit/df39f24af7edfdaeb8dee428fd9dc07d99904462))
* **connectors:** add provider registry and connection store ([f1452fd](https://github.com/nexow-ai/nexow/commit/f1452fdaa3aa5e3026d490726d673dab139fe2f2))
* **dashboards:** add lock, cascade resize, and split-on-full add ([461b02c](https://github.com/nexow-ai/nexow/commit/461b02cd883ae5bf0ed5c8d79f7289897bac7333))
* **dashboards:** add moveDashboard for screen reordering ([c518f01](https://github.com/nexow-ai/nexow/commit/c518f01aa0be6931420cb5f3d2604a9f8deab5c2))
* **dashboards:** add per-widget lock and header visibility ([7728feb](https://github.com/nexow-ai/nexow/commit/7728febb06e2c8e5cf79929befb8bdbe06ca8fb2))
* **dashboards:** add state composable with localStorage persistence ([6a72924](https://github.com/nexow-ai/nexow/commit/6a72924e9d525a2b2301e635f860a9f23fb108bb))
* **dashboards:** store widget geometry as canvas fractions ([805a463](https://github.com/nexow-ai/nexow/commit/805a463da8b9932ac266426496d2e7e8af581c30))
* **header:** add screen tabs with rename and theme toggle ([980e740](https://github.com/nexow-ai/nexow/commit/980e7408d9ede3594ee0bc34ddf62d761b679304))
* **header:** add tab context menu and close confirmation ([16e06f5](https://github.com/nexow-ai/nexow/commit/16e06f55d2378393feb4d4b3e072c83498f2fb8f))
* **header:** disable add widget when screen is full ([3334bea](https://github.com/nexow-ai/nexow/commit/3334bea92964e346c194bdaa1afd0a68ce0c58f6))
* **header:** drag-to-reorder screen tabs ([431f9c3](https://github.com/nexow-ai/nexow/commit/431f9c32875a079177a54d61de53731c9f1401d1))
* **header:** polish tab bar and theme-aware logo ([6b6280c](https://github.com/nexow-ai/nexow/commit/6b6280ce2337a6083928ca9b5826bfa9e73d4e47))
* **ui:** configure theme and canvas grid styling ([7736ad7](https://github.com/nexow-ai/nexow/commit/7736ad7a4736b617177955e608687cd46b4b7bc9))
* **widget:** add account and position types to contract ([1ac86a5](https://github.com/nexow-ai/nexow/commit/1ac86a5ee1889f7994a21fa016cadc2fe49de278))
* **widget:** add client AI streaming composable ([c24f99c](https://github.com/nexow-ai/nexow/commit/c24f99c76ca4850712d3993849e7e1f987c6ac9b))
* **widget:** add CodeMirror editor with save actions ([95c2e69](https://github.com/nexow-ai/nexow/commit/95c2e69835d4c714e79ead824e1e023ff0049cc3))
* **widget:** add in-place version code update ([9c2729b](https://github.com/nexow-ai/nexow/commit/9c2729b9182a0181dc459ef0b46d79b38366a1db))
* **widget:** add logs panel and editor tab ([62c9c31](https://github.com/nexow-ai/nexow/commit/62c9c31c80313834822729e058161f3684de13f1))
* **widget:** add market data adapter and IndexedDB version store ([92de1d4](https://github.com/nexow-ai/nexow/commit/92de1d490fa5d34b7fa45b8bacae37f29b49a2dc))
* **widget:** add prompt panel with version history ([90056ec](https://github.com/nexow-ai/nexow/commit/90056ec987e27f1276b20ff67ab465cea7f92d27))
* **widget:** add sandboxed iframe runtime ([808675f](https://github.com/nexow-ai/nexow/commit/808675ff55739d52f41be433ba5df21211d62ac1))
* **widget:** add Shiki syntax highlighting for code editor ([f792d29](https://github.com/nexow-ai/nexow/commit/f792d29579b3ef4c6b96a605414628a916b84761))
* **widget:** add trading types to widget contract ([092d0a0](https://github.com/nexow-ai/nexow/commit/092d0a0678e83607365f04fb2f9c7087ee8127ed))
* **widget:** add widget contract and codegen prompt ([1f03152](https://github.com/nexow-ai/nexow/commit/1f0315202c56828372a48c47a0e12d6910fe3737))
* **widget:** add widget library IndexedDB store ([ec5057b](https://github.com/nexow-ai/nexow/commit/ec5057b65a08a6f0a5b8e1eef37202f6ed50d0ab))
* **widget:** auto-name widgets on first prompt ([2c98829](https://github.com/nexow-ai/nexow/commit/2c98829ba46801ca112393d240d7e2be7f97072c))
* **widget:** capture sandbox console output ([a2a6709](https://github.com/nexow-ai/nexow/commit/a2a67091cf7a001ae3b9fdd13ea33255e2f6be6f))
* **widget:** expose account and positions in runtime bridge ([495a5db](https://github.com/nexow-ai/nexow/commit/495a5db8cd8457427cdc0ba490508be419d0c102))
* **widget:** expose trading in runtime bridge ([6c22cbd](https://github.com/nexow-ai/nexow/commit/6c22cbde42c3350334efabba024f2678bce651ff))
* **widget:** extend codegen for multi-provider data ([34ebcde](https://github.com/nexow-ai/nexow/commit/34ebcde02fc9773fd5e19b604f62192afe04d675))
* **widget:** forward context menu and dblclick from iframe ([8fc1023](https://github.com/nexow-ai/nexow/commit/8fc10237a2d928940182ad6f336222f5b4a4eebc))
* **widget:** persist per-version logs in IndexedDB ([c209839](https://github.com/nexow-ai/nexow/commit/c209839610380fbc8e68518ba15e43b1fe8d941e))
* **widget:** route runtime data through connected providers ([1a45929](https://github.com/nexow-ai/nexow/commit/1a45929b546e756a366727afa0f8abb414afaac6))
* **widgets:** add collision-aware drag and resize ([4dcdc8a](https://github.com/nexow-ai/nexow/commit/4dcdc8a79cc21f568b16f342f56ac9d041287fef))
* **widgets:** add draggable and resizable widget box ([8b8e9e9](https://github.com/nexow-ai/nexow/commit/8b8e9e914fe62a831c1e02b32cf7fef64ca1d673))
* **widgets:** add library panel with drag-and-drop deploy ([58f8504](https://github.com/nexow-ai/nexow/commit/58f850497f41b2ae23b5c454869cdf9d8d2f0446))
* **widgets:** add maximize and restore for widget boxes ([9b0958b](https://github.com/nexow-ai/nexow/commit/9b0958bc9a5eb90505c00b89523dfc9de5a55dc3))
* **widgets:** add right-click context menu for lock and header ([cfbce99](https://github.com/nexow-ai/nexow/commit/cfbce9922e28f393726c5ec9e21e25aad5c20174))
* **widgets:** integrate agentic codegen UI into widget boxes ([148c7d1](https://github.com/nexow-ai/nexow/commit/148c7d1cf78b1ab99b4133ad64aa4dd8f4a6d2c7))
* **widgets:** push neighbouring widgets when resizing ([a461ae6](https://github.com/nexow-ai/nexow/commit/a461ae62e38efe3b6a08f690147329ae6ea0ba04))
* **widgets:** wire logs, expand menu, and polish widget chrome ([4e07a56](https://github.com/nexow-ai/nexow/commit/4e07a56b8ced317a56afd21ed7bb5b808aa1a928))
