# Shopify, WooCommerce, eBay and Etsy (read-only)

Nexow's server attaches each connection's credentials to every call. All four
are **read-only**: nothing can be listed, priced, refunded or fulfilled through
them. Read them with `ctx.data.venueGet({ provider, path, params })`.
`history()` / `subscribe()` throw.

## Shopify (`provider: 'shopify'`)

To connect:
1. Create a **custom app** in the store admin with read scopes only
   (`read_orders`, `read_products`, `read_customers`, `read_inventory`…).
2. Paste its **Admin API access token** (`shpat_…`).
3. Paste the store URL `https://<store>.myshopify.com`. Other hosts are
   refused.

| Read | Call |
| --- | --- |
| GraphQL (preferred) | `path: '/admin/api/2026-10/graphql.json'`, `params.body = JSON.stringify({ query, variables })` — mutations are refused |
| Shop | `/admin/api/2026-10/shop.json` |
| Orders | `/admin/api/2026-10/orders.json` (`status: 'any'`, `created_at_min`, `limit` ≤ 250) |
| Catalog | `/products.json`, `/inventory_levels.json` (`location_ids`) |
| Customers | `/customers.json` |

## WooCommerce (`provider: 'woocommerce'`)

To connect:
1. In WooCommerce → Settings → Advanced → REST API, create a key with **Read**
   permission.
2. Paste the consumer key and secret.
3. Paste the store's public **https** URL. Private or local hosts and
   redirects are refused.

| Read | Path |
| --- | --- |
| Orders | `/wp-json/wc/v3/orders` (`after`, `status`, `per_page` ≤ 100, `page`) |
| Products | `/wp-json/wc/v3/products` |
| Customers | `/wp-json/wc/v3/customers` |
| Reports | `/wp-json/wc/v3/reports/sales` (`period`), `/reports/top_sellers`, `/reports/orders/totals` |

## eBay (`provider: 'ebay'`)

To connect, paste the **App ID (client ID)** and **Cert ID (client secret)**
of the user's eBay developer application. Nexow's server exchanges them for an
application token, so only **public marketplace data** is available, not a
seller's own orders. Searches use the US marketplace.

| Read | Call |
| --- | --- |
| Search | `/buy/browse/v1/item_summary/search` (`q`, `limit` ≤ 200, `sort: 'price'`, `filter: 'price:[10..100],priceCurrency:USD'`) |
| Item | `/buy/browse/v1/item/<itemId>` |
| Categories | `/commerce/taxonomy/v1/get_default_category_tree_id` (`marketplace_id`) |

## Etsy (`provider: 'etsy'`)

To connect, paste the app's **keystring** and **shared secret**. Etsy requires
both, joined into one header.

Only public data is available. Orders and receipts need seller OAuth.

| Read | Path |
| --- | --- |
| Search | `/v3/application/listings/active` (`keywords`, `limit` ≤ 100, `sort_on`) |
| Shop | `/v3/application/shops` (`shop_name`), `/v3/application/shops/<id>/listings/active`, `/reviews` |
| Listing | `/v3/application/listings/<id>` |

Prices are `{ amount, divisor, currency_code }`. The value is `amount / divisor`.
