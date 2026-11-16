/** Public bootstrap markers only; safe for the server config and generic CSR shell. */
export const mobileShellHealthPrelude = 'window.__nexowMobileShellStatus={version:1,state:"preparing",startedAt:Date.now()};'
export const guardedMobileShellHealthPrelude = `if(location.pathname.startsWith("/embed/mobile/")&&window.__nexowMobileShellStatus===undefined){${mobileShellHealthPrelude}}`
