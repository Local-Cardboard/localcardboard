# Links into a shop's own store: research for issue #210

Checked on 2026-11-05 against the vendors' own documentation (pages named under each system). No API was called and no storefront was read. Nothing here is a decision. Map: #205.

## Summary for Ronny

Short answer: it depends on the shop's system, and only Shopify gives us a clean answer.

1. **Shopify: yes to both.** The read-only key the shop issues can return each product's page address on the shop's online store. A "cart link" that puts the card in the shop's cart is a plain web address we can build ourselves from two numbers (the shop's address and the product's variant number). Both work only for products the shop has published to its online store.
2. **Square: partly.** Square does not hand out a product page link. It gives the shop's website address and a "permalink" piece for each item, but Square does not document how to join them into a product page address. There is no documented add-to-cart link. We could link to the shop's Square website at most.
3. **Lightspeed: depends on which Lightspeed.** Lightspeed's online-store product (eCom) gives a page "slug" but not a full address and no cart link. Lightspeed's in-store product (Retail X-Series) says nothing about web addresses in its product records. Its online store is a separate product (Ecwid) with its own access key.
4. **TCGplayer Pro: no.** TCGplayer says it is "no longer granting new API access". Pro shops do have a storefront address on TCGplayer and a Pro website, but we found no documented way for us to get a per-card link.
5. **A shop with no online store gets no link on any system.** A card can be in stock in the shop's inventory system and still have no page to link to.

## 1. Shopify

Access: the shop creates a custom app in its admin and gives us the Admin API token with read scopes. We need `read_products` ([access scopes][shopify-scopes]: `read_products` grants "`Product`, `ProductVariant`, `Collection`, `ResourceFeedback`"). Stock itself needs `read_inventory` ("`InventoryItem` `InventoryLevel`") and `read_locations` ("Location") on the same token. The access-scopes page does not explain how a shop-owner custom app is created; it only refers to an "existing admin-created custom app" and says "Legacy app types, such as private or unpublished apps, don't get new access scopes."

### Product page link

From the [Product object][shopify-product] (Admin GraphQL, "Requires `read_products` access scope"):

- `onlineStoreUrl`: "The product's URL on the online store. If `null`, then the product isn't published to the online store sales channel."
- `onlineStorePreviewUrl`: "The preview URL for the online store."
- `handle`: "A unique, human-readable string of the product's title." Letters, hyphens and numbers, no spaces. Used in the product's online store URL.
- `publishedAt`: "The date and time when the product was published to the online store." Nullable.

So the full storefront URL comes ready-made in `onlineStoreUrl`, or is `null` when the product is not on the online store. This field is the source of truth for "does this product have a page". The `read_publications` scope ("Publication fields on `Product`, `Collection`, and `ProductVariant`") is only needed to see other channels; we do not need it for `onlineStoreUrl`.

### Cart link

From the [create cart permalinks][shopify-cart] page:

```text
https://{shop}.myshopify.com/cart/#{variant_id}:#{quantity}(,...)
https://{shop}.myshopify.com/cart/70881412:1,70881382:1?storefront=true
```

- Numeric variant IDs. The Admin `ProductVariant.legacyResourceId` is "The ID of the corresponding resource in the REST Admin API", which is the numeric ID. `ProductVariant.id` is a "globally-unique ID" (a `gid://...` string; the page does not show its format, so taking the number at its end is an inference).
- `storefront=true` redirects "customers to the online store cart instead of the checkout page"; without it the link goes to checkout.
- "Cart permalinks cannot bypass storefront passwords." "Cart permalinks are a legacy feature." Shopify "still supports cart permalinks, but won't add new features to them."
- The same page lists as a poor fit "The store doesn't sell through the online store, a headless channel, or Shopify Catalog."
- The successor ([Cart and Checkout Permalinks][shopify-ucp]) uses `/buy/70881412:1` "on the endpoint from the store's `/.well-known/ucp` profile", accepts "Numeric variant IDs or variant GIDs", and is the default Shopify recommends. The page gives no full URL template and says the old format is for stores whose profile "doesn't list the `dev.ucp.shopping.permalink` capability".
- The shop domain: the pattern uses `{shop}.myshopify.com`. The shop's custom domain is not covered on these pages; whether `myshopify.com` links redirect to it is not documented here.

Caveats: a variant must be available on the online store for a cart link to work (the docs do not say this in one sentence; the "poor fit" line is the nearest). `ProductVariant.availableForSale` is "Whether the product variant is available for sale." Variants have no URL field ([ProductVariant][shopify-variant]); a link to a specific variant is the product URL plus a `?variant=<id>` query, which these pages do not document. Multiple locations: carts and the online store are store-wide, not per location; inventory is per location (`InventoryLevel`), so "in stock at the shop" and "available on the online store" can differ.

## 2. Square

Access: OAuth token or personal access token. Catalog reads need `ITEMS_READ` ("Applications using OAuth must have ITEMS_READ permission to read catalog objects", [Catalog API][square-catalog]). Site details need `ONLINE_STORE_SITE_READ` ([ListSites][square-sites]; "Square Online APIs are publicly available as part of an early access program").

