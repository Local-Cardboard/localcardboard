# Deck sites: which allow fetching a public decklist (issue #206)

Checked on 2026-11-05 (evening, Chicago time) by reading each site's own pages: [Moxfield terms][mox-tos] (effective 2026-07-09), [Moxfield robots.txt][mox-robots] and [the API host's robots.txt][mox-api-robots], [Archidekt terms][arch-tos] (effective 2018-09-07), [Archidekt robots.txt][arch-robots], [MTGGoldfish terms][gf-tos] (updated 2016-03-17), [MTGGoldfish robots.txt][gf-robots], [TappedOut terms][to-tos] (May 2018) and [TappedOut robots.txt][to-robots], plus each site's help, contact and feedback pages named below. The three sites that draw their pages with JavaScript (Moxfield, Archidekt, MTGGoldfish) were read through a headless browser sending the User-Agent `LocalCardboard-research/0.1 (+https://localcardboard.com; contact@localcardboard.com)`; the plain-HTML pages and robots.txt files came by curl with the same header. **No deck, deck API endpoint or deck download link was requested.** Quotes are copied from the page text. This note is context for the map in #205; nothing here is a decision.

## Summary for Ronny

Short answer: none of the four sites gives us a clean, written "yes". Only one (Archidekt) comes close, and even it needs a short email first.

1. **Moxfield: no.** It has no public API and no documentation. Its terms forbid bots "except as expressly approved by Moxfield", and the machine address its website uses tells all robots to stay out. Access exists only if Moxfield approves us. Your earlier line, that Moxfield has no public API and wants developers to ask, is right, with one correction: there is no developer page that says "ask us"; the permission comes from the terms' own wording, and we would write to support@moxfield.com.
2. **Archidekt: probably yes, but get it in writing.** A staff member said in its forum that the API is "open and public (as far as reading is concerned)", undocumented, free to use, with a request to link back to Archidekt. That post is about seven years old, and the site's actual terms ban scripts that "generate automated searches, requests, or queries". The two pull in opposite directions, so one email to contact@archidekt.com settles it. Your earlier line is right about the open API, but "other tools use it" rests on that old post.
3. **MTGGoldfish: no.** Its "download" link exists for people, but its robots.txt tells every robot to avoid the download address, and its terms allow copying "for your personal use only". Your earlier line that it has a per-deck text download is right as a feature, and wrong as something we may call.
4. **TappedOut: no.** Same story: a download button for people, but the terms forbid any "robot, bot, spider, crawler ... or any other automatic means" and any commercial use. The old public API it once had is gone and its documentation site is now just a widget page. Your earlier line is right about the button, wrong about it being open to us.
5. **Fallback for all of them is already decided:** "paste your list". The sites' own export buttons put the list on the player's clipboard, so a paste box works for every site without any permission.

## 1. Moxfield

**Verdict: not allowed without Moxfield's written approval. No public API.**

- **No public API or documentation.** Moxfield's [help centre][mox-help] lists its articles (FAQ, How-Tos, Policies); none is about an API. Its public [feedback board][mox-nolt] carries an open request titled "Open API for information about decks" with 35 upvotes; the posts are from users (the latest "19 days ago" as rendered on 2026-11-05) and show no reply from Moxfield. One user writes: "I basically need just the public information we see either being logged in or not when we hit the page. The gist is: I give the link of the deck in question, and i get the decklist as a JSON result". Another: "it already exists, we just need a OpenAPI spec and easily mintable tokens. Their cloudlfare security also covers the API endpoints". So the endpoints behind the website exist, are undocumented, and are not offered to the public.
- **Terms, section "Limited License"** ([Terms of Service][mox-tos], effective 2026-07-09): "you may not: ... (5) use any robot, spider or other automatic device, process or means to access the Site for any purpose, including monitoring or copying any information or material on the Site, except as expressly approved by Moxfield; or (6) use any manual process to monitor or copy any of the material on the Site or for any other unauthorized purpose without Moxfield's prior, written consent." The same section limits the site to "non-commercial personal use". The path to a yes is the clause's own exception: "expressly approved by Moxfield".
- **robots.txt.** `moxfield.com/robots.txt` disallows only `/user/admin.html`, `/search/*`, `/account/*`, `/collection/*` and `/binders/*`; deck pages are not listed. But the API host the site's pages preconnect to, `api2.moxfield.com/robots.txt`, reads `User-agent: *` / `Disallow: /`: no robot may fetch anything there. The terms still bind regardless of what the website's robots.txt leaves open.
- **Where permission comes from, and how.** [Help, "Contact Us"][mox-help]: "You can reach us via email using support@moxfield.com; however, the best way to reach us is on our Discord server." A GitHub issue on Moxfield's own `moxfield-public` repository ([#143][mox-gh143], opened 2025-11-23 by a user, not staff) says "Use a whitelisted user agent provided by Moxfield support" and "Support confirmed that the user agent being used is whitelisted", and then reports that Cloudflare still blocked the login endpoints. That is one user's secondhand account, with no staff reply on the page; it shows only that Moxfield support has given out approved User-Agent strings in the past. It does not show the terms of such an approval.
- **Rate limits, User-Agent or credit rules:** none published. Any would come with the approval.
- **Response contents:** unknown without approved access; nothing official describes it. We did not look at a response.
- **Embed route (does not help).** [Help, "Embedding Decks"][mox-embed] (last updated 2021-09-20) describes an `<iframe>` of `moxfield.com/embed/<deck id>` and calls it "an unfinished feature". It is a picture of a list for a web page, not data for us, and it would be a use of the Site with the terms' clause (4) in play ("frame or otherwise co-brand ... except as expressly approved").

