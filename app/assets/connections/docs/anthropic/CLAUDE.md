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