### Product page link

- [`CatalogItem.ecom_uri`][square-item]: "Deprecated. A URI pointing to a published e-commerce product page for the Item." Square staff on the [developer forum][square-forum] (2025-07-14): "this field `ecom_uri` was never documented nor supported." A user asked on 2025-10-02 about the product sales-page link specifically; staff answer: "At this time there isn't any plan to change the current behavior." The forum is first-party staff speaking, not reference documentation.
- [`CatalogEcomSeoData`][square-seo] (`CatalogItem.ecom_seo_data`): `permalink`: "The SEO permalink used for the Square Online store." Also `page_title`, `page_description`.
- [`ListSites`][square-sites] / [`Site`][square-site]: `domain`: "The domain of the site (without the protocol). For example, `mysite1.square.site`."; `is_published`: "Indicates whether the site is published."; `site_title`.
- `CatalogItem.channels`: "A list of IDs representing channels, such as a Square Online site, where the item can be made visible or available." Read-only.

So the pieces (site domain, item permalink) exist, but no page documents how they combine into a product URL, and `ecom_uri` is deprecated and unsupported. A link to the shop's site root (`https://{domain}`) is the only fully documented one.

### Cart link

None found. [CreatePaymentLink][square-pay] "Creates a Square-hosted checkout page" for an ad hoc item or an order and needs `ORDERS_READ, ORDERS_WRITE, PAYMENTS_WRITE`. It is a new checkout, not the shop's existing online cart, and needs write permissions we should not ask for. Not a fit.

## 3. Lightspeed

Lightspeed sells three different systems. Which one a shop runs decides everything.

### eCom (C-Series, `api.shoplightspeed.com`)

Access: HTTP basic auth with a key and secret the shop issues (`-u {key}:{secret}`); the [Product page][ls-ecom-product] documents no scopes.

- [Product][ls-ecom-product]: `url`: "Product slug. {"url": "lookin-sharp-tee"}" (a slug, not an address); `fulltitle`; `visibility`: "hidden|visible|auto"; `isVisible`. "The product URL will not be affected by this, the product will keep its original URL" when the title changes.
- [Shop][ls-ecom-shop]: `subDomain`: "The subdomain of the shop. (shop.shoplightspeed.com)"; `mainDomain`: "The main domain of the shop."
- The docs give no product-page URL pattern. The `link` fields in responses point to API resources, not shop pages ([Variant][ls-ecom-variant]).
- Cart link: none documented ([Variant][ls-ecom-variant] has no add-to-cart URL).

So we could probably build `https://{mainDomain}/{url}.html`, but that pattern is not in the documentation (see uncertain list).

### Retail (R-Series, `api.lightspeedapp.com`)

- [Item][ls-r-item]: `publishToEcom`: "Specifies if the item will be published to Lightspeed eCom"; `listOnStore`: "Whether the item is listed to be sold online. This value cannot be set in the user interface." The ItemECommerce block is marked "These fields are not used by Lightspeed eCommerce". No URL or slug field. Scopes listed for Item: `employee:cfd`, `employee:register`, `employee:product_cost`, `employee:reports`, `employee:workbench`, `employee:customers`, `employee:admin`.
- Product link: only by going through the shop's eCom API above (the publish flag says the item is on eCom, the eCom product gives the slug). Cart link: none.

### Retail (X-Series, `{domain_prefix}.retail.lightspeed.app`)

- [Product record][ls-x-products] (`products:read`): fields `id`, `family_id`, `variant_name`, `sku`, `active`, `source`, `prices`, `codes`, and others. No URL or slug field. `active.ecwid` is "Whether the product is active on Ecwid e-commerce".
- X-Series online selling runs on Ecwid, a separate product with its own API.

### Ecwid (X-Series online store)

- [Search products][ecwid-products] (scope `read_catalog`): `url` is the link to the product details page on the storefront ("affected by page slug settings: customSlug has the highest priority, and if it's empty ... autogeneratedSlug is used"); `enabled`: "Defines if the product is enabled and visible on the storefront."; `baseUrl` query sets the base URL, "if omitted, the store's main URL is used". `sku` ties it to the X-Series product.
- This is a full storefront URL, but it needs a second key (from Ecwid, not Lightspeed), and matching to a Lightspeed product is by SKU. Whether Ecwid has a documented add-to-cart URL was not checked (page was read to 100,000 of 132,131 characters).

## 4. TCGplayer Pro

- The [API getting-started page][tcg-start]: "We are no longer granting new API access at this time." So there is no partner route for us. Whether a shop that already holds a key could share it is not addressed there.
- Sellers have a storefront: "each seller now has a unique URL on the TCGplayer Marketplace", and "Share unique links for individual listings ... Link to filtered views of your storefront to showcase inventory by game or set" ([seller blog][tcg-blog]). No URL pattern is documented. A search summary of TCGplayer's help center says Pro sellers "automatically qualify for a Pro Website" (page not fetched; the help-center article we tried returned 403).
- A link to a seller's TCGplayer storefront would send players to TCGplayer, not to "the shop's own online store". It is also unclear whether per-listing links are available to anyone but the seller. The price-credit rule in CLAUDE.md would apply.
- Not a "read-only store access" route anyway: architecture §5 lists TCGplayer Pro shops under spreadsheet export.

