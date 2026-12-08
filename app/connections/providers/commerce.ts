// Commerce venues read with the user's own credentials, over the shared
// services proxy (POST /api/connections/services → server/utils/serviceRest.ts):
// Shopify (custom-app Admin API token on the store's *.myshopify.com host),
// WooCommerce (REST consumer key + secret on the store's own https URL), eBay
// (the developer app's client ID + secret, exchanged server-side for an
// application token: public marketplace data) and Etsy (app keystring +
// shared secret: public shops and listings). All READ-ONLY at the proxy:
// Shopify GraphQL refuses mutations, everything else is GET.

import { serviceRestProvider } from './lib/serviceRest'
import type { MarketProvider } from './lib/types'

/** Admin API version the adapter pings with; widgets may pass any version. */
export const SHOPIFY_API_VERSION = '2026-10'

export const shopify: MarketProvider = serviceRestProvider({
  id: 'shopify',
  name: 'Shopify',
  description: `The user's Shopify store through its Admin API (read-only; a custom-app token with read_* scopes). GraphQL (preferred): ctx.data.venueGet({ provider: 'shopify', path: '/admin/api/${SHOPIFY_API_VERSION}/graphql.json', params: { body: JSON.stringify({ query: '{ orders(first: 50, sortKey: CREATED_AT, reverse: true) { nodes { name createdAt totalPriceSet { shopMoney { amount currencyCode } } displayFinancialStatus } } }' }) } }) — mutations are refused. REST GETs also work: '/admin/api/${SHOPIFY_API_VERSION}/shop.json', '/orders.json' ({ status: 'any', limit: 250 }), '/products.json', '/customers.json', '/inventory_levels.json'.`,
  ping: { path: `/admin/api/${SHOPIFY_API_VERSION}/shop.json` }
})

export const woocommerce: MarketProvider = serviceRestProvider({
  id: 'woocommerce',
  name: 'WooCommerce',
  description:
    "The user's WooCommerce store (read-only REST API v3, consumer key with Read permission). ctx.data.venueGet({ provider: 'woocommerce', path: '/wp-json/wc/v3/orders', params: { per_page: 100, after: '2026-11-01T00:00:00' } }). Also '/wp-json/wc/v3/products', '/customers', '/coupons', '/reports/sales' ({ period: 'month' }), '/reports/top_sellers', '/reports/orders/totals'. Page with page/per_page (≤100).",
  ping: { path: '/wp-json/wc/v3/products', params: { per_page: 1 } }
})

export const ebay: MarketProvider = serviceRestProvider({
  id: 'ebay',
  name: 'eBay',
  description:
    "eBay marketplace data through the user's developer app (application token: public listings, no seller account data). Search: ctx.data.venueGet({ provider: 'ebay', path: '/buy/browse/v1/item_summary/search', params: { q: 'rolex submariner', limit: 50, sort: 'price', filter: 'price:[1000..20000],priceCurrency:USD' } }) → itemSummaries[{ title, price { value, currency }, condition, itemWebUrl }]. One item: '/buy/browse/v1/item/<itemId>'. Categories: '/commerce/taxonomy/v1/get_default_category_tree_id' ({ marketplace_id: 'EBAY_US' }). US marketplace.",
  ping: { path: '/commerce/taxonomy/v1/get_default_category_tree_id', params: { marketplace_id: 'EBAY_US' } }
})

export const etsy: MarketProvider = serviceRestProvider({
  id: 'etsy',
  name: 'Etsy',
  description:
    "Etsy public marketplace data (Open API v3 with the app's keystring + shared secret; read-only). Search listings: ctx.data.venueGet({ provider: 'etsy', path: '/v3/application/listings/active', params: { keywords: 'ceramic mug', limit: 100, sort_on: 'price' } }) → results[{ title, price { amount, divisor, currency_code }, num_favorers }]. A shop: '/v3/application/shops' ({ shop_name }) then '/v3/application/shops/<shop_id>/listings/active'; reviews: '/v3/application/shops/<shop_id>/reviews'. Orders and receipts need seller OAuth and are not available.",
  ping: { path: '/v3/application/openapi-ping' }
})

export const COMMERCE_PROVIDERS = { shopify, woocommerce, ebay, etsy }
