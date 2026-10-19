# Virtual machines — Insert PC

A **PC widget** is an ordinary widget whose whole code is one `ctx.embed.pc({ vmId })`
call. The host streams a real cloud VM desktop into it. Users pick an OS (Windows, Ubuntu,
Kali), accept the acceptable-use terms, and launch; usage is metered by the minute from the
prepaid credit ledger. The machine's disk persists everything the user does until the PC is
permanently removed.

## Shape at a glance

| Piece | Where |
|---|---|
| Shared types + catalog + terms version | `app/widgets/vm/{types,catalog,terms}.ts` |
| Pricing helpers (time → credits) | `app/codegen/credits.ts` (`creditsForVmMinutes`, `creditsForVmStorageMinutes`, `creditsPerHourForVm`) |
| Provider interface + impls | `server/utils/vm/{provider,config,http,cloudInit}.ts`, `providers/{hetzner,vultr,stub}.ts` |
| State machine + metering | `server/utils/vm/service.ts` |
| Routes | `server/api/vms/*` |
| Meter + reconcile sweep | `server/tasks/vm/meter.ts` (`vms:meter`, every minute) |
| Table + RLS + Realtime + `debit_credits` + terms | `supabase/migrations/0171_virtual_machines.sql` |
| Client | `app/composables/widgets/useVirtualMachines.ts`, `components/widgets/{PcPicker,PcEmbed}.vue`, the EmptyHero PC tile |
| Tier caps | `app/billing/vmTiers.ts` |

## Streaming

The server never hands the provider API token to the browser. A launch stores a row; a
running PC's console is minted on demand (`POST /api/vms/:id/console`) and returned as a
`VmConsole`:

- **`vnc`** (Hetzner `request_console`): a 1-minute `wss_url` + `password`. `PcEmbed.vue`
  connects **noVNC** (`@novnc/novnc`) straight from the browser to that WebSocket. On a
  drop or token expiry it fetches a fresh console and reconnects.
- **`iframe`** (Vultr `kvm`): the provider's own console page in a sandboxed iframe.

No WebSocket proxy runs in our Worker — the browser talks to the provider directly, the
same model as the Browserbase remote browser.

## Persistence (two modes, the user picks per PC)

A powered-off server still bills at the full rate on every provider, so the cheap idle
state requires deleting the server and keeping only a snapshot.

- **hibernate** (default): stop = snapshot the disk + delete the server; resume = create a
  fresh server from the snapshot, then drop the snapshot. Pay full rate only while
  running; cheap per-GB-month storage while stopped; ~1-3 min to resume.
- **keep_alive**: stop = power off but keep the server; resume = power on. Instant resume,
  but bills ~full rate while idle.

Lifecycle vs the widget: deleting the widget archives it to the Library and the PC
**persists** (reachable by re-inserting from the Library — same `vm_key`). The PC is
destroyed only when its Library entry is permanently deleted
(`useWidgetLibrary.removeFromLibrary` → `POST /api/vms/remove`). A hibernated PC is never
destroyed for want of credits (that would delete user data) — its storage charge just
clamps to the balance.

## Billing

Credits burn **at cost** (one credit ≈ `CREDIT_COST_CENTS` = 0.075¢ of provider cost); the
margin is collected when credits are bought, plus an optional VM-only surcharge
`NUXT_PUBLIC_VM_MARKUP_PCT`. The ledger had no direct-debit (only reserve→settle holds,
wrong for an open-ended VM), so 0171 adds `debit_credits` — an idempotent, clamp-to-balance
charge. The `vms:meter` task debits each running PC the credits it accrued since it started
(ceil once over cumulative wall time, debit only the delta past `session_charged`, so a
cheap hourly rate is never inflated by per-minute rounding), and auto-suspends a PC per its
`suspend_mode` with `pause_reason='credits'` when the account can't afford the next minute.

VM charges land in the server ledger as `ai_usage_events.kind = 'vm'`, but the client's
Account → Usage tab reads the replicated `user_docs` `'usage'` collection, so the meter also
mirrors each charge there. Because the meter ticks every minute, it keeps **one cumulative
`'usage'` doc per machine** (doc id `vm:<id>`, kind `'vm'`) and accumulates the credits that
PC has cost over its whole life — one row per machine, not per minute, so a single long-lived
VM can't evict the client's capped (2000-event) history. The row carries its cost on a
`credits` field (there are no tokens to price), and `eventCredits()` in `usageDb.ts` is the
one place both the Usage tab's rows/totals and its charts read that from, so a VM's spend is
never shown in one but missing from the other. VM rows appear under the **Backends** area.

## Security & tiers

- Every `/api/vms/*` route authenticates and checks row ownership; writes are service-role.
- New guard scope `vm` in `server/utils/requestGuards.ts` (tight per-IP budget — launches
  are expensive). Override `NEXOW_VM_RPM`.
- Tiers: `CONCURRENT_VMS_BY_TIER` (free 1, Lite 3, Elite 10) and `MAX_VM_SIZE_BY_TIER`
  (free = small) enforced at launch and re-clamped by the sweep when a plan lapses.
- Acceptable-use terms (`accept_vm_terms`, version in `app/widgets/vm/terms.ts`) checked at
  launch — a checkbox, not a signature.

## Operator duties (outside the code)

You hold the provider accounts, so you own what runs on them:

1. Provision tokens: `wrangler secret put NEXOW_HETZNER_TOKEN` / `NEXOW_VULTR_TOKEN`.
2. Vultr: enable Windows plans and upload a Kali ISO (set `NEXOW_VULTR_KALI_ISO_ID`);
   confirm the Windows `os_id`.
3. `NEXOW_VM_ENGINE=on` is the default; `off` is the kill switch.
4. Apply migration 0171 to the linked project (`supabase db push`).
5. Comply with each provider's acceptable-use policy and Microsoft's licensing (carried by
   the Vultr plan's per-vCPU Windows license). Monitor for abuse — the `pause_reason='abuse'`
   hook and the default-deny inbound firewall are the baseline, not a substitute for it.
