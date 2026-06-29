# Changelog

All notable changes to this project are documented here. This file is generated from the commit history by semantic-release — do not edit it by hand.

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
