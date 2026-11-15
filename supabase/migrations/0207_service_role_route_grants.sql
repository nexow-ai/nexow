-- Give the service role exactly what its own routes read and write.
--
-- On this project the service role has no default privileges on new tables (0199 even
-- revokes the platform's default ALL where it exists), so every table a server route
-- touches through the service-role client needs its own grant. These were missing, and
-- each route below failed on production with 42501 "permission denied for table …"
-- (has_table_privilege('service_role', …) checked 2026-11-13):
--
--   * marketplace_assets: the sitemap's listings (server/routes/sitemap.xml.ts), the DAO
--     reward recipients (server/utils/dao/proposals.ts rewardRecipients, which ignored the
--     error, so every reward round found nobody), the bounty submission's "asset must be
--     yours" check (server/api/dao/bounties/[id]/submit.post.ts).
--   * marketplace_activity: rewardRecipients' install events.
--   * marketplace_orders + marketplace_order_payouts: POST /api/marketplace/confirm reads
--     the order and its payout split and settles it, so no paid order could be confirmed.
--   * profile_posts: the DAO proposal's discussion post (proposals.ts afterSubmit).
--   * user_ip_blocks: POST /api/devices/block upserts with ON CONFLICT DO UPDATE, which
--     needs UPDATE even when nothing conflicts, so blocking an address always failed.
--   * chat_rooms + chat_room_presence: the public room snapshot
--     (server/api/public-room/[id].get.ts).
--   * bot_signals: the legacy bots sweep's retention delete.
--
-- Column grants, naming exactly the columns those routes select, filter, order by or
-- write, the way 0137 re-granted marketplace_assets to the API roles: `payload` stays
-- out, and a column added later stays ungranted until a route needs it. Every statement
-- is idempotent (a GRANT that is already held is a no-op).

grant select (id, root_id, author_id, published_at, unlisted)
  on table public.marketplace_assets to service_role;

grant select (asset_id, actor_id, kind, created_at)
  on table public.marketplace_activity to service_role;

grant select (id, buyer_id, asset_id, status, amount_usdc, seller_wallet, tx_signature)
  on table public.marketplace_orders to service_role;
grant update (status, tx_signature, paid_at)
  on table public.marketplace_orders to service_role;

grant select (order_id, kind, recipient_wallet, amount_usdc)
  on table public.marketplace_order_payouts to service_role;

grant insert (profile_id, body, kind, feed_listed)
  on table public.profile_posts to service_role;

grant update (user_id, ip, note)
  on table public.user_ip_blocks to service_role;

grant select (id, kind, title, description, cover_url, cover_kind, member_count, message_count, asset_count, created_at, creator_id)
  on table public.chat_rooms to service_role;
grant select (room_id, profile_id, last_active_at)
  on table public.chat_room_presence to service_role;

grant delete on table public.bot_signals to service_role;
