# Paper: workspace organisation, MCP tools and Paper Shaders

Checked on 2026-11-05 for [issue #225][issue] (map: #205). Sources: Paper's own pages (paper.design docs, pricing, roadmap, build log, `llms.txt`), read as raw HTML with `curl` and turned to text, plus WebFetch for pricing and the shaders site; Paper's public GitHub repos ([`paper-design/shaders`][gh-shaders], [`paper-design/agent-plugins`][gh-plugins]) read from their source files; Context7 (`/websites/paper_design`, `/paper-design/shaders`); `npm view` and the GitHub API for versions, licences and dates. Nothing was installed into the repo and nothing here is a decision.

**The Paper MCP was not reachable from this session** (Paper Desktop is closed on Ronny's Mac; the connection was refused). So the tool list in section 2 is **not** from a live listing. Paper's own docs do not list the tools; the list comes from one third-party article and is marked as such. The main session should list the real tools (and their schemas) when Paper is open and correct section 2.

## Summary for Ronny

- **What Paper is.** A design app where every layer is real HTML and CSS. Claude's changes through the MCP are therefore HTML/CSS written onto the canvas, and "copy as React / Tailwind" is a direct readout, not a guess.
- **How a file is organised.** Team files sit in folders and subfolders. Inside a file there are **pages** (a list on the left, reorderable, with icons and dividers), and on each page a canvas of **artboards** (top-level frames) with nested layers. That is the whole structure; there is no "section" object.
- **What is not there yet.** Paper's own roadmap lists **components with slots** as "coming soon" and a themes/tokens upgrade as "in progress". Today there are **tokens** (colour, radius, spacing, container, breakpoint, font family/weight/size, line height, letter spacing) but no reusable components. Nothing I found describes version history or per-file permissions beyond roles. Duplicating an artboard is the only reuse.
- **What Claude can do through the MCP.** Per the changelog and one article: read the file and selection, take screenshots, get JSX or computed styles, create artboards, write HTML, change styles and text, rename, duplicate, delete, reorder and reparent layers, change pages, create tokens, generate images, and find, create, rename, move and archive files and folders. The exact tool names are unconfirmed (see "Uncertain").
- **Does it see your hand edits?** Every tool reads the open file as it is now, and `get_selection` reads what you have selected. So manual edits are visible the next time Claude looks. Not stated in so many words by Paper; to be tested live.
- **Cost.** The free plan allows **100 MCP calls per week**; Pro allows 1,000,000. A single design pass can use dozens of calls, so Free is not workable for agent work. Ronny is on Pro. Video export, bigger images (100 MB against 25 MB) and 100 times the image generation are also Pro.
- **Paper Shaders are free (Apache 2.0) and run in our site.** `@paper-design/shaders-react` 0.0.82 works with React 19 and Next.js (it ships its own `'use client'` boundary). It has 30 effects, including **dithering and halftone** ones that look like bitmap. It has **no ASCII shader and no pointer-reaction built in**, and it does nothing about reduced motion by itself; those would be ours to build.
- **Choices for Ronny** are listed in section 9: who may create top-level things, a naming scheme, whether reacting backgrounds are worth a custom shader, and whether to go all-in on a library that warns of breaking changes on every 0.0.x release.

## 1. Organisation Paper supports

| Level | What Paper offers | Source |
| --- | --- | --- |
| Team and folders | Team files, with folders and subfolders; move files and folders by right-click. Cross-folder search in the dashboard. Nested folders, tags and smart search are on the roadmap as "planned". | [build log][buildlog] (June 2026, Sept 2026), [roadmap][roadmap] |
| File | One file holds several pages. File cover: right-click an artboard, "Set as thumbnail". Desktop can open several files in tabs; agents can work across files, even background tabs. | build log (Oct, Aug 2026) |
| Page | A page list in the left sidebar: reorder, resize the list, change a page's icon, add a divider. Page switching is faster and fonts load per page. Links can point to a page or to one element. | build log (Oct, May, Apr 2026) |
| Artboard / frame | Top-level frame on a page. Frames support flex layout (with wrap) and, per the roadmap, CSS Grid is "planned". Constraints panel exists. | build log (Mar, Aug 2026), roadmap |
| Layers | Nested layers, lock, hide, rename (`Cmd R`), reorder, wrap in frame, group. A "layer tree" shortcut shows everything under the cursor. | [support page][support] |
| Tokens (variables) | Colour, radius, spacing, container, breakpoint, font family, font weight, font size, line height, letter spacing. Created in the Theme tab or by the agent. Copy tokens between files by copy/paste; copies **do not stay linked**. Roadmap: grouped text styles, theme modes such as dark. | [tokens docs][tokens], build log |
| Components | **Not available.** Listed under "Coming soon" in the September 2026 build log and "components with slots, coming soon" on the roadmap. | build log, roadmap |
| Version history | **Nothing found** in the docs, build log or roadmap. Not claimed either way. | |
| Comments | Comments in the file, for teammates and agents; resolve, search, filter, sort. Added August 2026. | build log |
| Roles | Editor and Admin roles; free viewer roles; documents shared outside the team are view-only. Per-file permissions are "coming soon" (Sept 2026) and "full sharing settings" are in progress. | build log, roadmap |

What this gives a house-rules grilling: the places to put order are **folders (team level), pages (inside a file), artboard names, layer names and tokens**. The things other design tools use to stay tidy (components, styles, version history) are missing or unconfirmed here, so naming and page discipline carry more weight.

## 2. The MCP's toolset

**Confirmed from Paper's docs ([MCP docs][mcp], [support][support], [plugin README][plugin-readme]):**

- Paper Desktop starts the MCP server and installs a CLI. The current connection is **stdio through `paper mcp`**, which also lets an agent see the tools while Desktop is closed. The older Streamable HTTP address `http://127.0.0.1:29979/mcp` (what we use over the SSH tunnel) "still works while a file is open", so it keeps working but is described as the older route.
- The server works on **the currently open file**. The support page says to check that by asking the agent to call `get_basic_info`; that is the one tool name Paper's docs give.
- The plugin README summarises the toolset as: **read** "artboard structure, screenshots, computed styles, JSX output, and text content"; **write** "create artboards, add or replace HTML nodes, update styles, set text, and duplicate elements".
- The docs tell Claude Code users to expect permission prompts, say read-only tools can usually be "always allowed", and warn that the Paper MCP can read and write.
- Troubleshooting says the most common fault is very long agent sessions; restarting the session re-establishes the connection.

**Added over time, from the [build log][buildlog]:** layer reordering and reparenting (April 2026); changing pages within a file and creating and opening files in the dashboard (May 2026); tokens via MCP (June 2026); image generation via MCP (September 2026); "find, create, rename, move, and archive files and folders" (October 2026). WebMCP is supported in Paper's browser app (September 2026) but its example repo is for Paper partners.

**Tool names, from a third-party article only** ([azukiazusa.dev][azuki], WebFetch summary; **unconfirmed against 0.5.18**):

| Group | Tool | What the article says it does |
| --- | --- | --- |
| Read | `get_basic_info` | File name, page name, artboard list, fonts used |
| Read | `get_selection` | Details of the node(s) selected now |
| Read | `get_node_info` | A node by ID: size, visibility, parent/children, text |
| Read | `get_children` | Direct children of a node |
| Read | `get_tree_summary` | A subtree as compact text |
| Read | `get_screenshot` | Screenshot of a node |
| Read | `get_jsx` | JSX for a node (Tailwind or inline styles) |
| Read | `get_computed_styles` | Computed CSS, batchable |
| Read | `get_fill_image` | Image data from image-filled nodes |
| Read | `get_font_family_info` | Font availability, weights, styles |
| Read | `get_guide` | A built-in guide on a topic |
| Write | `create_artboard` | New top-level frame |
| Write | `write_html` | Parse HTML into nodes; insert-children or replace mode |
| Write | `update_styles` | Change styles, batchable |
| Write | `set_text_content` | Change text, batchable |
| Write | `rename_nodes` | Rename layers, batchable |
| Write | `duplicate_nodes` | Deep copy of a node |
| Write | `delete_nodes` | Delete a node and its descendants |
| Write | `finish_working_on_nodes` | Clears the "agent is editing" marker on the canvas |

A web search for the same names also turned up directory pages that disagree on the count (22 or 24) and on a rename tool's name (`rename_layer` versus `rename_nodes`), so the list is a guide, not a contract. Tools for layer order and reparenting, pages, files and folders, tokens and image generation are in the changelog but **not named in any source I could read**.

**Answers to the questions in the ticket, by evidence strength:**

| Question | Answer | Evidence |
| --- | --- | --- |
| Create | Artboards, nested HTML nodes, text, tokens, images (generated), files and folders | Changelog and plugin README: documented. Names: article |
| Read | Structure, selection, screenshots, JSX, computed styles, text, fonts | README: documented |
| Move | Reorder and reparent layers; move files and folders | Changelog: documented. No source gives the tool names |
| Rename | Layers; files and folders | Article (`rename_nodes`), changelog |
| Delete | Nodes (article's `delete_nodes`); files are "archived", not deleted | Changelog says "archive" |
| Sees your manual edits | Likely yes, because tools read the live open file and `get_selection` reads your selection. Paper never says "it sees what you changed by hand" | Inference; test live |
| Places images by URL | **Not confirmed.** `write_html` takes HTML, so an `<img src>` is plausible, but no source says so. Paper has a generator (limited on Free) and a `get_fill_image` reader. Its Snapshot tool has a page on CORS for local images. Assets "hosted from Paper" are on the roadmap as in progress | Uncertain. Test with a Scryfall image URL |
| Reusable components | **No**, components are not shipped | Roadmap, build log |
| Export code or images | Yes. Copy as **React CSS or Tailwind**, copy as PNG, export images, export frames as PDF, and video on paid plans, from the export panel and keyboard shortcuts (`Opt T`, `Opt R`, `Cmd Shift C`, `Cmd Shift E`). Over MCP: `get_jsx` and screenshots (article) | Support page, build log |
| Limits | 100 calls/week on Free; Pro 1M/week. Long sessions degrade. Large and deeply nested designs can cause errors with the Figma MCP (their words about Figma, not Paper). Paper recommends flex layouts and containers for good code output, and starting with a small frame | [pricing][pricing], MCP docs |
| Agent-written styles with no panel | Paper added an "Other styles" panel to see agent-added styles that are not yet editable properties | Build log (May 2026) |

Why this matters for "random stuff everywhere": `create_artboard` (per the article) makes a new top-level frame, and Paper's docs give the agent no placement rule that I could find. Without a rule that says which page and where, each session will drop artboards wherever it likes. That is a house rule to set, not something Paper enforces.

## 3. Design to code

- **From Paper to code.** Paper's own guide: select a frame, and tell the agent to build it "using React and Tailwind"; the agent reads the frame through read-only tools and writes files in the project ([MCP docs][mcp], "Building a website from a design"). The guide says results are best when the design uses **flex layouts and containers**, and when the frame is small; larger frames give more mistakes.
- **By hand.** Right-click or export panel: copy selection as **React CSS**, **Tailwind**, or PNG (Sept 2026 build log); PDF export; video on Pro.
- **From code to Paper.** Tokens can be generated from a repo's CSS variables; Snapshot copies a live web page into Paper as editable layers; HTML can be pasted in as layers ([paste docs][paste]). Roadmap: "use your code components" and "native Tailwind CSS integration", both "in progress".
- **Fit with us.** We are Next.js 16 + React 19. React/Tailwind output is native to Paper; whether we use Tailwind is open (see the design-tools note on branch `research/design-tools`).

## 4. Free versus Pro

| | Free | Pro |
| --- | --- | --- |
| Price | $0 | $20 per editor per month, $16 on yearly billing |
| Editors and viewers | Unlimited editors (since Aug 2026) and viewers | Same; "editor seats only become paid" on Pro |
| MCP calls | **100 per week** | **1,000,000 per week** |
| Image generation | Limited | "100x more" per week |
| Max image size | 25 MB | 100 MB |
| Video export | No | Yes |
| Tokens, pages, folders, comments, React/Tailwind copy | Nothing in the sources limits them | Same |

Source: [pricing][pricing] (WebFetch, quoted) and the build log. "Raised file size limit for Pro plan files" appears in the August 2026 log with no number. Organizations (SSO, admin) is a third tier with no price listed. The troubleshooting note says upgrading to Pro in some versions did not reset the MCP counter until the app was updated and restarted.

## 5. Paper Shaders: what they are

- 30 shaders on [shaders.paper.design][shaders-site], in three groups: **image filters** (paper texture, fluted glass, water, image dithering, halftone dots, halftone CMYK, lens distortion), **logo animations** (heatmap, liquid metal, gem smoke) and **effects** (mesh gradient, static mesh gradient, static radial gradient, dithering, grain gradient, dot orbit, dot grid, warp, spiral, swirl, waves, neuro noise, perlin noise, simplex noise, voronoi, pulsing border, metaballs, color panels, smoke ring, god rays). Source list: the `shaders` source folder in [the repo][gh-shaders] (30 files, matches the site).
- Inside Paper Desktop they are a menu (`S` key) and each one's controls sit in the property panel; shaders can be exported as video and copied as PNG; the README says "what you make is directly exportable as lightweight code".
- They are fragment shaders drawn into a `<canvas>` with **WebGL2**. The package has no dependencies.

## 6. Paper Shaders: licence, cost, versions

- **Licence:** Apache 2.0 for the repo and both npm packages (`LICENSE`, `package.json`, npm). The README says commercial use needs no visible credit; redistributing the code inside another library needs the `LICENSE` and `NOTICE` kept; "Powered by Paper Shaders" is "appreciated" (README). Free. The Paper app itself is proprietary.
- **Packages:** `@paper-design/shaders-react` and `@paper-design/shaders`, both **0.0.82**, published 2026-10-25 (npm). Repo created 2024-10-09, last push 2026-11-05, about 3.9k stars, not archived (GitHub API).
- **Pin the version.** The README: "Please pin your dependency – we will ship breaking changes under 0.0.x versioning." The changelog shows it in practice: 0.0.81 renamed and removed Paper Texture parameters.
- **Size:** `shaders-react` 431 kB and `shaders` 881 kB unpacked on npm. These are unpacked package sizes, not the amount sent to the browser; I did not build a bundle. `sideEffects: false` is set in `shaders-react`, which helps tree-shaking.
- **Dependencies:** none for `shaders`; `shaders-react` depends on `shaders` and peers on React 18 or 19 (npm).

## 7. Paper Shaders in our Next.js 16 + React 19 site

- **React use.** `import { Dithering } from '@paper-design/shaders-react'` and render it with props (`colorBack`, `colorFront`, `shape`, `type`, `size`, `speed`, `scale`, `width`, `height`) ([dithering page][shaders-dith]). The package entry file starts with `'use client'`, so server components can import it with no extra directive (Context7 quoting `packages/shaders-react/src/index.ts`). I did not run it in a test app.
- **Server rendering.** Undefined props are accepted so the component can render as an empty, correctly sized `div` on the server and draw on the client; image shaders offer `suspendWhenProcessingImage` with `<Suspense fallback={null}>` (source comments).
- **Changing props live.** The React wrapper pushes new prop values into the shader's uniforms whenever they change (source of `shader-mount.tsx`). So a page can animate a shader from React state, e.g. a prop driven by scroll or pointer position. This is possible by design but not shown in the docs.
- **Phone performance.** What the code does for us: pauses when scrolled out of view (`IntersectionObserver`) and when the tab is hidden (`visibilitychange`); `speed={0}` stops the render loop entirely; context attributes switch off antialiasing, depth and stencil; 0.0.82 stopped double-rendering animated frames and releases the WebGL context on disposal. What costs: the default `minPixelRatio` of 2 renders at double resolution **even on a 1x screen**, and the default `maxPixelCount` is 1920 x 1080 x 4 (about 8.3 million pixels), a 4K-sized cap that a phone will never reach but that a large full-screen canvas on a 3x phone can approach. Both are props, so a phone-first site would set a lower `minPixelRatio` and `maxPixelCount`. **No frame-rate or battery measurements** exist in Paper's materials; I found none and made none. Measuring on a real mid-range phone is the open task.
- **Reduced motion.** The library never reads `prefers-reduced-motion` (search of the repo found no mention). The control is `speed`: `0` stops the loop and `frame` fixes the still image. Wiring `speed={reduced ? 0 : 1}` from a media query would be ours. Paper's page says nothing on accessibility; this is an inference, not documented guidance.
- **WebGL2 only.** The code requests `webgl2` and throws `Paper Shaders: WebGL is not supported in this browser` if it fails. Our code would need a fallback (a plain CSS background, or a static PNG exported from Paper).
- **Several instances.** Each shader mount makes its own canvas and WebGL context, and browsers limit live contexts per page; the sources say nothing about the limit. Using one background per screen is the safe reading.

## 8. Can they make reacting ASCII or bitmap backgrounds?

| Wish | What Paper Shaders has | Gap |
| --- | --- | --- |
| Bitmap / dithered look | **Dithering** (animated, two colours; shapes simplex, warp, dots, wave, ripple, swirl, sphere; types random, 2x2, 4x4, 8x8 Bayer; pixel size 0.5 to 20), **Image Dithering** (dithers a picture), **Halftone Dots**, **Halftone CMYK**, **Dot Grid**, **Dot Orbit**. Source: repo files and the dithering page | None for the look |
| ASCII characters | **None.** A search of the whole repo for "ascii" found nothing | A custom fragment shader plus a glyph texture would be needed; the base `ShaderMount` accepts any GLSL ES 3.00 shader and image textures, so it is possible but we would write and own it |
| Reacting to the user | **No built-in pointer, scroll or touch input.** Source search for mouse and pointer found only a WebGL call | We would feed values from our own code into the props or uniforms; the wrapper updates them live (section 7) |
| Reacting to the page's data | Props can change at any time | Same |
| Low cost on a phone | Controls above | Needs measuring |

So: **dithered bitmap backgrounds, yes, off the shelf. ASCII, no. Reacting, with our own glue.** The sources do not say what Ronny's examples look like, so "reacting" is read here as "responds to touch or scroll".

## 9. Choices for Ronny

Nothing here is decided.

1. **Where an agent may create things.** Options: one page per flow, an agreed set of pages, and no top-level artboards without being told; or free placement. Paper gives no placement rule.
2. **Naming scheme** for pages, artboards and layers, since there are no components and the layer name is the only label (and the thing `rename_nodes` changes).
3. **Tokens first.** Create the colour, type and spacing tokens before any screen, so screens are linked to them. Tokens copied between files go stale, so one file per project is simpler.
4. **One file or several**, and whether Claude may create files and folders (the October 2026 MCP can).
5. **Who owns edits.** Whether Ronny's manual edits are protected (e.g. an agreed "do not touch" page) given that the agent can delete and replace content; `write_html` in replace mode (per the article) overwrites a node's contents.
6. **Weekly call budget.** On Pro it is 1M a week; on Free it is unusable. Confirm the plan Ronny is on.
7. **Backgrounds.** Dithering and halftone off the shelf, or pay for a custom ASCII shader? And accept pinned `0.0.x` dependencies with breaking releases?
8. **Phone budget and fallback** for the background: what frame rate, which phones, and what shows without WebGL2 or with reduced motion.
9. **Whether Tailwind is adopted**, since Paper's code output and its tokens map most directly to it.

## Uncertain

- **Live MCP.** Not reachable; the tool names, parameters and behaviour (including placement of new artboards, image URLs and manual-edit visibility) are unconfirmed. The article is a secondary source read through a summarising model. The main session should list the tools with Paper open and replace section 2's table.
- **WebFetch summaries.** Pricing, the shaders site, the dithering page and the article were read through WebFetch (a small model's summary). Paper's docs, build log, roadmap, support, tokens and `llms.txt` pages were read as raw HTML text; the shader source and `LICENSE` as raw files.
- **Prices and limits change.** MCP limits and image sizes are from the pricing page on 2026-11-05.
- **Version history, per-file permissions** and **file size limits**: not found; absence of a mention is not proof.
- **Manual edits visible to the agent:** inferred, not stated.
- **Shader performance on phones:** only the code's behaviour is known; no measurements. Context limits for WebGL are not covered.
- **ASCII:** judged from a search of the 0.0.82-era `main` branch; Paper's roadmap says more shaders are "in progress", so a future one is possible.
- **Next.js use** was read in source, not run. Next.js 16-specific behaviour (for example with Turbopack) was not tested.
- **The `paper-design/agent-plugins` manifest** shows the Claude extension version 0.1.1 and lists `"tools_generated": true`, meaning the tool list is built at run time and not kept in the repo.

[issue]: https://github.com/healingpro/localcardboard/issues/225
[mcp]: https://paper.design/docs/mcp
[support]: https://paper.design/docs/support
[tokens]: https://paper.design/docs/tokens
[paste]: https://paper.design/docs/paste
[pricing]: https://paper.design/pricing
[roadmap]: https://paper.design/roadmap
[buildlog]: https://paper.design/build-log
[shaders-site]: https://shaders.paper.design
[shaders-dith]: https://shaders.paper.design/dithering
[gh-shaders]: https://github.com/paper-design/shaders
[gh-plugins]: https://github.com/paper-design/agent-plugins
[plugin-readme]: https://github.com/paper-design/agent-plugins/blob/main/plugins/paper-desktop/README.md
[azuki]: https://azukiazusa.dev/en/blog/ai-agent-design-tool-paper

## Addendum: live check, Nov 6, 2026 ("Paper workspace house rules", #226)

Checked live against paper-desktop 0.5.18 over the SSH tunnel (`tools/list` and calls on the HTTP address). This replaces section 2's unconfirmed table.

**41 tools** (`*` = changes something):

`open_file`, `list_resources`, `create_file`*, `create_folder`*, `rename_resource`*, `archive_resources`*, `unarchive_resources`*, `move_resources`*, `create_page`*, `update_pages`*, `arrange_pages`*, `get_basic_info`, `get_selection`, `get_node_info`, `get_children`, `get_screenshot`, `get_jsx`, `get_tree_summary`, `get_computed_styles`, `get_fill_image`, `find_nodes`, `list_comment_threads`, `get_comment_thread`, `list_comment_thread_authors`, `set_comment_thread_status`*, `get_font_family_info`, `get_guide`, `export`, `export_combined_pdf`, `write_html`*, `create_artboard`*, `delete_nodes`*, `set_text_content`*, `rename_nodes`*, `update_styles`*, `duplicate_nodes`*, `move_nodes`*, `finish_working_on_nodes`, `get_tokens`, `create_tokens`*, `set_tokens`*

Findings from the tests:

- **Placement.** `create_artboard` puts the artboard "in the best empty spot" (the test one landed at y = -4839). `update_styles` with `left`/`top` on the artboard then moves it exactly. No tool takes a position at creation.
- **Pages.** Create, rename, change icon, reorder and add dividers. **No tool deletes a page.** Page-scoped tools default to the page Ronny is viewing; pass `pageId`.
- **Hand edits.** Seen at once: Ronny's text change showed in the next `get_node_info`.
- **Locks.** `get_node_info` reports `isLocked`, and no tool locks or unlocks. **A lock does not stop the MCP**: `update_styles` and `delete_nodes` both succeeded on a locked layer. (After the delete, `get_node_info` still returned the node; `get_tree_summary` showed it gone.)
- **Images by URL.** `<img src="https://cards.scryfall.io/...">` in `write_html` works. Paper turns it into a Frame with a background image and **copies the file into its own storage** (`app.paper.design/file-assets/<file>/<id>.jpg`). It sets `backgroundSize: 100% 100%`, so a box with the wrong ratio stretches the image.
- **Built-in guide.** `get_guide("paper-mcp-instructions")` asks agents to load it first. It pushes a house style (light mode default, a "mood word" palette, Swiss editorial type) and a working habit (one visual group per `write_html` call, screenshot reviews, `<x-paper-clone>` for reuse).
- **Files.** Team "Ronny's Team", folder "Projects": "LC - Sketch" (one empty page, "Landing Page Sketch") and "CourseBrowser".
