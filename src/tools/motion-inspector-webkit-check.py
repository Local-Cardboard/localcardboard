# Checks of the motion inspector's pinch-zoom placement in real WebKit
# (src/dev/motion-inspector/README.md, "Pinch zoom"). Chromium and WebKit measure
# boxes from different corners once the page is pinch-zoomed, and every iPhone
# browser is WebKit; `npm run motion:check` only imitates that inside Chromium.
#
#   npm run motion:check:webkit
#
# It loads the inspector's test page from the dev server on 127.0.0.1:3000 (start
# one first: `npx next dev -H 127.0.0.1`; MOTION_CHECK_URL points elsewhere) in the
# WPE WebKit that Playwright installs (`npx playwright install webkit`, set up as
# CLAUDE.local.md describes), sets the pinch scale with WebKit's own
# webkit_web_view_set_magnification (WebKit 2.54+), pans, and reads where the bar,
# the Inspect outline and its card are. How this was found, and what WebKit on
# Linux cannot show (Safari's late reports during a pinch, its toolbar, the
# keyboard): docs/research/webkit-linux-ports-vs-ios-safari.md.
#
# Python's standard library only (ctypes drives WebKit's C API; Playwright has no
# command for the pinch scale). It re-runs itself with the WebKit bundle's library
# path. It is no part of `npm test` or CI: it needs this WebKit and a dev server.
# The bare WPE view has no touch device, so the page takes the mouse path: the bar
# follows the zoom. The touch path (the bar away while fingers move) is checked in
# `npm run motion:check`.

import ctypes
import glob
import json
import os
import sys
import time

BASE = os.environ.get("MOTION_CHECK_URL", "http://127.0.0.1:3000")
VERBOSE = bool(os.environ.get("MOTION_CHECK_VERBOSE"))
bundles = sorted(glob.glob(os.path.expanduser("~/.cache/ms-playwright/webkit-*/minibrowser-wpe")))
if not bundles:
    sys.exit("No WebKit found under ~/.cache/ms-playwright. Run: npx playwright install webkit")
D = bundles[-1]

# WebKit's helper processes and libraries are found through the environment, which
# the dynamic loader reads at start-up: run again with it set.
if os.environ.get("WEBKIT_EXEC_PATH") != D + "/bin":
    env = dict(
        os.environ,
        WEBKIT_EXEC_PATH=D + "/bin",
        WEBKIT_INJECTED_BUNDLE_PATH=D + "/lib",
        WEBKIT_INSPECTOR_RESOURCES_PATH=D + "/share",
        LD_LIBRARY_PATH=D + "/lib:" + D + "/sys/lib",
    )
    os.execve(sys.executable, [sys.executable, "-I", "-u", os.path.abspath(__file__)], env)

wk = ctypes.CDLL(D + "/lib/libWPEWebKit-2.0.so.1", mode=ctypes.RTLD_GLOBAL)
gl = ctypes.CDLL("libglib-2.0.so.0")
go = ctypes.CDLL("libgobject-2.0.so.0")
P = ctypes.c_void_p
wk.wpe_display_headless_new.restype = P
wk.webkit_web_view_get_type.restype = ctypes.c_size_t
go.g_object_new.restype = P
go.g_object_new.argtypes = [ctypes.c_size_t, ctypes.c_char_p, P, P]
wk.webkit_web_view_get_wpe_view.restype = P
wk.webkit_web_view_get_wpe_view.argtypes = [P]
wk.wpe_view_get_toplevel.restype = P
wk.wpe_view_get_toplevel.argtypes = [P]
wk.wpe_toplevel_resize.argtypes = [P, ctypes.c_int, ctypes.c_int]
wk.webkit_web_view_load_uri.argtypes = [P, ctypes.c_char_p]
CB = ctypes.CFUNCTYPE(None, P, P, P)
wk.webkit_web_view_evaluate_javascript.argtypes = [P, ctypes.c_char_p, ctypes.c_ssize_t, P, P, P, CB, P]
wk.webkit_web_view_evaluate_javascript_finish.argtypes = [P, P, P]
wk.webkit_web_view_evaluate_javascript_finish.restype = P
wk.jsc_value_to_string.argtypes = [P]
wk.jsc_value_to_string.restype = ctypes.c_char_p
gl.g_main_context_iteration.argtypes = [P, ctypes.c_int]
wk.webkit_web_view_set_magnification.argtypes = [P, ctypes.c_double]

WIDTH, HEIGHT = 1200, 900


def pump(seconds):
    """Let WebKit work: run the GLib main loop for a while."""
    end = time.time() + seconds
    while time.time() < end:
        gl.g_main_context_iteration(None, 0)
        time.sleep(0.005)


view = go.g_object_new(wk.webkit_web_view_get_type(), b"display", wk.wpe_display_headless_new(), None)
wk.wpe_toplevel_resize(wk.wpe_view_get_toplevel(wk.webkit_web_view_get_wpe_view(view)), WIDTH, HEIGHT)


def js(body, timeout=10):
    """Run a function body in the page and return its JSON-able result."""
    out = {}

    def done(_source, result, _data):
        value = wk.webkit_web_view_evaluate_javascript_finish(view, result, None)
        out["v"] = wk.jsc_value_to_string(value).decode() if value else "null"

    callback = CB(done)
    code = "JSON.stringify((() => {" + body + "})() ?? null)"
    wk.webkit_web_view_evaluate_javascript(view, code.encode(), -1, None, None, None, callback, None)
    end = time.time() + timeout
    while "v" not in out and time.time() < end:
        gl.g_main_context_iteration(None, 0)
        time.sleep(0.005)
    if "v" not in out:
        raise TimeoutError(body[:80])
    return json.loads(out["v"])


