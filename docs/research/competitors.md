# Competitors and local card-shop search: market & UX research

Compiled on 2026-11-24 (Chicago time) from two multi-provider research rounds commissioned by Ronny:

1. **Market & community research (3 providers: Claude, Gemini, ChatGPT):** competitor discovery across the US, Canada, UK/EU, Australia/NZ, Asia, GitHub, and Discord, plus Reddit pain-point mining across `r/magicTCG`, `r/EDH`, `r/mtgfinance`, `r/Pauper`, `r/BudgetBrews`, `r/Magicdeckbuilding`, `r/CompetitiveEDH`, `r/TCG`, `r/localgamestore`, and `r/tulsa`.
2. **Live guest browser teardowns (3 providers + 6 captured desktop screenshots):** hands-on click-throughs on 2026-11-24 against Tulsa ZIP `74135` (`Sol Ring`, `Rhystic Study`, `id<=ub t:instant usd<5`, a 10-card Commander list, and direct Tulsa storefronts), plus international UX reference sites. Desktop widths were ~1,280–1,350 px; one run tested narrow mobile at 500 px (the other two could not resize to ~390 px and marked mobile unverified). No accounts were created, no orders placed, and no CAPTCHAs or bot gates bypassed. Local Cardboard itself never scrapes storefronts (`AGENTS.md`, `docs/architecture.md` §5).

**Nothing here is a decision.** Existing UI details in §6 are recorded strictly as **field reference** for what players try to do and what fails in practice — never as templates or components to copy.

---

## Summary for Ronny

