// Google redirects here with ?code&state. We verify the state cookie, exchange the
// code server-side, check the granted scopes, and store the tokens ENCRYPTED.
// The browser only ever sees the outcome, on the /oauth/google landing page.
import {
  clearGoogleCookies, googleRedirectUri, googleToken, googleTokenInfo, hasScopes,
  readGoogleCookies, requireGoogleUser, saveGoogleAccount
} from '../../utils/googleOAuth'

export default defineEventHandler(async (event) => {
  setHeader(event, 'cache-control', 'private, no-store')
  const { code, state, error } = getQuery(event)
  const { state: expected, service, to } = readGoogleCookies(event)
  clearGoogleCookies(event)
  const base = to ?? '/oauth/google'
  const back = (result: string) =>
    sendRedirect(event, `${base}${base.includes('?') ? '&' : '?'}google=${result}${service ? `&service=${service}` : ''}`)

  if (error || !code || typeof code !== 'string' || !state || state !== expected || !service) return back('error')

  try {
    const userId = await requireGoogleUser(event)
    const token = await googleToken(event, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: googleRedirectUri(event)
    })
    const info = await googleTokenInfo(token.access_token)
    const scopes = info.scope.split(' ')
    // The consent screen lets users untick scopes; without all of this service's
    // scopes (or a refresh token) there is nothing usable to store.
    if (!token.refresh_token || !hasScopes(scopes, service)) return back('scopes')
    await saveGoogleAccount(event, userId, {
      email: info.email,
      scopes,
      refreshToken: token.refresh_token,
      accessToken: token.access_token,
      expiresIn: token.expires_in
    })
  } catch (e) {
    console.error('[google] callback failed', (e as { data?: unknown }).data ?? e)
    return back('error')
  }
  return back('connected')
})