**Your earlier claim: "Moxfield has no public API and asks developers to request permission."** Half confirmed. No public API: confirmed (no docs, open feature request, API host closed to robots). "Asks developers to request permission": there is no developer page that asks; the permission requirement is in the terms ("except as expressly approved by Moxfield") and the contact is support@moxfield.com or Discord.

## 2. Archidekt

**Verdict: the best candidate, but the written terms and a staff statement disagree. Ask first.**

- **Staff statement.** In the forum thread ["API To Query Deck"][arch-forum] (shown as "7 years" old on 2026-11-05, so about 2019), a team member (user `michael`, tagged "Alpha User") replied: "So here's the thing, we don't want to have to be held responsible for keeping up with detailed API documentation or fixing issues caused by having an open API. However, our API is open and public (as far as reading is concerned). If you want to reverse engineer how to use it by messing with some filters and watching your chrome network tab, there's nothing preventing you from doing so today." He continues: "EDHRec already pulls out data into their site by using these requests and we hope that others will as well"; "if it ever gets to a point where we're getting constantly hammered by requests that aren't ours and it's causing issues -- we'll have no choice but to lock down the API entirely for ourselves and people who we are officially affiliated with"; and "If you do pull our data we ask that you link back to Archidekt in some way as well if you're posting that data publicly. Users work hard on brews so giving them credit is a nice thing to do".
- **Terms.** [Terms of Use][arch-tos] (effective 2018-09-07, so older than that post) say, in the list of things a user agrees not to do: "(vi) use software or automated agents or scripts to produce multiple accounts on the Site, or to generate automated searches, requests, or queries to the Site." Also: "(iv) interfere with, disrupt, or create an undue burden on servers or networks connected to the Site" and, under Certain Restrictions, "(d) except as expressly stated herein, no part of the Site may be copied, reproduced, distributed, republished, downloaded, displayed, posted or transmitted in any form or by any means". The license is "solely for your own personal, noncommercial use". Read strictly, a server fetching decks on a player's behalf is an "automated request"; the staff post says reads are welcome. We cannot settle that by reading.
- **robots.txt:** `archidekt.com/robots.txt` disallows `/login?`, `/partialCompare`, `/playtester-v2/` and `/sandbox?` only. Requesting `archidekt.com/api/robots.txt` returned `{"error":"Unknown API route"}`: no rules for the API.
- **No official documentation.** The site's [FAQ][arch-faq] has no API entry. The unofficial npm package `archidekt` ([README][arch-npm]) says Archidekt "does not have documentation for their API and is currently in open beta" and "everything seen here in is open to change"; it also says it is unaffiliated. Community reports name `https://archidekt.com/api/decks/<id>/` for one deck; we did not call it.
- **Response contents (secondary, not verified):** no first-party description exists. A third-party scraper listing (Apify "Archidekt Deck Scraper") describes per-card quantity, categories, set name and code, collector number, finish and Scryfall ID, and deck categories such as Commander, Sideboard and Maybeboard with an in-deck flag. That would suit us (exact printing), but it must be confirmed against an approved real response, and the field names are not a contract.
- **Rate limits:** none published. The staff post's only limit is "constantly hammered", which means keep it light and cache.
- **Credit:** link back to Archidekt where we show the data publicly (staff request). The site footer credits its own sources (TCGplayer, Card Kingdom, Cardmarket, Cardhoarder, Scryfall, EDHREC); we are not re-publishing its prices.
- **Whom to ask:** [Contact page][arch-contact]: email contact@archidekt.com ("Account questions or business inquiries? Shoot us an email"), or the Discord or the Development forum for bugs and feature requests.