def zoom(scale):
    wk.webkit_web_view_set_magnification(view, float(scale))
    pump(0.5)


results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    if not ok or VERBOSE:
        print(("ok  " if ok else "FAIL") + " " + name + (f"  — {detail}" if detail else ""))


# In WebKit a box is measured from the corner of what is on screen (WebKit bug
# 170981), so a box times the scale is where it is on screen, in screen px.
ROOT = 'const root = document.querySelector("[data-motion-inspector]").shadowRoot; const v = visualViewport;'
ON_SCREEN = """
const onScreen = (el) => {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const round = (n) => Math.round(n * 10) / 10;
  return { left: round(r.left * v.scale), top: round(r.top * v.scale),
           width: round(r.width * v.scale), height: round(r.height * v.scale) };
};
"""


def bar():
    return js(ROOT + ON_SCREEN + 'return onScreen(root.querySelector(".clip"));')


def placed(box, rest, slack=1.5):
    """Bottom centre of the view, 16px up, at its resting size."""
    return (
        box is not None
        and abs(box["left"] + box["width"] / 2 - WIDTH / 2) <= slack
        and abs(HEIGHT - (box["top"] + box["height"]) - 16) <= slack
        and abs(box["width"] - rest["width"]) <= slack
        and abs(box["height"] - rest["height"]) <= slack
    )


wk.webkit_web_view_load_uri(view, (BASE + "/motion-test").encode())
end = time.time() + 60
ready = False
while time.time() < end and not ready:
    pump(0.5)
    try:
        ready = js('return !!document.querySelector("[data-motion-inspector]")?.shadowRoot?.querySelector(".panel[data-ready]");')
    except TimeoutError:
        pass
if not ready:
    sys.exit(f"The inspector never appeared at {BASE}/motion-test. Is the dev server running?")
pump(1.5)

rest = bar()
check("WebKit: the bar rests at the bottom centre", placed(rest, rest), json.dumps(rest))
check(
    "WebKit: this view takes the mouse path (no touch device)",
    js('return !matchMedia("(pointer: coarse)").matches;'),
)

zoom(3)
state = js("const v = visualViewport; return { scale: v.scale, left: v.offsetLeft, top: v.offsetTop, w: v.width, h: v.height, iw: innerWidth, cw: document.documentElement.clientWidth };")
zoomed = bar()
check(
    "WebKit, 3x pinch scale: the bar is at the bottom centre of what is on screen, at its normal size",
    state["scale"] == 3 and placed(zoomed, rest),
    json.dumps({"viewport": state, "bar": zoomed}),
)

# A pinch's path: the scale in steps, as the page hears of it. (WebKit on Linux
# reports each step at once; Safari on the phone reports late, which only the phone shows.)
zoom(1)
path = []
for step in (1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3):
    wk.webkit_web_view_set_magnification(view, step)
    pump(0.12)  # WebKit reports a step 60 to 100ms after it (measured here, Nov 10, 2026)
    path.append(placed(bar(), rest))
check("WebKit: the bar keeps its place and size at every step of a zoom from 1x to 3x", all(path), json.dumps(path))

js("scrollBy(240, 300);")
pump(0.5)
panned_state = js("const v = visualViewport; return { left: v.offsetLeft, top: v.offsetTop, pageTop: v.pageTop };")
panned = bar()
check(
    "WebKit: still there after panning",
    panned_state["pageTop"] > 100 and placed(panned, rest),
    json.dumps({"viewport": panned_state, "bar": panned}),
)

# Inspect, with the pointer in the middle of the view, over whatever is there. The view has
# no pointer device, so the move is dispatched; WebKit's own events carry the same
# on-screen coordinates (MouseRelatedEvent::pagePointToClientPoint).
js("window.__motionInspector.toggleInspect();")
pump(0.5)  # the overlays mount, and start listening, on the next render
js(
    """
const v = visualViewport;
const x = v.width / 2, y = v.height / 2;
document.elementFromPoint(x, y).setAttribute("data-webkit-target", "");
window.dispatchEvent(new PointerEvent("pointermove", {
  clientX: x, clientY: y, pointerType: "mouse", bubbles: true }));
"""
)
pump(1.0)
overlay = js(
    ROOT
    + ON_SCREEN
    + """
const box = root.querySelector(".inspect-box");
const target = document.querySelector("[data-webkit-target]");
return {
  target: onScreen(target),
  outline: onScreen(box),
  line: box ? Math.round(parseFloat(getComputedStyle(box).boxShadow.split(" ").pop()) * v.scale * 10) / 10 : null,
  card: onScreen(root.querySelector(".inspect-card")),
};
"""
)
same_box = overlay["outline"] is not None and all(
    abs(overlay["outline"][k] - overlay["target"][k]) <= 1.5 for k in ("left", "top", "width", "height")
)
check(
    "WebKit, zoomed and panned: the Inspect outline is on its element, with a thin line",
    same_box and overlay["line"] is not None and abs(overlay["line"] - 1.5) <= 0.2,
    json.dumps({k: overlay[k] for k in ("target", "outline", "line")}),
)
card = overlay["card"]
check(
    "WebKit, zoomed and panned: the Inspect card is on screen at its normal size",
    card is not None
    and abs(card["width"] - 300) <= 1.5
    and card["left"] >= 0
    and card["top"] >= 0
    and card["left"] + card["width"] <= WIDTH
    and card["top"] + card["height"] <= HEIGHT,
    json.dumps(card),
)
js("window.__motionInspector.toggleInspect();")

zoom(1)
back = bar()
check("WebKit: zoomed back out, the bar is at its usual place", placed(back, rest, 0.5), json.dumps(back))

print(f"{sum(results)}/{len(results)} passed")
sys.stdout.flush()
os._exit(0 if all(results) else 1)  # skip WebKit's teardown: the view is throwaway
