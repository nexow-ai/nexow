// Nitro virtual modules declared in nuxt.config.ts (`nitro.virtual`). This lives
// under shared/ because it is the one directory every generated tsconfig (app,
// server, shared) includes — a test importing the engine is type-checked by the
// app project, the engine itself by the server project.

/** CHANGELOG.md inlined for hosts without a repo checkout (see server/utils/changelogSource.ts). */
declare module '#nexow-changelog' {
  const markdown: string
  export default markdown
}

/** The widget app prelude sources uploaded with every user Worker
 *  (server/widgetApps/prelude/{index,ctx,processors}.mjs). Read at build time; nodeHost.mjs
 *  is node-only and is never part of this module. */
declare module '#nexow-widget-apps-prelude' {
  /** server/widgetApps/prelude/index.mjs — uploaded as `prelude.mjs`. */
  export const index: string
  /** server/widgetApps/prelude/ctx.mjs — uploaded as `ctx.mjs`. */
  export const ctx: string
  /** server/widgetApps/prelude/processors.mjs (generated) — uploaded as `processors.mjs`. */
  export const processors: string
  const prelude: { index: string; ctx: string; processors: string }
  export default prelude
}