## 5. Summary table

| System | Product page link | Cart link | Field or pattern | Scope or access | Caveats |
| --- | --- | --- | --- | --- | --- |
| Shopify | Yes | Yes, legacy but supported | `Product.onlineStoreUrl`; `https://{shop}.myshopify.com/cart/{variantId}:{qty}` (`?storefront=true` for cart page) | `read_products` | `null` URL = not on online store; password-protected stores block permalinks; successor `/buy/` format needs `/.well-known/ucp`; stock is per location, store is not |
| Square | Not documented | No | `ecom_seo_data.permalink` + `Site.domain` (join rule undocumented); `ecom_uri` deprecated | `ITEMS_READ`, `ONLINE_STORE_SITE_READ` (early access) | Square Online only; staff say `ecom_uri` was never supported |
| Lightspeed eCom (C-Series) | Probably (slug + domain, pattern undocumented) | No | `Product.url` + `Shop.mainDomain` | shop-issued key and secret; no scopes documented | hidden products (`visibility`); `.html` suffix not in docs |
| Lightspeed Retail R-Series | Only via eCom API | No | `publishToEcom`, `listOnStore` flags only | OAuth `employee:*` | Item has no URL field |
| Lightspeed Retail X-Series | Only via Ecwid | No | `active.ecwid` flag only | `products:read` | Ecwid is a second integration |
| Ecwid | Yes | Not checked | `Product.url` | `read_catalog` | `enabled` must be true; matched by SKU |
| TCGplayer Pro | Seller's own TCGplayer storefront only | No | none documented | no new API access | Links to TCGplayer, not the shop's store |

## 6. Uncertain

- **Shopify:** whether a numeric variant ID is just the digits at the end of the `ProductVariant.id` GID (inferred from `legacyResourceId`); whether `{shop}.myshopify.com/cart/...` redirects on shops with a custom domain; the exact `?variant=` product link format; whether a cart link to an unpublished product fails cleanly. The Product page fetch was truncated at 100,000 of 144,904 characters, so later notes on scopes or publications could have been missed.
- **Square:** the product page URL pattern (no document gives it); whether `ecom_seo_data.permalink` is filled for every item; whether `ecom_uri` still returns data. The forum replies are staff comments, not reference docs.
- **Lightspeed eCom:** the product page URL template; scopes (the page lists none); whether `mainDomain` is empty for shops on `shoplightspeed.com` subdomains.
- **Lightspeed X-Series:** we did not read the "Inventory and Products" guide or the retailer endpoint (a 2020 changelog mention of a "Store URL" was seen only in a search snippet).
- **Ecwid:** add-to-cart URL; whether Lightspeed shops always have an Ecwid store.
- **TCGplayer:** whether any Pro-seller-side API or a documented storefront URL pattern exists.
- Quotes come from a page-reading tool that summarises pages, so wording could differ slightly from the live page. Search results were used only to find pages.

[shopify-product]: https://shopify.dev/docs/api/admin-graphql/latest/objects/Product
[shopify-variant]: https://shopify.dev/docs/api/admin-graphql/latest/objects/ProductVariant
[shopify-scopes]: https://shopify.dev/docs/api/usage/access-scopes
[shopify-cart]: https://shopify.dev/docs/apps/build/checkout/create-cart-permalinks
[shopify-ucp]: https://shopify.dev/docs/apps/build/checkout/cart-permalinks
[square-item]: https://developer.squareup.com/reference/square/objects/CatalogItem
[square-seo]: https://developer.squareup.com/reference/square/objects/CatalogEcomSeoData
[square-sites]: https://developer.squareup.com/reference/square/sites-api/list-sites
[square-site]: https://developer.squareup.com/reference/square/objects/Site
[square-catalog]: https://developer.squareup.com/docs/catalog-api/what-it-does
[square-pay]: https://developer.squareup.com/reference/square/checkout-api/create-payment-link
[square-forum]: https://developer.squareup.com/forums/t/ecom-uri-deprication-alternative/23212
[ls-ecom-product]: https://developers.lightspeedhq.com/ecom/endpoints/product/
[ls-ecom-shop]: https://developers.lightspeedhq.com/ecom/endpoints/shop/
[ls-ecom-variant]: https://developers.lightspeedhq.com/ecom/endpoints/variant/
[ls-r-item]: https://developers.lightspeedhq.com/retail/endpoints/Item/
[ls-x-products]: https://x-series-api.lightspeedhq.com/reference/listproducts
[ecwid-products]: https://docs.ecwid.com/api-reference/rest-api/products/search-products
[tcg-start]: https://docs.tcgplayer.com/docs/getting-started
[tcg-blog]: https://seller.tcgplayer.com/blog/showcase-your-business-with-seller-storefronts
