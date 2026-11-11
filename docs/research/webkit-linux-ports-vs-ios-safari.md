# WebKit's Linux ports beside iOS Safari: what they can and cannot show of pinch zoom

Checked on 2026-11-10 (12:30–12:45 Chicago time) against the WebKitGTK reference docs for 2.54.2 (webkitgtk.org), the WebKit source at tag `webkitgtk-2.54.2` on GitHub, Playwright's source at tag `v1.64.1`, the CSSOM View draft (which now holds the Visual Viewport API), two WebKit bug reports, and the WebKit already on this server (`~/.cache/ms-playwright/webkit-2370`, built 2026-10-01). Context7's WebKitGTK copy (`/websites/webkitgtk_reference_webkitgtk_stable`) was read first; it led to the page-scale call in §1. Everything else came from the sources named at each claim. Requests were sent with a generic client name and nothing about this project. This note reads no project code except the one README bullet that frames the question, and nothing in it is a decision.

**How each claim was checked.** "Ran" means I ran it in the installed WebKit and saw the result. "Read" means I read it in the source or docs and did not run it. "Not verified" says what it says. The throwaway scripts are in the session's scratch folder (`/tmp/claude-1001/-home-lcb-claude-localcardboard--claude-worktrees-design/b222b925-0857-4d83-bcbc-f103badc4d8b/scratchpad/research/`) and the important one is in the appendix, so nothing is lost when that folder goes.

**Version caveat.** The source and docs I read are 2.54.2. The WebKit on this server reports itself as WPE WebKit 2.55.0 (ran: `webkit_get_major/minor/micro_version`), so it is a little newer than the source. Where I rely on source alone, the code may have moved by a few weeks of changes.

## Summary for Ronny

The earlier session was right that Playwright cannot pinch in this WebKit, and wrong to stop there. Pinch is not reachable through Playwright, but WebKit itself has a call that sets the pinch scale, and I got it working on this server without a compiler or Safari. With it, the Linux WebKit shows the same *kind* of trouble we saw on your phone: after zooming 2×, a fixed bar anchored at the bottom sits at 650px on a 350px-tall visible area, off screen, and a box's position is measured from the corner of what's visible, not from the corner of the page (both ran). It is the same WebKit page-layout code as iOS Safari, with iOS's phone-only parts missing: the touch scrolling and zoom machinery, the keyboard and the bottom toolbar.

## Short answers to the four questions

