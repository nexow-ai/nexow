# Claude

Anthropic's Claude models generate everything AI in Nexow: widgets, wires, and
Copilot answers. This connector is where you choose **who pays for those calls**
and **which model** makes them. It replaces the old *AI provider* section of
Settings → General.

## Two modes

- **Private — your API key.** Generation runs in this browser and calls
  `api.anthropic.com` directly with your own Anthropic key — prompts and the key
  are not relayed through Nexow's servers, and usage is billed to your Anthropic
  account.
- **Platform keys.** Generation runs through Nexow's servers on Nexow's key and is
  metered in your AI credits. Needs a signed-in account; no key required.

You can switch at any time; the choice applies to this browser.

## Your key

- Create one at `console.anthropic.com` → *API keys*. Keys start with `sk-ant-`.
- **Test** sends a one-token request to Anthropic to confirm the key works.
- Where it is kept: sealed in this browser's storage, and — when cloud sync is
  on — in your account's encrypted vault so your other devices pick it up.
  **Clear** removes it everywhere.

## Model

The model picker applies in both modes. Larger models build more complex widgets
but take longer and cost more per build.

## Build with another provider

In private mode, **Build with** can switch builds, wires and the Copilot from
Claude to **DeepSeek**, **Grok** or **OpenRouter** — whose catalogue reaches GPT,
Gemini, Kimi and more — on your own key for that provider (add it on its
connector in this tab). Builds call that provider's Anthropic-compatible API
straight from this browser.

Claude remains the default and what Nexow is tuned for. On another provider,
builds run without extended thinking, web search and prompt caching, the
"Fast" toggle has no effect, and widget quality depends on the model you
choose. Those turns are recorded in Account → Usage under the provider's model,
with no Nexow credits.

