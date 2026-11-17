import { forgetGoogleAccount, requireGoogleUser } from '../../utils/googleOAuth'

export default defineEventHandler(async (event) => {
  await forgetGoogleAccount(event, await requireGoogleUser(event))
  return { connected: false }
})
