// Connect-time key check for the AI tab's providers — see ../../utils/aiProviderKeys
// for the fixed per-provider hosts and why this runs server-side. Sits under
// /api/connections/*, so the shared per-IP `connection` rate limit covers it.

import { checkAiProviderKey } from '../../utils/aiProviderKeys'

interface AiKeyCheckBody {
  provider?: string
  apiKey?: string
  secret?: string
}

export default defineEventHandler(async (event) => {
  const body = await readBody<AiKeyCheckBody>(event)
  return checkAiProviderKey(String(body?.provider ?? ''), String(body?.apiKey ?? ''), String(body?.secret ?? ''))
})