1. **Four planned features are already table stakes in 2026.** Two live US scrapers (**YesTCG** and **InStock.cards**) each read roughly 1,800 public storefronts, Tulsa included. Scryfall syntax (`InStock.cards`), Moxfield import (both), free account-free search (everyone), and a "no paid ranking" claim (`InStock.cards`, `MtgSingles`, `LocalCardFinder`) no longer differentiate a site on their own.
2. **Nobody is built on shop consent — and scraping visibly breaks in Tulsa.** In live tests on 2026-11-24, **Trade Routes** (Tulsa's top-rated singles shop) had 4 Near Mint *Rhystic Study* printings in stock starting at **$69.31** and 60 *Sol Rings* from **$0.50**. Neither YesTCG nor InStock.cards surfaced a single copy. Trade Routes' public Shopify titles omit set names, hiding variant detail behind Shopify metadata that a consented read-only Shopify app reads cleanly.
3. **Shop consent only beats scrapers if we ship the payoff of consent.** Cold outreach failed both because there was no live site to show and because shop owners fear solo-dev write access, sync bugs, buyout bots, and future commissions. Consent unlocks what scrapers cannot build: exact ID-keyed printing/finish/condition truth, honest offline/bulk shop profiles, pickup readiness (`Open now` + turnaround), **Spike Shield** (anti-buyout guard), and weekly **Unmet Local Demand** reports.
4. **Visual craft and plain-spoken transparency are a trust moat, not vanity.** YesTCG's `r/magicTCG` launch drew a 0.48 upvote ratio, with top comments blasting `"AI vibe coding slop"` and `"an affiliate link generator"`. Shop owners also voiced distrust of `"vibe coded"` tools. Visually, competitors cluster into dark SaaS price tables, generic blue-and-white SaaS, or heavy-handed gimmicks — leaving a warm, calm, editorial card-shop aesthetic (`DESIGN.md`: Texturina + Commissioner, uncropped card art, zero ads) wide open.
5. **Local wins on speed, skipping shipping on cheap cards, and certainty before the drive — not lower sticker prices.** After Reddit pushback, YesTCG's founder revised his pricing comparison to roughly **+45% above TCGplayer low on $2–$5 cards and +20% on $5–$20 cards** (cheaper locally only above $100). Players still choose local when a $1–$5 staple costs ~$1.50 in online shipping/fees per seller and takes 1–5 weeks.
6. **A mandatory shop listing fee conflicts with coverage and no-paid-ranking.** Every US rival is free to shops; the only proven shop-paid model abroad (Snapcaster) sells sponsored slots that hijack price sorts. Charging shops just to appear shrinks coverage (the #1 player complaint). Keep basic stock listings free; test charging later only for optional shop workflow/intelligence once foot traffic is measured, or transparent gap-fill referrals for cards zero local shops stock (subject to Scryfall, Moxfield, and Wizards Fan Content terms).
7. **Macro risk to watch:** In April 2026, TCGplayer launched per-seller **Shop** tabs and already hosts ~59% of the storefronts YesTCG reads (`987 / 1,687` in YesTCG's sample). Adding a ZIP/distance filter would clone most scraper search overnight. Neutral, multi-platform shop partnerships and local pickup workflows are what TCGplayer cannot easily copy.

---

## 1. Competitive landscape

The ecosystem splits into direct local/regional singles aggregators, synced marketplaces, static directories (zero live stock), and power-user scripts/bots.

| Tool | Region & status (Nov 2026) | How it gets stock | Monetization | Key capabilities & weaknesses |
| --- | --- | --- | --- | --- |
| **[YesTCG](https://yestcg.com)** | US (242 metros; ~1,800+ live of 5,844 listed); active | Live queries/scrapes across TCGplayer Pro, Shopify/BinderPOS, TCGplayer Marketplace, Crystal Commerce, Square, ShadowPOS, Mana Pool, WooCommerce; volunteer Raspberry Pi proxy network; refuses shop-submitted prices | TCGplayer affiliates; `$4.99/mo` Pro; city-exclusive `Featured Store` pin & blocking loading-screen ad; aggregate data sales | Multi-game; list search; Moxfield import; UB reskin grouping (`Stay with Me` → `Rhystic Study`); alerts; Discord bot. **Gaps:** Scryfall query crashes; Tulsa list search broke (`0/10`) or lacked totals; `77d`-stale prices labeled "live"; misses 4 of 11 online Tulsa shops. |
| **[InStock.cards](https://instock.cards)** | US + limited Canada (~1,800+ shops, 50 mi); active | Live storefront reads cached 1 hr (Shopify/BinderPOS, TCGplayer Pro, Crystal Commerce, BigCommerce, TCGplayer, Mana Pool, Noble Knight); no shop install | Free (5-shop search cap); Patreon `$5/$10/$20` unlocks 10 shops & 50 alerts; Impact affiliates; no display ads | Native Scryfall syntax with streaming progress; Moxfield/Archidekt/TappedOut decklists; exact Shopify variant links. **Gaps:** Strips set/collector #/finish/condition; mismatched art; fuzzy `Solemn Offering` outranks `Sol Ring`; misattributes winning shops in decklist summary; month-long TCGplayer Pro outage reported on Reddit. |
| **TCG Local** (`tcglocal.me`) | US; **dead** (Cloudflare 502; `.com` down) | Shopify public APIs (100-item cap without opt-in) | Free, no ads | Weekend project (May 2025); shows fragility of unmonetized hobby scrapers. |
| **[Snapcaster](https://www.snapcaster.ca)** | Canada (~105 active shops); active (4+ yrs) | Scrapes/indexes Canadian shops (Shopify Sync app + platform scrapers) | Store sponsorship tiers (`CA$300–$350/mo`+); promo codes; Pro ad-free tier (100-card vs. 10-card free cap); 3.5% beta marketplace fee | Direct Shopify add-to-cart links; colored condition pills; 8 games. **Gaps:** Up to 7 of first 10 results are ads/sponsored, breaking `Price (Asc)`; Art Series cards hijack cheapest sort; no multi-store split optimizer; dropped buylist comparison due to stale data. |
| **[TCG Marketplace](https://tcgmarketplace.ca/mtg)** | Canada (170–190+ shops); active (Aug 2026) | Broad scraping + 38 Shopify partners | Free, ad-free; UTM referrals & partner promos (sign-in gate) | Free 150-card multi-search; **Balanced / Lowest / Fewest** plans with plain-English delta copy; cascading cart; Shopify cart permalinks. **Gaps:** Excludes shipping from plans; no collector numbers; `Qty 0` mixed in; modal `z-index` bug. |
| **[MTG Shopper AU](https://mtgshopperau.com)** | Australia (65 shops); active | Nightly fetch with per-shop freshness age (`54m`, `23h`) | Free; zero ads or affiliate revenue | Best-in-class decklist solver controls: shipping-inclusive 1/2/3-order tabs, max orders, condition floor, unknown-qty fallback, pin-a-printing gallery, Shopify cart links. **Gaps:** No standalone single-card search; heavy filter wall on mobile; partial 429 failure still labeled `"Cheapest"`. |
| **[MTG Basket](https://mtgbasket.co.nz)** | New Zealand (36 shops + Fetch P2P); active | Daily index + live resolution | Free; voluntary tips + TCGplayer affiliate | Per-shop **`pick up · free`** toggles; inline printing switcher ranked by shipping-adjusted basket impact; shareable `/basket/` URLs. **Gaps:** `Recalculate` after excluding a shop silently wipes pinned printings; condition defaults to `Any`; sticky total bar covers ~20% of mobile screen. |
| **[Card Stars](https://www.cardstars.com.au)** | Australia; active (Vercel bot gate blocked 1 of 3 runs) | Unified LGS POS/inventory SaaS (`cardstars.com.au/for-stores`) + marketplace | Free base POS; modular monthly add-ons (`$30–$60/mo`); 6% marketplace fee | Tactile browsing (*The glass cabinet*, *The bin* + shuffle); postage-aware plain-English deck split; 50-printing switcher. **Gaps:** Phantom stock on search tiles; unlabeled `$199` `Gold Class` upsells; silent `DMG` picks. |
| **[Mana Pool](https://manapool.com)** | US (+ Canada filter); active, fast-growing | Open seller API (SortSwift, ShadowPOS, Crystal Commerce, Shopify, TCGTracking) | 5% seller fee (`$50` cap, 0% on shipping) + `~4.2%` buyer singles fee shown explicitly | High visual craft; clean card-family vs. printing split; instant Lowest/Fewest/Balanced optimizer + shareable deck URLs. **Gaps:** National mail-order (no local pickup flow); broken Seller Directory map (~650 px void) with no ZIP filter; optimizer silently populated a cart before confirmation. |
| **TCGplayer / Pro** | US (eBay-owned); dominant | Merchant portal, CSV, legacy APIs (public API closed to new devs) | Marketplace `10.75%`–`13.25%+$0.30` (`$75` cap Feb 2026); Direct `50%` on `<$2.50` (Jun 2026); Pro `2.5%` shipped online, `0%` in-store pickup/kiosk | Powers ~59% of online US LGS storefronts in YesTCG's sample (`664` Pro + `323` Marketplace of `1,687`). Added per-store **Shop** tab in Apr 2026; no ZIP/distance filter yet. Individual Pro storefronts have no mass entry and rough mobile UX. |
| **LGS Market** | US; beta/pre-launch (Nov 2026) | Direct inventory sync from SortSwift POS | TBD (free sync slot in beta) | Watch closely: only US POS-fed cross-store marketplace found, limited to SortSwift shops. |
| **Other regional & adjacent** | Global; mixed | Varies | Varies | **ANZ:** `MtgSingles.co.nz`, `Deck Scout` (live API pulls), `TCG Snoop`, `ScryMarket`, `Fetch TCG` (5–1,000 km local pickup filter), `MTG Compare` (global, checkout-measured shipping; singles scope conflicted between reports). **UK/EU:** `Compare the Magic` (20 UK shops); Cardmarket & CardTrader Zero dominate EU (Cardmarket bans €0 local pickup shipping). **Asia/LatAm:** `Gishath Fetch` (Singapore, strongest open-source multi-tier scraper), `LigaMagic` (Brazil). **Directories (no stock):** `LocalCardFinder`, `CardsNearby`, `LGS Finder`, `Wizards Locator`, `TopDeck.gg`, `PlayIRL.gg`. |

**Open-source & Discord gap:** The most-starred open-source aggregator (`Gishath Fetch`) has 8 GitHub stars. **No public Discord bot answers "which nearby shop has card X in stock"** (existing bots check global prices or big-box sealed drops). Power-user tool `Deck Lotus` points to an unserved in-store habit: a mobile **Found / Skip** checklist paired with online gap-fill.

---

## 2. Tulsa live audit (ZIP `74135`, Nov 24, 2026)

Cross-referencing [data/shops.json](../../data/shops.json) (15 Tulsa-metro shops with verified hours and weekly Magic events) against live browser runs on YesTCG, InStock.cards, and direct storefronts:

| Tulsa-area shop | In `shops.json`? | YesTCG (`74135`) | InStock.cards (`74135`, 5-shop free cap) | Direct check & notes |
| --- | --- | --- | --- | --- |
| **Trade Routes** (Tulsa) | Yes (Shopify) | Directory only (**no live stock**) | Listed (`0.8 mi`); **0 live results** across batches | **4 NM Rhystic Study** (`$69.31`, `$70.07`, `$84.73`, `$109.75` Showcase) + **60 Sol Rings** (`$0.50`–`$42.23`). Consensus #1 singles shop on `r/tulsa` (`5.0★ / 1,635` reviews). Closed Tuesdays. |
| **Board Wipe** (Owasso) | Yes (Shopify) | Live: Sol Ring `$1.65–$1.95`, Rhystic `$106.90` Showcase | Live: Sol Ring `$1.75`, Rhystic `$106.90` | Direct product page confirmed **pickup usually ready in 1 hour** — neither aggregator showed this. YesTCG `$1.65` Sol Ring was `$1.85` live. |
| **Safe Room Games** (Tulsa) | Yes (TCGTracking) | Live: Sol Ring `$1.64–$5.25`, Rhystic `$73.63` LP & `$112.37` | Live: Sol Ring `$6.35`, Rhystic `$73.63`, decklist | Bulk bins noted on `r/tulsa`. YesTCG linked `$1.64` copy to nationwide Mana Pool listings without filtering to Safe Room. Closed Mondays. |
| **Brick & Board** (Glenpool) | Yes (Shopify) | Live badge, but returned `"Couldn't read stock"` | Live: Sol Ring `$1.98` | ~126k MTG singles on Shopify (per Gemini audit). |
| **Dragonslayer Games** (Tulsa) | Yes (TCGplayer Pro) | Live: Sol Ring `$9.99–$319.99` (Surge Foil), decklist | Live: Sol Ring `$10.00`, decklist | Closed Mondays. InStock showed `$10.00` identically across Sol Ring and bulk commons in syntax query. |
| **Dice Addiction** (Tulsa) | Yes (TCGplayer Pro) | Live: Sol Ring `$2.00–$20.00`, decklist hits | Live: decklist hits (`Bowmasters`, `Cyclonic Rift`) | Direct TCGplayer Pro storefront returned **403** in one browser and **0 online stock** on Sol Ring & Rhystic Study in two others; broken `Categories` nav; `Help` links to TCGplayer merchant admin docs. |
| **Planar Games** (Tulsa) | Yes (TCGplayer) | Directory only (**no live stock**) | Live: Sol Ring `$2.00`, 3 decklist wins | InStock's decklist summary erased Planar's 3 winning cards and rolled them into Safe Room Games. |
| **Oinkers Island** (Broken Arrow) | Yes (TCGplayer Pro) | Live badge; 0 hits on test singles | Listed (`6.7 mi`); syntax hits + fuzzy `Solemn Offering` | Famous on `r/tulsa` for `$1–$3` bulk bins. Two addresses (events note in `shops.json`). |
| **Black Cat Gaming** (Sperry) | Yes (TCGplayer Pro) | Directory only | Listed (`14.4 mi`); 0 hits on test singles | Open until 2:00 AM Thursdays. |
| **Chronoforge** (Broken Arrow) | Yes (Shopify) | Directory only | Not in 12-shop picker | Shopify shop already in `shops.json`. |
| **Wizards Asylum** (Tulsa) | Yes (no online stock) | Directory only | Not listed (only Norman store listed) | Offline staple; `r/tulsa` praises its singles selection. |
| **2d6 Games**, **The Card Vault**, **The Gaming Hoard**, **YesterPlay**, **Top Shelf Hobbies** | Yes (5 shops) | Directory only / unlisted | Not in picker | Offline or unindexed by US scrapers. |
| **Legion TCG** (Broken Arrow), **OMG Lounge** (Owasso) | **No** (verify) | Not listed | Not listed | Newer shops actively recommended on `r/tulsa` (Nov 2026); Legion TCG runs a custom storefront. |

*(Outer-metro shops YesTCG also indexes live: **Mithril Adventures** in Okmulgee and **S & S Sports Cards** in Broken Arrow; InStock.cards also lists GeekyGami's and Paper Games in Bartlesville.)*

### Key Tulsa test takeaways

* **Day-1 Tulsa wedge:** Four shops already in [data/shops.json](../../data/shops.json) run on **Shopify** (**Trade Routes**, **Brick & Board**, **Board Wipe**, **Chronoforge**). Landing 2–4 of them via a consented read-only Shopify app immediately delivers live Trade Routes stock (which neither US scraper can read) and beats YesTCG on Tulsa's single best singles counter.
* **Real Tulsa *Rhystic Study* spread:** `$69.31` NM (Trade Routes, invisible to both scrapers) → `$73.63` LP (Safe Room) → `$106.90` NM Showcase (Board Wipe).
* **Universes Beyond reskins matter locally:** Both Trade Routes (`$109.75`) and Board Wipe (`$106.90`) stocked Final Fantasy's *Stay with Me* reskin of *Rhystic Study*. Supporting Scryfall `flavor_name` matching prevents hiding valid local copies.
* **Direct Tulsa storefront friction is severe:** Trade Routes has zero set/collector text on its grid or product pages, truncates `Near Mint / N...` (hiding foil vs. nonfoil), displays a stale `"FEBRUARY EVENTS"` banner in November, and hides pickup/shipping rules until checkout. Neither aggregator nor either storefront tells a player pickup turnaround before leaving home.

---

## 3. What players want (and complain about most)

Synthesized from Reddit launch/discussion threads and live teardown evidence:

1. **Certainty before the drive (top theme).** Players stop visiting shops with week-long pull queues (`589` upvotes: *"if I wanted to wait a week for cards, I could order them online"*), hidden counter-looked-up prices, or unindexed stock that wastes a 30–60 minute drive. Time saved replacing 8–10 open shop tabs is the #1 praised benefit when an aggregator works.
2. **Missing local shops (#1 aggregator complaint).** Players bounce immediately when their go-to shop is omitted or silently dropped behind a free-tier shop cap.
3. **Exact printing, finish, condition, and language truth (#1 aggregator bug & wish).** Conflating `$0.11` copies with `$30` promos, comparing a `$160` Secret Lair *Sol Ring* against a `$7` benchmark (`+2,728%`), or returning a *Flesh & Blood* *Brainstorm* or non-playable Art Series card as the cheapest copy kills trust fast. Top filter requests: exact printing/art/foil treatment, condition-first sorting (LP+/NM floor), and English-only default.
4. **Whole-decklist planning (35–100 cards) with minimal stops.** Players rarely drive across town for one card; they want to finish a Commander or Pauper list before Friday night. Fewest-stops vs. cheapest tradeoffs and cascading coverage are the most-praised features in 2026 Canadian/ANZ threads.
5. **Opaque pickup rules and split warehouse stock.** "In stock" online often means an off-site warehouse (2–4 business days), another store location, a `$5–$10` pull minimum, or no walk-in counter pulls. Players also dislike calling ahead or wondering if sending a list to multiple shops breaks etiquette.
6. **The cheap-staples & bulk-box paradox.** Local buying wins hardest on `$0.25–$5` staples needed tonight (avoiding `~$1.50` online shipping/fees per seller) — the exact cards shops skip digitizing because sorting labor doesn't pay. Players love organized, flat-priced bulk bins and hate register re-pricing at TCGplayer Mid after doing the digging themselves; many build manual spreadsheets grouped by set before visiting bulk shops.
7. **Freshness and silent failures.** Stale stock, month-long platform outages (InStock's TCGplayer Pro drop), and unannotated prices erode repeat use.
8. **Browsing one shop's whole catalog.** Repeatedly requested on YesTCG (declined as "not on the roadmap") and capped on InStock. Our `shop:` search word and Postgres index already support this natively.
9. **Transparency on money and craft.** Players tolerate transparent affiliate links or local ads when results stay honest, and harshly reject hidden affiliate traps, sponsored pins inside price sorts, crypto links, and sloppy "vibe-coded" UIs.
10. **Local restock alerts and trade-in visibility.** Wanted for singles (sealed restock alerts drew anti-scalper backlash). Per-card buylist aggregators fail because shop buylists go stale (Snapcaster dropped theirs), but static local trade-in policy comparisons (e.g., Trade Routes' `65%` cash / `+20%` store credit on `$5+`) stay useful without going stale.

*Gap to verify:* In aggregator threads, **no player specifically asked an aggregator for holds/reservations**; what they asked shops for was fast decklist pulling. Validate pull-request demand directly with Tulsa owners and players before building it.

---

## 4. What shop owners fear (and what makes them partner)

1. **Broken, expensive, lock-in singles software.** BinderPOS paused new sign-ups (2025/2026) and existing shops report broken catalogs and unresponsive support. Crystal Commerce is aging and shrinking (~10% YoY in Q3 2026 per StoreLeads). SortSwift (`$0–$499/mo`) drew complaints over ~90% sync reliability and updates breaking inventory. General retail POS tools (Shopify POS, Square, Lightspeed) choke on MTG's `1M+` variant SKUs, forcing "dual-POS split brain" (Square/Shopify at the register + separate singles tool) and oversells.
2. **Inventory desync and "ghost stock" trauma.** Double-selling a card across TCGplayer and the shop counter costs fees, cancellations, and multi-week manual recounts. Because of this, **owners are deeply wary of any solo-dev tool that writes to their inventory** (*"too much on the line... at the mercy of a single dev"*).
3. **TCGplayer fees, closed API, and platform resentment.** Standard TCGplayer Marketplace fees (`10.75%`–`13.25%+$0.30`, `$75` cap since Feb 2026) and Direct fees (`30–34%` effective, `50%` on `<$2.50` since Jun 2026) crush singles margins, while public API access is closed to new developers. In-store walk-in sales pay only ~2.5–2.9% card processing (and `0%` TCGplayer fee on direct Pro website/kiosk local pickup) and convert into high-margin sleeves, dice, snacks, events, and trade-ins.
4. **Sorting and counter-pull labor.** Sorting sub-$2 cards rarely pays minimum wage, and pulling 60-card walk-in lists during peak hours stalls staff — especially when a player walks away over price.
5. **Three reasons owners resist aggregators:**
   * *Price-first race to the bottom:* brick-and-mortar shops carry `$6,000+/mo` rent/playspace overhead and cannot match basement online sellers ("bare shelves within days").
   * *Speculator buyout bots:* when a card spikes overnight and a shop's repricer lags, aggregators expose stale prices to buyouts below replacement cost.
   * *Fear of future middleman fees:* owners assume "free" aggregators will pivot into fee-taking marketplaces (Snapcaster launched a 3.5% beta marketplace after owners asked on launch day).

### Consented inventory routes by platform

Complements [shop-store-links.md](shop-store-links.md) with 2026 ecosystem facts:

| Inventory system | Share in YesTCG's US sample (`1,678` shops) | Consented read-only route for Local Cardboard |
| --- | --- | --- |
| **Shopify** (standalone, BinderPOS, Storepass, TCG Sync) | `523` (31.2%) | **Strongest.** Read-only Shopify app (via Shopify's Dev Dashboard — legacy admin-created custom apps ended Jan 1, 2026) with `read_products`, `read_inventory`, `read_locations`, webhooks, metafields/SKUs, and direct variant/cart permalinks. BinderPOS exports also carry Scryfall IDs. |
| **TCGplayer Pro & Marketplace** | `664` Pro (39.6%) + `323` Marketplace (19.2%) | **Weakest.** Public API closed to new devs; API terms bar competing products and mixing prices. Realistic consented path: scheduled or manual CSV export keyed by TCGplayer product IDs. |
| **Crystal Commerce** | `103` (6.1%) | Partner API not publicly documented; public JSON API is alpha with no inventory endpoints. Fallback: CSV export. |
| **Square** | `33` (2.0%) | Clean OAuth read-only `INVENTORY_READ` + `ITEMS_READ` per location; no documented per-product storefront URL (`shop-store-links.md`). |
| **Mana Pool** | `14` (0.8%) | Seller API (details unverified) and Mana Pool CSV exports. |
| **SortSwift / TCGTracking / Lightspeed** | Smaller / emerging (e.g., Safe Room uses TCGTracking) | SortSwift sells a `$12.99/mo` Inventory API add-on; TCGTracking's open API covers catalog, not shop stock; Lightspeed varies by C/R/X-Series (`shop-store-links.md`). |

*Key technical advantage of consent:* Partner exports from Shopify/BinderPOS, TCGplayer CSVs, and scanner tools carry **Scryfall IDs or TCGplayer product IDs**, mapping cleanly to exact printings in our database instead of guessing from storefront titles.

---

## 5. Table stakes vs. botched vs. white space

| Tier | Capabilities | Implications for Local Cardboard |
| --- | --- | --- |
| **Table stakes** *(expected on day 1)* | Search nearby shops in a search area; free 100+ card decklist import (Moxfield + paste); Scryfall search syntax; free account-free search; honest non-paid ranking. | Necessary to be taken seriously, but none of these wins Tulsa by itself. |
| **Botched by incumbents** *(huge quality opening)* | Exact printing/collector #/finish/condition/language matching; UB reskin (`flavor_name`) grouping; excluding `extras`/Art Series/other games; per-shop freshness timestamps & distinct offline/unavailable states; working variant click-throughs; no silent shop caps or broken sorts; plain-spoken monetization. | Our data model (`card` → `printing` → `stock line`, `lastUpdated`, `extras` excluded by decision 55, in-stock default by decision 60) solves most of these structurally. |
| **Unsolved white space** *(what scraping cannot do)* | **1. Offline & non-online shops** (~half of LGSs) via consented exports plus structured **Bulk-Bin & Trade-In Policy profiles** and a mobile **Set-Grouped Bulk-Digging checklist**.<br>**2. Pickup Readiness layer:** `Open now` (already in `src/lib/schedule.ts`), pickup turnaround (in-case vs. 1-hour vs. warehouse), pull minimums, and direct fee-free shop links.<br>**3. Fewest-Stops Local Drive Optimizer** (1–3 local stops + pin/exclude persistence + optional online gap-fill for cards zero local shops carry).<br>**4. First-class Single-Shop Catalog Browse** (`shop:` + full Scryfall syntax, uncapped).<br>**5. Spike Shield (Anti-Buyout Guard):** auto-flag/suppress shop prices lagging our nightly MTGJSON Market Price by >25–30% on `$10+` cards and notify the shop.<br>**6. Weekly Unmet Local Demand Report:** anonymized top out-of-stock local searches sent to partner shops as free buylist intelligence.<br>**7. Optional Shop-Controlled Pull Requests** (validate with owners first) and a **Public Local-Stock Discord Bot**. | Aligns player convenience directly with shop profitability and turns owners into advocates rather than defensive scrape targets. |

### Five strategic tensions to resolve deliberately

1. **Launch-day coverage:** Launching Tulsa with 1–2 stock-connected shops looks weaker than YesTCG's 8 live shops unless we secure 3–4 strong anchors first (especially **Trade Routes** + **Brick & Board** + **Board Wipe**) *and* make all 15+ Tulsa shops genuinely useful via Open Now, weekly events, bulk-bin profiles, and trade-in policies.
2. **Shop fees vs. "never ranked by who pays":** If only paying shops appear, coverage collapses. Keep basic stock listings free; measure attributable traffic (direction clicks, outbound links, pull requests) during the free pilot before testing optional paid shop workflow/intelligence tiers.
3. **Partner freshness vs. scraped freshness:** A Shopify webhook feed beats scrapers on freshness; a weekly TCGplayer Pro CSV lags an hourly scraper. Honest `lastUpdated` timestamps per shop (decision 80) make the difference transparent.
4. **The cheap-staples paradox:** Players want `$0.25–$5` staples locally, while shops refuse to catalog sub-$2 bulk. Partnerships cannot invent uncataloged data — bulk-bin attributes and set-grouped digging checklists are the realistic bridge.
5. **Showing shop price vs. market price:** Players want market context; shops fear unfair comparisons to online lows. Decide explicitly with Tulsa owners how local prices sit beside Market Price (e.g., ranking by distance/pickup readiness rather than "% vs. TCGplayer low", plus Spike Shield protection).

---

## 6. Field reference: existing UI approaches and anti-patterns

> **Scope note:** This section records how existing sites handle player jobs and where they fail. It is **field reference only — not a UI spec or pattern library to copy.** Local Cardboard's look and layouts are designed from scratch in Paper (`DESIGN.md`, Texturina + Commissioner, shadcn/ui + ui-sdk per decision 89).

### Visual field map (observed in captured screenshots)

Every tested site fell into one of three crowded visual buckets:

1. **Dark SaaS price-table sprawl** (*YesTCG*, *Snapcaster*): Tiny ~36 px thumbnails, flat slate rows, neon badges, and ad/sponsored chrome pushing real stock down the page.
2. **Generic blue-and-white SaaS** (*TCG Marketplace Canada*, *Mana Pool*): Clean, legible, and functional — and visually interchangeable with a generic Tailwind/shadcn dashboard, carrying zero tabletop or local-shop character.
3. **Heavy-handed theme gimmicks** (*InStock.cards* neo-brutalist thick black borders + mana watermarks; *MTG Basket* dark grunge + gothic blackletter): Memorable at a glance, but each taxes usability — *InStock* strips out printing/condition details, while *MTG Basket*'s dim grey-on-grain text and tiny art hurt legibility.

**Open visual lane:** None of the 10 tested sites occupies a **warm, calm, tactile editorial card-shop space** — uncropped card art respected without overlay clutter, optical-size serif card titles (**Texturina**), crisp humanist metadata (**Commissioner**), zero ads, and immediate local pickup clarity.

### Reference: six player jobs and how existing tools approach them

| Player job | How existing tools currently approach it (reference) | Design takeaway for our own approach |
| --- | --- | --- |
| **1. Tell exact printings & copies apart** | *Mana Pool* separates card family → printings → seller offers. *MTG Shopper AU* surfaces set code, collector #, finish, condition, and treatment. *YesTCG* groups UB reskins (`Stay with Me`). | Keep **card**, **printing**, and **stock line** visually distinct; never display Printing A's art beside Printing B's shop price. |
| **2. Trust shop coverage & freshness** | *YesTCG* splits *In stock*, *Not in stock*, *Couldn't read*, and *Offline* (though it misclassified Trade Routes). *MTG Shopper AU* displays per-shop scrape age (`54m`, `23h`). | Make every shop's state explicit: live stock with `lastUpdated`, confirmed out of stock, or offline/no live feed yet. |
| **3. Decide "can I grab this today?"** | Almost nobody surfaces local pickup readiness on results; *MTG Basket*'s per-shop `"pick up · free"` toggle is the closest cousin. | Pair distance, live **Open now / next open** (`src/lib/schedule.ts`), freshness, and pickup/bulk notes cleanly at the decision point. |
| **4. Weigh fewer stops vs. total cost** *(future decklist flow)* | *TCG Marketplace CA* writes tradeoffs as one sentence (*"Pay $12.15 more for 2 stores instead of 7"*); *MTG Shopper AU* compares 1/2/3-order totals including shipping; *MTG Basket* lets players pin a printing or exclude a shop. | Express stop-vs-cost tradeoffs plainly in our own visual language; persist all player constraints (pins, exclusions, condition floor) across recalculations. |
| **5. Scan quickly on a phone** | *TCG Marketplace CA* kept narrow mobile scannable (~8/10 at 500 px); *Card Stars* makes browsing tactile (*The glass cabinet*, *The bin*). | Put real in-stock cards and nearby shop offers above the fold on 390 px mobile — no filter walls, ad headers, or 20%-tall sticky bars. |
| **6. Hand off cleanly to the shop** | *Snapcaster* & *InStock* deep-link directly into Shopify variants/carts when supported. | Label every outbound link honestly (exact copy page, shop site, directions, call); never disguise a Scryfall detour as a shop link. |

### Anti-patterns observed live (never repeat)

1. **Fuzzy matches or non-playable Art Series cards outranking exact cards** (*InStock* showing *Solemn Offering* before *Sol Ring*; *Snapcaster* ranking `$9.75` Art Series cards atop cheapest *Rhystic Study*).
2. **Mismatched card art beside another printing's price** (*InStock* showing Star Trek art for a Final Fantasy Surge Foil and Jumpstart art for a showcase).
3. **Stripping set, collector number, finish, or condition from shop prices** (*InStock* rows; *Trade Routes* truncating `Near Mint / N...` with zero set text).
4. **Silent state mutations or broken math** (*MTG Basket* wiping pinned printings on recalculate; *YesTCG* expanding `10 mi` to `50 mi` while the input still reads `10 mi`; *InStock* misattributing Planar's 3 winning cards to Safe Room in the summary bar; *Mana Pool* auto-populating a cart before confirmation).
5. **Calling stale, partial, or phantom data "live" or "cheapest"** (*YesTCG* labeling `77d`-old stock "live"; *MTG Shopper AU* calling 3/65 responding shops "Cheapest"; *Card Stars* showing `18 listings` on a card with `0` sellers; *TCG Marketplace CA* mixing `Qty 0` and Damaged copies into `"Lowest listed"`).
6. **Paid placements hijacking organic sorts** (*Snapcaster* pinning 6 sponsored rows above `$1.58` organic results on `Price (Asc)`; *Card Stars* putting unlabeled `$199` `Gold Class` CTAs above `$129.60` organic copies).
7. **Mobile first screens with zero results above the fold** (*Snapcaster* ad stack; *MTG Shopper AU* filter wall; *MTG Basket* sticky bar covering ~20% of the screen and overlapping tabs).
8. **Broken outbound handoffs** (*InStock* Impact links dropping `q=Sol+Ring` on TCGplayer; *YesTCG* linking Safe Room to unfiltered nationwide Mana Pool offers).
9. **Blocking modals, dimmed transitions, and uncollapsed errors** (*YesTCG* blocking `SPONSORED` modal and cyan WebGL crash box; *Mana Pool*'s ~650 px empty Seller Directory map box; *TCG Marketplace CA* opening modals behind their own backdrop).
10. **Silent shop/result caps** (*InStock* hiding 7 of 12 Tulsa shops under a 5-shop free cap without naming who was dropped).

---

## 7. Uncertain, conflicting claims, and questions for Tulsa shop visits

### Evidence caveats & unresolved discrepancies

* **Secondary and developer-reported figures:** YesTCG's platform breakdown (`1,678` storefronts), price gaps (`+45%` / `+20%`), `"about half of LGSs"` offline estimate, and `80k` monthly search claims are self-reported by its founder and unverified. POS cost comparisons rely on vendor pages and SleeveIQ's calculator.
* **Reddit sampling bias:** Threads were sampled non-randomly (and partially via third-party comment fetchers). Several player threads were authored by competing tool builders, and several owner replies came from POS/sync vendors. Private retailer groups (such as GAMA forums and owner Facebook groups) were not reachable.
* **Two cross-provider discrepancies left unverified:**
  * *MTG Compare (`mtgcompare.app`):* Claude found `/about` stating it dropped singles; Gemini reported `/singles` live across 406 stores while `/about` lagged behind. Low priority (national mail-order focus).
  * *Conduct Commerce / Crystal Commerce:* Snapcaster's 2023 code calls `api.conductcommerce.com`, but no primary source confirmed a formal Crystal Commerce rebrand. BinderPOS's exact sign-up pause date (Feb 2025 vs. 2026) is also disputed.
* **Viewport & bot-gate limits in live teardowns:** Two of three Computer Use browsers could not resize to 390 px (one tested 500 px). Card Stars blocked one run at a Vercel Security Checkpoint. Dice Addiction's TCGplayer Pro storefront returned 403 in one browser and loaded with `0` staple stock in two others.

### Four questions to verify directly with Tulsa shop owners

Walk into the four Shopify shops first (**Trade Routes**, **Brick & Board**, **Board Wipe**, **Chronoforge**) during quiet weekday hours with a working phone demo (local-only demo stock for the pitch, keeping the live DB clean under the [database guide](../agents/database.md#imports)) and confirm:

1. **Inventory route:** Would a read-only Shopify app (never writes to POS, `0%` commission) work, or do they prefer a scheduled export/CSV? (For TCGplayer Pro shops like Dragonslayer, Dice Addiction, Oinkers, and Black Cat: how often would they actually export a CSV?)
2. **Pricing & Spike Shield:** Are they comfortable showing shop prices beside TCGplayer Market Price, or would they prefer distance/pickup ranking without "% vs. market" callouts — and does Spike Shield solve their stale-price buyout fear?
3. **Pull requests:** Would pre-formatted pull lists (obeying their own `$ minimum` and max card cap) help bring walk-in buyers or burden counter staff?
4. **Future willingness to pay:** Assuming basic stock listings stay free forever, what (if anything) would be worth a small flat fee once real walk-ins are proven — weekly unmet Tulsa demand reports, attributed visit analytics, or pull-request workflow?

---

## Sources

### Local Cardboard context
* [Architecture](../architecture.md) · [Design](../../DESIGN.md) · [Glossary](../../GLOSSARY.md) · [Tulsa shops](../../data/shops.json) · [Shop store links research](shop-store-links.md) · [Deck sites research](deck-sites.md)

### Competitors & storefronts audited (checked Nov 2026)
* US local rivals: [YesTCG](https://yestcg.com) ([Tulsa stores](https://yestcg.com/tulsa/stores), [Advertise](https://yestcg.com/advertise), [Methodology](https://yestcg.com/methodology)) · [InStock.cards](https://instock.cards) ([Oklahoma stores](https://instock.cards/stores/oklahoma), [For stores](https://instock.cards/for-stores), [Supporter](https://instock.cards/supporter))
* International reference: [TCG Marketplace Canada](https://tcgmarketplace.ca/mtg) · [Snapcaster](https://www.snapcaster.ca) ([Store help](https://www.snapcaster.ca/help?topic=stores), [Terms](https://www.snapcaster.ca/terms)) · [MTG Shopper Australia](https://mtgshopperau.com) · [MTG Basket](https://mtgbasket.co.nz) · [Card Stars](https://www.cardstars.com.au) ([For stores](https://www.cardstars.com.au/for-stores)) · [MtgSingles](https://mtgsingles.co.nz/info/about) · [Deck Scout](https://deckscout.fyi) · [Gishath Fetch](https://github.com/xenodus/gishathfetch)
* Marketplaces & Tulsa baselines: [Mana Pool](https://manapool.com) ([Seller directory](https://manapool.com/seller-directory)) · [TCGplayer Sellers](https://www.tcgplayer.com/sellers) ([API getting started](https://docs.tcgplayer.com/docs/getting-started), [Pro Pricing](https://help.tcgplayer.com/hc/en-us/articles/115003242688-TCGplayer-Pro-Pricing)) · [Trade Routes](https://traderoutes.games) · [Dice Addiction Pro](https://diceaddictionpro.tcgplayerpro.com) · [Board Wipe](https://boardwipe.com)

### Key community & platform threads cited across the research rounds
* Tulsa: [r/tulsa Looking for an LGS (Nov 2026)](https://www.reddit.com/r/tulsa/comments/1xnq8qs/looking_for_a_lgs/) · [r/tulsa MTG stores (2023)](https://www.reddit.com/r/tulsa/comments/17zau1z/any_good_magic_the_gathering_stores_in_tulsa/)
* Aggregator launches & feedback: [YesTCG r/magicTCG](https://www.reddit.com/r/magicTCG/comments/1vwcv79/i_built_a_tool_to_find_mtg_cards_in_stock_at/) · [YesTCG 1,500+ stores r/mtgfinance](https://www.reddit.com/r/mtgfinance/comments/1vtosqc/what_i_discovered_tracking_inventory_across_1500/) · [InStock.cards r/BudgetBrews](https://www.reddit.com/r/BudgetBrews/comments/1qqw45m/i_built_a_free_tool_to_find_mtg_singles_at_local/) · [InStock.cards r/mtg](https://www.reddit.com/r/mtg/comments/1qxwb7o/i_built_a_free_tool_to_find_mtg_singles_at_local/) · [TCG Marketplace CA r/CompetitiveEDH](https://www.reddit.com/r/CompetitiveEDH/comments/1wo9bww/quick_update_on_our_free_price_comparison_tool/) · [Snapcaster r/magicTCG](https://www.reddit.com/r/magicTCG/comments/1eovr0e/snapcaster_a_search_engine_for_canadian_mtg/)
* Player & owner pain points: [Pull-queue wait times (r/mtg)](https://www.reddit.com/r/mtg/comments/1v09azq/how_long_should_it_take_for_an_lgs_to_pull_35/) · [Searchable singles demand (r/EDH)](https://www.reddit.com/r/EDH/comments/1wdfzk6/does_deep_searchable_singles_inventory_make_you/) · [LGS pricing cases (r/mtgfinance)](https://www.reddit.com/r/mtgfinance/comments/1mtbl9e/lgss_do_you_put_prices_on_your_cards_in_your/) · [Ghost inventory recounts (r/mtgfinance)](https://www.reddit.com/r/mtgfinance/comments/1rpqkv7/tcgplayer_sellers_how_do_you_prevent_ghost/) · [Store owner pain points (r/mtgfinance)](https://www.reddit.com/r/mtgfinance/comments/1srt8if/tcg_store_owners_what_are_your_biggest_pain/) · [TCGplayer 2026 fee changes (r/mtgfinance)](https://www.reddit.com/r/mtgfinance/comments/1qxqu1e/tcgplayer_increasing_fees/) · [Shopify legacy custom app cutoff](https://shopify.dev/changelog/posts/legacy-custom-apps-can-t-be-created-after-january-1-2026.md)