1. **Pinch zoom and page scale on the Linux ports.** Yes, one way: `webkit_web_view_set_magnification(view, scale)` (and the `magnification` property), new in WebKitGTK/WPE 2.54. The docs call it "visual scaling of the page (similar to pinch-to-zoom)", separate from layout zoom (`webkit_web_view_set_zoom_level`). It is in the shared GLib API, so GTK and WPE both have it. I called it on WPE through Python's built-in `ctypes` (no compiler) and the page's `visualViewport.scale` became 2 (ran). There is no `WebKitSettings` flag for any of this (read). A real two-finger pinch exists only on the GTK port (a GTK zoom gesture feeding WebKit's page-scale code); the WPE port has no pinch code at all, only tap and drag (read).
2. **Automation.** Nothing in Playwright's WebKit protocol, WebDriver or the remote inspector sets a page scale or pinches. Playwright's protocol has `Input.dispatchTouchEvent` (several points allowed) but it sends the touches straight to the web page as DOM touch events, with no gesture recognizer in between, so two fingers never pinch (read: `protocol.json` on disk, Playwright's patch). WebDriver touch is switched off in GTK builds, and in WPE builds it is single-finger only (read). So: a W3C two-finger pinch is **not** supported by WebKit's Linux drivers.
3. **Faithfulness.** (a) Visual-viewport-corner coordinates for `getBoundingClientRect` and pointer positions: shared WebCore code in every port, so the Linux WebKit shows it (ran for rects; read for pointer events). (b) Late `visualViewport` events during a pinch: an iOS UI-process effect, which the Linux ports cannot show (read; not reproduced). (c) Fixed elements under pinch zoom: shared WebCore, shown (ran); under the on-screen keyboard: iOS-only, not showable. (d) Safari's bottom toolbar overlapping the fixed layout: iOS-only, not showable. Detail and sources in §4.
4. **What we can run.** In user space, today: (i) the `ctypes` harness in the appendix, which loads WPE WebKit, sets an exact page scale, and reads rectangles, offsets and fixed-element positions from real WebKit; (ii) Playwright's WebKit (already working) for an iPhone-like viewport, touch media queries and taps. Out of reach: anything that is iOS's own UIKit process (the real pinch, its lateness, rubber-banding, the keyboard, the floating toolbar), and a real two-finger touch on the GTK port (no display here, and no permission for a virtual touch device). Detail in §5.

**What changes how we test.** `npm run motion:check` currently fakes Safari's coordinate convention inside Chromium. A WebKit run of the same page at a set pinch scale would test the real convention instead of our model of it, though it still cannot show the lateness, the keyboard or the toolbar. The final check stays the iPhone.

## 1. Pinch zoom and page scale on the Linux ports

**1.1 The call.** The docs page for `webkit_web_view_set_magnification` (library version 2.54.2, "since: 2.54") says: "The magnification factor represents the visual scaling of the page (similar to pinch-to-zoom). This is independent of the layout zoom level (which is set with `webkit_web_view_set_zoom_level()`). Setting the magnification factor scales the rendered page visually around the center of the view without affecting page layout or text wrapping." ([docs page](https://webkitgtk.org/reference/webkitgtk/stable/method.WebView.set_magnification.html); read.) The property page adds "Default value 1.000000", readable and writable ([property page](https://webkitgtk.org/reference/webkitgtk/stable/property.WebView.magnification.html); read). Context7's copy of the same docs returned it too (read).

**1.2 What it does inside.** The implementation is in the shared GLib file, so it exists for both GTK and WPE:

```cpp
void webkit_web_view_set_magnification(WebKitWebView* webView, gdouble magnification)
{
    ...
    Ref page = getPage(webView);
    if (page->pageScaleFactor() == magnification)
        return;
    // Dividing by 2 gives the midpoint of the view. This scales the page around
    // the visual center of the WebKitWebView.
    WebCore::FloatPoint center(WebCore::FloatSize(page->viewSize()) / 2);
    page->scalePageInViewCoordinates(magnification, WebCore::roundedIntPoint(center));
}
```

([`Source/WebKit/UIProcess/API/glib/WebKitWebView.cpp` lines 4241–4254](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/UIProcess/API/glib/WebKitWebView.cpp#L4241); read.) That is WebKit's page scale factor, the same value `visualViewport.scale` reports. It is not the layout zoom: `webkit_settings`' `zoom-text-only` and `webkit_web_view_set_zoom_level` change layout zoom ([zoom-text-only docs via Context7](https://webkitgtk.org/reference/webkitgtk/stable/class.Settings.html); read). The symbol is in the installed libraries (ran: `strings` on `libwebkitgtk-6.0.so.4.20.0` and `libWPEWebKit-2.0.so.1.12.0` finds `webkit_web_view_set_magnification`).

**1.3 Ran: it drives the page's visual viewport.** On the WPE headless view (appendix script), a 390×700 view with `width=device-width`, a `position: fixed; bottom: 0` box and 3000px of height:

| Step | `visualViewport` | `innerWidth × innerHeight` | `devicePixelRatio` | fixed box `getBoundingClientRect().top` |
|---|---|---|---|---|
| start | scale 1, 390×700 | 390×700 | 1 | 650 |
| `set_magnification(2)` | scale 2, 195×350, offset (0, 0) | 195×350 | 2 | **650** (below the 350px visible area) |
| then `scrollTo(0, 500)` | pageTop 500, offsetTop 350 | 195×350 | 2 | 300 |
| `set_magnification(3)` | scale 3, 130×233 | 130×233 | 3 | 475 |

A `visualViewport` `resize` event fired for each scale change and a `scroll` event for each offset change (ran). `webkit_web_view_get_magnification` read back 2.0 and 3.0 (ran). `webkit_web_view_set_zoom_level(2)` instead left the scale at 1 and changed `innerWidth`/`devicePixelRatio` only (ran), confirming the two are separate. I did not test scales below 1 or above 3 through this call.

**1.4 A real pinch exists on GTK only.** In `WebKitWebViewBase.cpp` the GTK view creates a `GtkGestureZoom` (touch zoom gesture) and connects its `begin`, `scale-changed` and `end` signals ([lines 2418–2428](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/UIProcess/API/gtk/WebKitWebViewBase.cpp#L2418); read). `scale-changed` calls `controller->setMagnification(scale, origin)` ([lines 2164–2181](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/UIProcess/API/gtk/WebKitWebViewBase.cpp#L2164); read). That goes to `ViewGestureController::applyMagnification()`, which, unless the page is a PDF plugin that handles its own scaling (`WebPage::handlesPageScaleGesture()`, which returns `false` without the PDF plugin), uses a "transient zoom": the UI process scales the picture during the gesture and tells the page only at the end (`adjustTransientZoom` per step, `commitTransientZoom` at the end) ([`ViewGestureController.cpp` 829–862](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/UIProcess/ViewGestureController.cpp#L829), [`ViewGestureGeometryCollector.cpp` 301–302](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/WebProcess/WebPage/ViewGestureGeometryCollector.cpp#L301), [`WebPage.cpp` 10176](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/WebProcess/WebPage/WebPage.cpp#L10176); read). I did not run this path: the GTK port needs a display and a touch device (§5). The gesture controller is built only for GTK: `UIProcess/ViewGestureController.cpp` and `gtk/ViewGestureControllerGtk.cpp` are in [`SourcesGTK.txt`](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/SourcesGTK.txt) (lines 113, 304) and in neither [`SourcesWPE.txt`](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/SourcesWPE.txt) (searched; no match) (read).

**1.5 WPE has no pinch.** WPE's own gesture controller names three gestures: `WPE_GESTURE_NONE`, `WPE_GESTURE_TAP`, `WPE_GESTURE_DRAG` ([`WPEGestureController.h` 40–48](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/WPEPlatform/wpe/WPEGestureController.h#L40); read). WPE's touch handling passes touch points to the page as DOM touch events (`NativeWebTouchEvent`, `page().handleTouchEvent`) ([`WPEWebViewPlatform.cpp` 330–401](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/UIProcess/API/wpe/WPEWebViewPlatform.cpp#L330); read). The old libwpe view does the same, with a single-finger scroll/click helper ([`WPEWebViewLegacy.cpp` 217–252](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/UIProcess/API/wpe/WPEWebViewLegacy.cpp#L217); read).

**1.6 No settings flags.** `WebKitSettings.cpp` contains no property with "viewport", "touch", "pinch" or "scale" in its name (searched; the word "viewport" appears nowhere in the file); the only gesture-named one is `enable-back-forward-navigation-gestures` ([`WebKitSettings.cpp`](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/UIProcess/API/glib/WebKitSettings.cpp); read). The internal preferences that matter here exist (`VisualViewportEnabled`, `VisualViewportAPIEnabled`, both default on in the WebKit build, and `LayoutViewportHeightExpansionFactor`) but are not exposed through the GLib settings API; `LayoutViewportHeightExpansionFactor` has `status: embedder` and a default of 0 except on watchOS or with `FLEXIBLE_VIEW_SCALE_FACTOR` ([`UnifiedWebPreferences.yaml` at `LayoutViewportHeightExpansionFactor`, `VisualViewportEnabled`, `VisualViewportAPIEnabled`](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WTF/Scripts/Preferences/UnifiedWebPreferences.yaml); read). I did not check whether the experimental-features API (`webkit_settings_get_all_features`) lists any of them.

## 2. Automation: touch, pinch, page scale

**2.1 Playwright's WebKit protocol** (`~/.cache/ms-playwright/webkit-2370/protocol.json`; read and searched with a script). Domains include `Input` and `Emulation`. `Input` has `dispatchKeyEvent`, `dispatchMouseEvent`, `dispatchWheelEvent`, `dispatchTapEvent` and `dispatchTouchEvent`. `dispatchTouchEvent` takes a `type` (`touchStart`, `touchMove`, `touchEnd`, `touchCancel`) and a list of `touchPoints`, each with `x`, `y` (CSS pixels, relative to the main frame's viewport) and an `id`, "unique within an event". `Emulation` has `setDeviceMetricsOverride` (`width`, `height`, `fixedLayout`, `deviceScaleFactor`), `setOrientationOverride`, and no scale. The words "pinch", "visualViewport" and "magnif" occur nowhere in the file; the only page-zoom command is `Playwright.setPageZoomFactor` (layout zoom).

**2.2 What `dispatchTouchEvent` does with several points.** Playwright's patch builds a `WebTouchEvent` from all the points and sends `Messages::WebPage::TouchEvent` straight to the web process ([`browser_patches/webkit/patches/bootstrap.diff` v1.64.1, `WebPageInspectorInputAgent::dispatchTouchEvent`](https://github.com/microsoft/playwright/blob/v1.64.1/browser_patches/webkit/patches/bootstrap.diff) around lines 13879–13935; read). The page gets `touchstart` and so on; the UI side's gesture recognizers (GTK's zoom gesture, §1.4) are not involved. Playwright's public `page.touchscreen` has only `tap` (ran: `Object.getOwnPropertyNames` shows `constructor,tap`). So two fingers do not pinch, whichever way they are sent. Not verified by running: I did not send a raw two-point touch event, because Playwright's API gives no way to send protocol messages for WebKit.

**2.3 WebDriver (`WebKitWebDriver`, `WPEWebDriver`).** The W3C pointer type `touch` exists in the driver's parser ([`Source/WebDriver/Actions.h`](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebDriver/Actions.h) line 34), but the browser side is a per-port build switch:

- **GTK:** `WEBKIT_OPTION_DEFAULT_PORT_VALUE(ENABLE_WEBDRIVER_TOUCH_INTERACTIONS PRIVATE OFF)` ([`OptionsGTK.cmake` line 159](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/cmake/OptionsGTK.cmake#L159)). With it off, a touch input source fails with "Touch input sources are not yet supported." ([`WebAutomationSession.cpp` line 2846](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/UIProcess/Automation/WebAutomationSession.cpp#L2846)). (read)
- **WPE:** on only when the new WPE platform API is built (`OptionsWPE.cmake` lines 288–295, `if (ENABLE_WPE_PLATFORM) ... TOUCH_INTERACTIONS ON`), and not for the old libwpe view ("Touch event emulation is not supported for the legacy libwpe API"). Each step is one finger: `platformSimulateTouchInteraction` takes a single location and creates touch events with sequence id `0` for down, up and move ([`WebAutomationSessionWPE.cpp` 508–535](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/UIProcess/Automation/libwpe/WebAutomationSessionWPE.cpp#L508); read). Even there, the events are plain touches, so no pinch.

So a W3C Actions two-finger pinch is not supported by WebKit's Linux drivers (read). The WebKitWebDriver binaries are not in Playwright's bundle on this server (`bin/` holds `MiniBrowser`, `WPEGPUProcess`, `WPENetworkProcess`, `WPEWebProcess`; ran `ls`), and I did not check whether the system has one installed. Whether the build in the bundle enabled `ENABLE_WPE_PLATFORM` is likely, since it reports the platform-API calls (`wpe_display_headless_new` is in the library, ran), but whether it enabled WebDriver touch is not verified.

**2.4 Remote inspector.** The Inspector/Automation protocols give DOM, Runtime and Page access, and Playwright's patch adds the commands in §2.1. Nothing named scale, pinch or visual viewport appears in the protocol file (searched). Not verified: Web Inspector's own protocol (`Inspector.json`) in the source tree, which I did not read.

**2.5 What does work: the API call from §1 through `ctypes`.** The appendix script loads the bundle's own `libWPEWebKit-2.0.so.1`, makes a headless view, loads HTML, calls the magnification function and runs JavaScript. It needs `LD_LIBRARY_PATH` and three `WEBKIT_*` environment variables copied from the bundle's `MiniBrowser` launcher script (ran; the launcher text is in `minibrowser-wpe/MiniBrowser`).

## 3. How faithful the Linux ports are to iOS Safari

**3.0 What is shared and what is not.** WebCore (layout, the DOM, `visualViewport`, `getBoundingClientRect`, fixed positioning) is one code base for every port. What differs by port is who owns the window, the scrolling and the zooming. On iOS that is UIKit in the UI process, which sends the web page its visible rectangle, its scale and its layout viewport in a message, `WebPage::updateVisibleContentRects` ([`WebPageIOS.mm` 3581 onward](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/WebProcess/WebPage/ios/WebPageIOS.mm#L3581); read). On GTK/WPE the page itself keeps the scroll position and the scale.

**3.1 (a) Client coordinates: shared WebCore, shown on the Linux port.** In WebCore, client coordinates are computed by `documentToClientOffset()`: the offset is "minus the visible content rect's location" (the visual viewport's corner), divided by the page-zoom and frame scale. Only a site-specific quirk, on iOS only, switches it to the layout viewport's corner:

```cpp
if (document && document->quirks().shouldUseLayoutViewportForClientRects())
    clientOrigin = -toFloatSize(layoutViewportRect().location());
else
    clientOrigin = -toFloatSize(visibleContentRect().location());
```

([`LocalFrameView.cpp` 6385–6394](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebCore/page/LocalFrameView.cpp#L6385); [`Quirks.cpp` 1039–1048](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebCore/page/Quirks.cpp#L1039), where the function returns `false` unless `PLATFORM(IOS_FAMILY)` and the site matches ("discord.com"); read.) Mouse and pointer events use the same function: `MouseRelatedEvent::pagePointToClientPoint` calls `frameView->documentToClientPoint` ([`MouseRelatedEvent.cpp` 112, 148–153](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebCore/dom/MouseRelatedEvent.cpp#L112); read). I did not send a real pointer event on the Linux port (the headless display has no pointer device).

*Ran (rectangles):* scale 2, `scrollTo(0, 500)`, an absolutely placed box at page y 600: `getBoundingClientRect().top` was 100, which is 600 − `visualViewport.pageTop` (500). The layout viewport's corner was at page y 150 at that moment (`offsetTop` 350 = 500 − 150); measured from it the answer would have been 450. So the Linux port measures from the visible area's corner, as the iPhone did. On the same run, `scrollY` read 500, equal to `pageTop`.

*How it differs from the spec and Chromium:* the CSSOM View draft says `clientX`/`clientY` are "relative to the origin of the viewport", and defines "The layout viewport is the owner Window's viewport" ([CSSOM View](https://drafts.csswg.org/cssom-view/); read). WebKit's choice is a long-open bug: "Developers typically expect APIs like MouseEvent.clientX/Y and getBoundingClientRect to use the same co-ordinate system as position:fixed ... In Safari's new visual viewport model these APIs return visual co-ordinates instead" (WebKit bug [170981](https://bugs.webkit.org/show_bug.cgi?id=170981), reported 2017-04-19, status NEW when read), and [257375](https://bugs.webkit.org/show_bug.cgi?id=257375) (2023-05-26, NEW) shows the offset problem for overlays on iOS. Both are open, so this is current behaviour, not a regression we caused. Both bugs are about WebKit generally, and the code path is shared (read).

**Classification:** shared WebCore behaviour in all ports; no setting; only the `discord.com` quirk (iOS-only) changes it.

**3.2 (b) `visualViewport` events arriving late during a pinch: iOS UI-process behaviour.** The Visual Viewport part of CSSOM View says the `resize` event for the visual viewport fires in the "run the resize steps" part of the rendering update, if its scale, width or height changed since the last time, and scroll events are queued per document and fired in the same rendering update ([CSSOM View §13.1, §13.2](https://drafts.csswg.org/cssom-view/); read). So even by the spec, events follow the frame, not the finger. In WebKit's iOS path, the page learns the scale and visible rectangle only when UIKit sends `updateVisibleContentRects` (the page "scales" in `scalePage(...)` inside it, [`WebPageIOS.mm` 3060–3078, 3581–3741](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/WebProcess/WebPage/ios/WebPageIOS.mm#L3581); read), while UIKit's scroll view already moves the picture each frame. That ordering is why the picture can be ahead of the page (a design reading of the code; I did not measure iOS).

On the Linux ports I stepped the scale from 1 to 3 in nine calls 30ms apart (ran): every `visualViewport` `resize` event (and the `scroll` events caused by scaling about the view's centre) arrived in the same moment as its call, with no lag to show. The GTK real pinch is another case again: transient zoom keeps the page unaware until the gesture ends (§1.4), the opposite of iOS's "reports late" (read). Neither reproduces the lateness we saw. **Classification:** iOS UIKit-process behaviour. The Linux ports cannot show it.

Also by running: `gesturestart`/`gesturechange`/`gestureend` did not fire during programmatic scaling on WPE; in the bare WPE view `GestureEvent` was `undefined`, but in Playwright's WebKit with `hasTouch` it was `function` (ran, two different runs). The build switch for iOS gesture events, `ENABLE_IOS_GESTURE_EVENTS`, is defined default-off and neither `OptionsGTK.cmake` nor `OptionsWPE.cmake` turns it on (searched; read). Our inspector listens for `gesturestart` (its README); that route cannot be exercised here.

**3.3 (c) Fixed elements, the layout viewport and the keyboard.**

*Under pinch zoom — shared WebCore, shown (ran).* `LocalFrameView::updateLayoutViewport()` moves the layout viewport the minimum needed to keep the visual viewport inside it (`computeLayoutViewportOrigin(visualViewportRect(), ...)`), so fixed elements follow the visual viewport only after it has left the layout viewport ([`LocalFrameView.cpp` 1985–2018](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebCore/page/LocalFrameView.cpp#L1985); read). That matches the run in §1.3: at 2× with offset 0 the fixed bottom box sat at y 650, off the 350px visible area; after scrolling to page y 500 the layout viewport had moved to y 150 and the box sat at the bottom edge (client y 300 + 50 = 350). Whether the layout viewport follows depends on `scrollBehaviorForFixedElements()` (`StickToViewportBounds` if the `backgroundShouldExtendBeyondPage` setting is on, else `StickToDocumentBounds`, [line 6859](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebCore/page/LocalFrameView.cpp#L6859); read). I did not see what that setting is on iOS or in this build.

*On iOS the numbers come from the UI process instead.* In `updateVisibleContentRects`, iOS takes the layout viewport from the UI process (`visibleContentRectUpdateInfo.layoutViewportRect()`) and installs it with `setLayoutViewportOverrideRect`; when the unobscured rectangle differs, it also installs a visual-viewport override from `unobscuredContentRectRespectingInputViewBounds()` ([`WebPageIOS.mm` 3612–3741](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/WebProcess/WebPage/ios/WebPageIOS.mm#L3612); read). Those two override setters are called from iOS code only in what I searched (`WebPageIOS.mm`; not searched: every other file). That "respecting input view bounds" rectangle is how the keyboard shrinks the visual viewport on iOS.

*Layout height expansion (iOS-side, a setting).* `expandedLayoutViewportSize(...)` with `LayoutViewportHeightExpansionFactor` makes the layout viewport taller than the screen (`(1 + factor) × height`, capped at the document height) ([`LocalFrameView.cpp` 1833–1846](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebCore/page/LocalFrameView.cpp#L1833), used at [`WebPageIOS.mm` 3075–3078](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebKit/WebProcess/WebPage/ios/WebPageIOS.mm#L3075); read). Its default is 0 except watchOS or `FLEXIBLE_VIEW_SCALE_FACTOR` (§1.6). Whether iOS 26 Safari turns it on, I did not find; it is not verified.

*Page scale is applied differently.* `Frame::frameScaleFactor()` returns 1 for the main frame when `page->delegatesScaling()` is true ("Main frame is scaled with respect to the container"), else the page scale ([`Frame.cpp` 405–430](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebCore/page/Frame.cpp#L405); read). `devicePixelRatio` multiplies in `frameScaleFactor() * pageZoomFactor()` ([`LocalDOMWindow.cpp` 1784–1798](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebCore/page/LocalDOMWindow.cpp#L1784); read), and `innerWidth`/`innerHeight` come from `unobscuredContentRectIncludingScrollbars()` (line 1399; read). On the Linux port the run shows both change under page scale (`devicePixelRatio` 2, `innerWidth` 195 at 2×; ran). A comment in `LocalFrameView::visibleDocumentRect` says "On iOS, pageScaleFactor is always 1 here" ([`LocalFrameView.cpp` line 2057](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebCore/page/LocalFrameView.cpp#L2057); read). I did not find where `setDelegatesScaling` is called, so which ports delegate is not verified. The practical point: **on the Linux port, `devicePixelRatio` and `innerWidth` move with the pinch scale; do not assume they do on an iPhone.** Whether they do on iOS 26 is not verified here.

*On-screen keyboard:* no equivalent on the Linux ports. There is no input-view API that feeds a visual-viewport override (read: the override setter is not reachable from GTK/WPE API; see above). **Classification:** pinch zoom + fixed layout = shared WebCore (shown); layout viewport source, keyboard shrink and height expansion = iOS-process and iOS-only settings.

**3.4 (d) Safari's bottom toolbar overlapping the fixed layout.** The toolbar is part of Safari's own UI. WebKit receives it as "obscured insets" from the UI process. `layoutViewportRectIncludingObscuredInsets()` adds `page->obscuredInsets()` on iOS and `obscuredContentInsets()` elsewhere ([`LocalFrameView.cpp` 2085–2106](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.2/Source/WebCore/page/LocalFrameView.cpp#L2085); read). That is the shared WebCore hook for the gap between "fixed layout" and "visual viewport" that our README describes for iOS 26. The Linux GLib API has no call that sets obscured insets (searched the settings and WebView docs for the call; none found; not verified for every API). The iOS 26 floating toolbar behaviour itself (the layout running under the toolbar, which the README's probe measures) is Safari/UIKit; I found nothing in WebKit's source that explains iOS 26's specific change, and did not look for a release note. **Classification:** iOS UIKit-process behaviour. The Linux ports cannot show it.

## 4. Summary table

| Behaviour | Where it comes from | Shown on the Linux ports? | Evidence |
|---|---|---|---|
| (a) rects and pointer positions measured from the visible area's corner | Shared WebCore (`documentToClientOffset`); iOS-only `discord.com` quirk | Yes, rects (ran); pointer events not run | §3.1 |
| (b) `visualViewport` events late during a pinch | iOS: UI process sends rects in a message (`updateVisibleContentRects`); spec fires events at rendering update | No (events were instant; GTK's real pinch behaves the other way) | §3.2 |
| (c1) fixed element off screen / follows the layout viewport under pinch | Shared WebCore (`updateLayoutViewport`) | Yes (ran) | §1.3, §3.3 |
| (c2) layout viewport and visual viewport under the on-screen keyboard | iOS UI process (`layoutViewportRect`, `unobscuredContentRectRespectingInputViewBounds` overrides) | No | §3.3 |
| (d) bottom toolbar overlapping the fixed layout | Safari/UIKit obscured insets | No | §3.4 |
| `devicePixelRatio` / `innerWidth` under pinch | Shared code, but depends on `delegatesScaling()` | They change on the Linux port (ran); iOS not verified | §3.3 |
| `pointer: coarse` | Input devices | WPE bare view: `coarse` false, `fine` false, `hover: none` (ran); Playwright `hasTouch` context: `coarse` true (ran) | §5 |

## 5. What we could run on this server (no sudo, user space)

**Works now**

1. **The page-scale harness** (appendix): WPE WebKit 2.55.0 from the Playwright bundle, driven from Python's `ctypes`. It starts in about 7 seconds (ran: 6.7s for the whole script) and needs no compiler, no display and no extra packages. It can set a precise page scale, scroll, run any JavaScript and read `visualViewport`, rectangles and fixed-element positions from real WebKit. This replaces "our model of Safari in Chromium" with WebKit's own convention for the corner-of-view and fixed-layout questions. It could also load our test page, from a dev server the owner starts; I did not run that, because the task forbade a dev server. Not verified: that our inspector's JavaScript runs correctly in it (the bare view reports `pointer: coarse` false, so the touch bar would not show; a user script that overrides `matchMedia` might fix that, untried).
2. **Playwright's WebKit** (already used): `isMobile: true` with a 390-wide viewport gives iPhone-like shrink-to-fit (ran: a 980px-wide page with no meta viewport gave `visualViewport.scale` 0.398, `innerWidth` 980) and `hasTouch` gives `pointer: coarse` (ran: true, `hover: none` true; `navigator.maxTouchPoints` was 0). Taps work, pinch does not (§2).
3. **Stepping the scale to imitate a pinch's path** (appendix, ran with nine steps). It lets us check that the bar keeps its place and size when the page reports each scale change, as long as we remember it reports instantly, unlike iOS.

**Tried and blocked**

- **GTK port headed.** Needs a display: `DISPLAY` and `WAYLAND_DISPLAY` are empty and no `Xvfb`, `xvfb-run`, `weston` or `cage` is installed (ran: `which` found none). A user-space X server could probably be unpacked from Ubuntu `.deb` files into a home folder the way the WebKit libraries were, but that would give only a window, not a touch device; the real GTK pinch needs two touch points. A virtual touch device would need `/dev/uinput`, which is `root:input` mode `crw-rw----`, and this account is not in the `input` group (ran: `ls -l /dev/uinput`, `id -nG`). So the GTK two-finger path stays out of reach. Not verified: whether `GDK_BACKEND=broadway` or similar could inject touches; I did not look for it.

**Out of reach (needs iOS or macOS)**

- The real pinch (UIKit scroll-view zoom), its late reports, rubber-banding at the end of a zoom-out, and `gesturestart`/`gesturechange` events.
- The on-screen keyboard's effect on the visual viewport, and Safari's floating toolbar/URL pill and the layout running under it (iOS 26).
- iOS's own choice of layout viewport and any height expansion.
- Apple's Xcode iOS Simulator and Safari's Web Inspector over USB need macOS. Hosted real-device services were not looked at. Not verified; both are outside this server.

**Where this leaves testing.** For the questions "where does a box measure from" and "where does a fixed bar land at scale N when the visible area is at offset X", the WPE harness gives real WebKit answers on this server. For "does the bar stay put during a live pinch", "after the keyboard" and "above the toolbar", only the iPhone (or a Mac simulator) can answer, as `src/dev/motion-inspector/README.md` already says.

## Appendix: the harness (ran 2026-11-10)

Python 3.14 standard library only. Run it with the bundle's launcher environment (copied from `minibrowser-wpe/MiniBrowser`), `python3 -I -u`:

```sh
D=~/.cache/ms-playwright/webkit-2370/minibrowser-wpe
WEBKIT_EXEC_PATH=$D/bin WEBKIT_INJECTED_BUNDLE_PATH=$D/lib WEBKIT_INSPECTOR_RESOURCES_PATH=$D/share \
LD_LIBRARY_PATH=$D/lib:$D/sys/lib python3 -I -u wpe_harness.py
```

```python
import ctypes, os, time
D = os.path.expanduser('~/.cache/ms-playwright/webkit-2370/minibrowser-wpe')
wk = ctypes.CDLL(D + '/lib/libWPEWebKit-2.0.so.1', mode=ctypes.RTLD_GLOBAL)
gl = ctypes.CDLL('libglib-2.0.so.0'); go = ctypes.CDLL('libgobject-2.0.so.0')
P = ctypes.c_void_p
wk.wpe_display_headless_new.restype = P
wk.webkit_web_view_get_type.restype = ctypes.c_size_t
go.g_object_new.restype = P; go.g_object_new.argtypes = [ctypes.c_size_t, ctypes.c_char_p, P, P]
wk.webkit_web_view_get_wpe_view.restype = P; wk.webkit_web_view_get_wpe_view.argtypes = [P]
wk.wpe_view_get_toplevel.restype = P; wk.wpe_view_get_toplevel.argtypes = [P]
wk.wpe_toplevel_resize.argtypes = [P, ctypes.c_int, ctypes.c_int]
wk.webkit_web_view_load_html.argtypes = [P, ctypes.c_char_p, ctypes.c_char_p]
CB = ctypes.CFUNCTYPE(None, P, P, P)
wk.webkit_web_view_evaluate_javascript.argtypes = [P, ctypes.c_char_p, ctypes.c_ssize_t, P, P, P, CB, P]
wk.webkit_web_view_evaluate_javascript_finish.argtypes = [P, P, P]
wk.webkit_web_view_evaluate_javascript_finish.restype = P
wk.jsc_value_to_string.argtypes = [P]; wk.jsc_value_to_string.restype = ctypes.c_char_p
gl.g_main_context_iteration.argtypes = [P, ctypes.c_int]
wk.webkit_web_view_set_magnification.argtypes = [P, ctypes.c_double]

def pump(sec):                       # run the GLib main loop for a while
    t = time.time()
    while time.time() - t < sec: gl.g_main_context_iteration(None, 0); time.sleep(0.005)

view = go.g_object_new(wk.webkit_web_view_get_type(), b"display", wk.wpe_display_headless_new(), None)
wk.wpe_toplevel_resize(wk.wpe_view_get_toplevel(wk.webkit_web_view_get_wpe_view(view)), 390, 700)

def js(code):                        # evaluate JavaScript, return its string value
    out = {}
    def cb(src, res, ud):
        v = wk.webkit_web_view_evaluate_javascript_finish(view, res, None)
        out['v'] = wk.jsc_value_to_string(v).decode() if v else None
    c = CB(cb)
    wk.webkit_web_view_evaluate_javascript(view, code.encode(), -1, None, None, None, c, None)
    t = time.time()
    while 'v' not in out and time.time() - t < 5: gl.g_main_context_iteration(None, 0); time.sleep(0.005)
    return out.get('v')

wk.webkit_web_view_load_html(view, b'''<meta name=viewport content="width=device-width, initial-scale=1">
<body style="margin:0;height:3000px"><div id=f style="position:fixed;bottom:0;width:50px;height:50px"></div>''', b"http://localhost/")
pump(2)
STATE = "JSON.stringify({s:visualViewport.scale,ot:visualViewport.offsetTop,pt:visualViewport.pageTop," \
        "iw:innerWidth,dpr:devicePixelRatio,fixedTop:document.getElementById('f').getBoundingClientRect().top})"
print(js(STATE))
wk.webkit_web_view_set_magnification(view, 2.0); pump(1); print(js(STATE))
js("scrollTo(0,500)"); pump(.5); print(js(STATE))
os._exit(0)                          # skip teardown; the headless view is throwaway
```

Output on this server (WPE WebKit 2.55.0): `{"s":1,...,"fixedTop":650}`, then `{"s":2,"iw":195,"dpr":2,"fixedTop":650}` (off the 350px visible area), then `{"s":2,"ot":350,"pt":500,"fixedTop":300}`. The EGL "permission denied" lines on `/dev/dri` are harmless warnings (ran).

## Sources

- WebKitGTK reference, `webkit_web_view_set_magnification` and `WebKitWebView:magnification`: https://webkitgtk.org/reference/webkitgtk/stable/method.WebView.set_magnification.html, https://webkitgtk.org/reference/webkitgtk/stable/property.WebView.magnification.html (library version 2.54.2)
- WebKit source at tag `webkitgtk-2.54.2`: https://github.com/WebKit/WebKit/tree/webkitgtk-2.54.2 — files named in each section
- Playwright's WebKit patch and protocol: https://github.com/microsoft/playwright/blob/v1.64.1/browser_patches/webkit/patches/bootstrap.diff; `~/.cache/ms-playwright/webkit-2370/protocol.json` (on disk)
- CSSOM View (Visual Viewport API, events, client coordinates): https://drafts.csswg.org/cssom-view/
- WebKit bugs: https://bugs.webkit.org/show_bug.cgi?id=170981, https://bugs.webkit.org/show_bug.cgi?id=257375
- This repo: `src/dev/motion-inspector/README.md`, bullet "Pinch zoom" and the "Tests" bullet (the question's frame)