**Your earlier claim: "Archidekt has an open API other tools use."** Confirmed with two caveats: the only first-party statement is about 7 years old and is a forum post, not terms; and the 2018 terms contain a clause against automated requests that the post does not mention. "Other tools use it" is true by the staff's own words (EDHREC) and by the existence of third-party packages.

## 3. MTGGoldfish

**Verdict: not allowed. There is a download button for people, and the site tells robots not to use it.**

- **robots.txt** ([MTGGoldfish][gf-robots]) for `User-Agent: *` includes `Disallow: /deck/download*`, as well as `/embed/decklist` and `/widgets/price`. The list also names Anthropic's and others' crawlers individually; those are separate and do not apply to us.
- **Terms** ([Terms of Use][gf-tos], updated 2016-03-17, Version 1.1): "The Website and the contents are intended solely for personal, non-commercial use. You may download or copy the contents and other downloadable materials displayed on the Website for your personal use only. ... You may not reproduce (except as noted above), publish, transmit, distribute, display, modify, create derivative works from, sell or exploit in any way any of the contents or the Website." The terms have no clause about bots reading pages (their one "script bot" mention is about user-submitted content). They do mention "API partnerships with third parties" once, in the clause about content users submit, which suggests the company does make such deals, not that there is a public one.
- **No developer page.** The site footer links only Contact, Privacy and Terms; the search for an API or partner programme found nothing official.
- **The download itself.** Deck pages carry a Download menu (text file, Arena, Magic Online `.dek`, "exact card versions"); we know this only from how search-engine listings of deck pages describe them, since we did not open any deck page. Which formats carry set codes or collector numbers is therefore unverified.
- **Whom to ask:** the Contact page, which lists contact@mtggoldfish.com.

**Your earlier claim: "MTGGoldfish has per-deck download-as-text links."** True that the links exist; but they are not open to us, because robots.txt disallows them for all robots and the terms limit them to personal use.

## 4. TappedOut

**Verdict: not allowed. The old API is gone and the terms forbid bots and commercial use.**

- **Terms** ([Terms of use][to-tos], dated May 2018), section 1(e): "You agree that, while accessing or using this Website, you will not: (i) use this Website for any commercial, promotional or political purpose (including, without limitation, for purposes of advertising, soliciting funds, collecting product prices, or selling products or services); (ii) monitor, gather, obtain, use, access or copy Website Content or information on this Website by using any robot, bot, spider, crawler, spyware, malware, beacon, engine, device, software, extraction tool, or any other automatic device, utility, or manual process of any kind, or any other automatic means of accessing, logging-in to or registering on this Website ..." Section 1(b) adds: "You may not reproduce ..., distribute, publish, transmit, ... display, ... or otherwise use or exploit ... any Website Content". There is no exception clause, so written permission would be a special arrangement.
- **robots.txt** ([TappedOut][to-robots]) blocks only named bots (AmazonBot, AhrefsBot, MJ12bot, yandex and a few more) and sets `Crawl-delay: 5` for bingbot. It has no rule for other robots. That is not a permission: the terms apply regardless.
- **The old API is not a current route.** Forum threads from [2014][to-f1], [2016][to-f2] and [2017][to-f3] show users asking whether the documented API (`tappedout.github.io`, endpoints like `/api/collection:deck/<deck>/`) still worked: one got a 404, one could not get a JSON decklist without logging in, one found the documentation unreachable. No staff answered. Today `tappedout.github.io` is a page about a blog widget (`tappedout.js`); it says nothing on terms, rate limits or authentication. We did not call any endpoint, so we do not know whether the old API still answers, only that nothing official documents or offers it.
- **The download, for people.** A forum answer (a user, not staff, [2024-02-19][to-f4]): "Scroll down on your decklist, right above the comments is a button that says something like Download/Embed/Export. ... when you click on the MTG Arena button, it will copy the decklist onto your clipboard in the format you described", i.e. with set codes. The terms still bar a server from doing it.
- **Whom to ask:** the footer has Contact, Help and a Discord server; we found no email address in the terms or footer text.

