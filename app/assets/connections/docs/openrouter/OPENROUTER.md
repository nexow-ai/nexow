# OpenRouter

One API key and one OpenAI-compatible endpoint (`openrouter.ai/api/v1`) for
hundreds of models from every major lab — Claude, GPT, Gemini, Grok, DeepSeek,
Llama, Mistral and more — with provider fallbacks and a single bill.

## Auth

- **API key** from `openrouter.ai` → *Settings → API keys* (starts with `sk-or-`).
- When you add it, Nexow checks the key against OpenRouter's key endpoint
  (`GET /api/v1/key`, free — it returns the key's label and remaining limit).
  The check runs through Nexow's server, which forwards the key to OpenRouter
  once and stores nothing.

## Storage

Saved like every other connection: sealed on this device, and in your account's
encrypted vault when cloud sync is on.

## What it is used for

- **Widget backends** can run completions on this key with
  `ctx.ai.chat({ provider: 'openrouter', model: 'openai/gpt-4o', messages })`, once the
  app lists `'openrouter'` in `app.json` → `permissions.ai.providers`. The call runs on
  Nexow's server with your key — so it needs cloud sync on (a key kept in
  privacy mode never leaves this browser) — costs no Nexow credits (it bills your account
  with the provider), takes text messages only, and is capped per deployment
  per hour so a public route cannot drain your account.
- **Builds, wires and the Copilot** can run on OpenRouter — and through it GPT, Gemini, Grok, DeepSeek or Kimi models: in private
  mode, pick it under Connectors → AI → Claude → *Build with* and choose a
  model. Builds then call OpenRouter's Anthropic-compatible API straight from this
  browser with this key. Claude stays the default and the best-tuned option —
  without it, builds skip extended thinking, web search and prompt caching.
- Widget code never sees the key — it is not exposed to `ctx.data`, and a
  backend only gets the model's reply.