**Your earlier claim: "TappedOut has per-deck download-as-text links."** True that the button exists (the forum confirms it); but it is for people.

## 5. Summary table

| | Moxfield | Archidekt | MTGGoldfish | TappedOut |
|---|---|---|---|---|
| Official public API | No (open feature request, no docs) | No docs; staff call the read API "open and public" (c. 2019) | No | None current (old docs dead) |
| Terms on robots / automation | Banned "except as expressly approved by Moxfield" | "automated ... requests, or queries" banned (2018 terms) | Personal, non-commercial use only; no bot clause | Any bot or automatic means banned; commercial use banned |
| robots.txt | Site: decks open. API host: `Disallow: /` | Nothing on decks or API | `/deck/download*` disallowed for all robots | Only named bots blocked |
| Allowed route for us today | None | Unclear: ask | None | None |
| Written permission route | support@moxfield.com or Discord | contact@archidekt.com | contact@mtggoldfish.com | Footer Contact or Discord |
| Credit rule | Not stated | Link back to Archidekt where data is shown publicly (staff) | Not stated | Not stated |
| Rate limit | Not stated | Not stated ("constantly hammered" is the threshold) | Not stated | Not stated |
| What a response carries | Unknown | Per-card set code, collector number, Scryfall ID, categories (third-party report only) | Unknown; text, Arena, MTGO downloads for people | Unknown; Arena export with set codes for people |

## 6. Uncertain / ask the site

- **Archidekt, to resolve first.** Email contact@archidekt.com: may a server fetch a public deck's card list for a player who pasted its URL (one request per paste, cached, our User-Agent, a link back to the deck)? Does the 2018 clause on "automated searches, requests, or queries" apply? Is the `/api/decks/<id>/` read route supported, and what does it return (Scryfall ID, set code, collector number, categories)? Ask for the answer in writing.
- **Moxfield.** Email support@moxfield.com (or Discord) asking for approval under the terms' exception for fetching one public deck per player request, and for an approved User-Agent. Unknown: what such an approval requires, and whether Cloudflare would stop us even with one (the issue #143 reporter said it did on login endpoints; deck endpoints untested).
- **MTGGoldfish and TappedOut.** No programme to point to. Writing to ask is reasonable but there is no sign of a yes; paste-your-list is the plan.
- **First-party response shapes.** None of the four sites documents what its export or API response carries. The Archidekt field list above is from a scraper vendor, not Archidekt. Check against a real response only after a site says yes.
- **Age of what we read.** Archidekt's staff post is c. 2019 and its terms 2018; MTGGoldfish's terms are from 2016; TappedOut's from 2018. Moxfield's are recent (2026-07-09). A site may behave or enforce differently from what its old text says.
- **The "paste" fallback.** Whether a player pasting their own list into our site is acceptable under each site's terms rests on the player, not us; we did not research it and assume it needs no site permission.

[mox-tos]: https://moxfield.com/help/terms
[mox-robots]: https://moxfield.com/robots.txt
[mox-api-robots]: https://api2.moxfield.com/robots.txt
[mox-help]: https://moxfield.com/help
[mox-embed]: https://moxfield.com/help/help-articles/embedding-decks
[mox-nolt]: https://moxfield.nolt.io/1431
[mox-gh143]: https://github.com/moxfield/moxfield-public/issues/143
[arch-tos]: https://archidekt.com/terms
[arch-robots]: https://archidekt.com/robots.txt
[arch-forum]: https://archidekt.com/forum/thread/40353
[arch-faq]: https://archidekt.com/faq
[arch-contact]: https://archidekt.com/contact
[arch-npm]: https://unpkg.com/archidekt@0.0.14/README.md
[gf-tos]: https://www.mtggoldfish.com/policies/terms-of-use
[gf-robots]: https://www.mtggoldfish.com/robots.txt
[to-tos]: https://tappedout.net/terms-of-use/
[to-robots]: https://tappedout.net/robots.txt
[to-f1]: https://tappedout.net/mtg-forum/tappedout/tappedout-api
[to-f2]: https://tappedout.net/mtg-forum/tappedout/tappedout-api-access-token
[to-f3]: https://tappedout.net/mtg-forum/tappedout/tapppedout-api
[to-f4]: https://tappedout.net/mtg-forum/tappedout/deck-export-with-set-codes
