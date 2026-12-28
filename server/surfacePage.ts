import { kitAssets } from "./kits.ts";
import {
  type Mode,
  type Palette,
  schemeCss,
  type Theme,
  themeById,
  tokenThemeCss,
  viewerThemeCss,
} from "./themes.ts";

// The kit's two custom SVG accent ramps (teal, coral) aren't in the theme
// palette, so they carry their own light/dark values. Like the theme tokens
// they pin to a forced mode (no media query) when one is given, else flip with
// the OS — kept in sync via the shared schemeCss. Dark overrides only bg/text;
// the line color is shared, so it's repeated in both maps.
const KIT_ACCENTS_LIGHT: Record<string, string> = {
  "c-teal-bg": "#e1f4f1",
  "c-teal-line": "#1fa996",
  "c-teal-text": "#0c6e62",
  "c-coral-bg": "#fdece5",
  "c-coral-line": "#e8835e",
  "c-coral-text": "#a44f28",
};
const KIT_ACCENTS_DARK: Record<string, string> = {
  ...KIT_ACCENTS_LIGHT,
  "c-teal-bg": "rgba(31, 169, 150, 0.18)",
  "c-teal-text": "#6fd0c2",
  "c-coral-bg": "rgba(232, 131, 94, 0.18)",
  "c-coral-text": "#f0a987",
};
const kitAccentCss = (mode?: Mode): string => schemeCss(KIT_ACCENTS_LIGHT, KIT_ACCENTS_DARK, mode);

// Force the document's used color-scheme so the UA-painted canvas, scrollbars,
// and native form controls follow the same scheme as the theme vars (the vars
// alone don't drive those). Pinned frames get a single scheme; unpinned/direct
// loads opt into both schemes so the browser can resolve the user's system mode.
const colorSchemeCss = (mode?: Mode): string => `:root{color-scheme:${mode ?? "light dark"}}`;

// Origins html surfaces may load external resources from. Mirrors the allowlist
// agents already know from Claude's inline widget surface.
const CDN_ALLOWLIST = [
  "https://cdnjs.cloudflare.com",
  "https://esm.sh",
  "https://cdn.jsdelivr.net",
  "https://unpkg.com",
  "https://fonts.googleapis.com",
  "https://fonts.gstatic.com",
];

const cdns = CDN_ALLOWLIST.join(" ");

// `origin` is the server's own origin, added to img/media so uploaded assets
// (served at <origin>/a/:id) embed by URL. It is needed because the iframe runs
// at an opaque origin (sandbox without allow-same-origin), so `'self'` matches
// nothing, and a local http origin isn't covered by the `https:` source.
function buildCsp(origin: string): string {
  return [
    `default-src 'none'`,
    `script-src 'unsafe-inline' ${cdns}`,
    `style-src 'unsafe-inline' ${cdns}`,
    `font-src ${cdns} data:`,
    `img-src https: data: blob: ${origin}`,
    `connect-src ${cdns}`,
    `media-src https: data: blob: ${origin}`,
  ].join("; ");
}

// Static design tokens exposed to html surfaces — fonts and radii. The COLOR tokens
// (--color-*) are theme-dependent and injected separately by renderHtmlPage via
// tokenThemeCss(theme); names match Claude's widget surface either way so agents
// reuse the same muscle memory.
const TOKENS_CSS = `
:root {
  --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  --font-serif: "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --border-radius-md: 8px;
  --border-radius-lg: 12px;
  --border-radius-xl: 16px;
}
html { box-sizing: border-box; scrollbar-width: none; }
html::-webkit-scrollbar, body::-webkit-scrollbar { display: none; }
*, *::before, *::after { box-sizing: inherit; }
body {
  margin: 0;
  padding: 16px;
  background: var(--color-background-primary);
  color: var(--color-text-primary);
  font: 16px/1.6 var(--font-sans);
}
`;

// Surface kit: element defaults and SVG utility classes baked into every
// html-surface doc so agents publish compact markup instead of hand-writing inline
// CSS. Documented as a reference table in guide/DESIGN_GUIDE.md — keep the
// two in sync. Note: CSS rules override SVG presentation attributes, so bare
// element selectors here must never set properties surfaces commonly set via
// attributes (fill/font-size on text, etc.) — that's why text styling is
// opt-in via classes.
const KIT_CSS = `
:root { color-scheme: light dark; }
button {
  font: 500 14px/1.4 var(--font-sans);
  color: var(--color-text-primary);
  background: none;
  border: 0.5px solid var(--color-border-secondary);
  border-radius: var(--border-radius-md);
  padding: 6px 14px;
  cursor: pointer;
}
button:hover { background: var(--color-background-secondary); }
input:not([type=checkbox]):not([type=radio]):not([type=range]), select, textarea {
  font: 14px/1.4 var(--font-sans);
  color: var(--color-text-primary);
  background: var(--color-background-primary);
  border: 0.5px solid var(--color-border-secondary);
  border-radius: var(--border-radius-md);
  padding: 6px 10px;
  outline: none;
}
input:focus, select:focus, textarea:focus { border-color: var(--color-border-info); }
input::placeholder, textarea::placeholder { color: var(--color-text-tertiary); }
textarea { resize: vertical; }
input[type=checkbox], input[type=radio], input[type=range], progress {
  accent-color: var(--color-border-info);
}
svg { font-family: var(--font-sans); fill: var(--color-text-primary); }
.t { font-size: 14px; }
.ts { font-size: 12px; fill: var(--color-text-secondary); }
.th { font-size: 14px; font-weight: 500; }
.box { fill: var(--color-background-secondary); stroke: var(--color-border-tertiary); rx: 8px; }
.arr { stroke: var(--color-text-secondary); stroke-width: 1.2; fill: none; }
.leader { stroke: var(--color-border-secondary); stroke-width: 1; stroke-dasharray: 3 4; fill: none; }
.node { cursor: pointer; }
.node:hover { opacity: 0.75; }
.c-blue, .c-blue .box { fill: var(--color-background-info); stroke: var(--color-border-info); }
.c-blue text, text.c-blue { fill: var(--color-text-info); stroke: none; }
.c-teal, .c-teal .box { fill: var(--c-teal-bg); stroke: var(--c-teal-line); }
.c-teal text, text.c-teal { fill: var(--c-teal-text); stroke: none; }
.c-amber, .c-amber .box { fill: var(--color-background-warning); stroke: var(--color-border-warning); }
.c-amber text, text.c-amber { fill: var(--color-text-warning); stroke: none; }
.c-coral, .c-coral .box { fill: var(--c-coral-bg); stroke: var(--c-coral-line); }
.c-coral text, text.c-coral { fill: var(--c-coral-text); stroke: none; }
.c-green, .c-green .box { fill: var(--color-background-success); stroke: var(--color-border-success); }
.c-green text, text.c-green { fill: var(--color-text-success); stroke: none; }
.c-red, .c-red .box { fill: var(--color-background-danger); stroke: var(--color-border-danger); }
.c-red text, text.c-red { fill: var(--color-text-danger); stroke: none; }
.c-gray, .c-gray .box { fill: var(--color-background-secondary); stroke: var(--color-border-secondary); }
.c-gray text, text.c-gray { fill: var(--color-text-secondary); stroke: none; }
`;

// Shared SVG defs injected into every html-surface doc. Inline SVGs anywhere in
// the document can reference these by id; the arrowhead inherits the
// referencing line's stroke color via context-stroke.
const SVG_DEFS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="context-stroke"/></marker></defs></svg>`;

// Bridge to the host viewer: sendPrompt/openLink/copyToClipboard mirror
// Claude's widget globals, a ResizeObserver reports content height so the
// parent can size the sandboxed (opaque-origin) iframe, and the Fullscreen API
// is routed through the host (see the end of the script). copyToClipboard posts
// to the parent (trusted origin) which has clipboard API access; the sandbox
// itself is opaque-origin so navigator.clipboard is unavailable there.
// In-page links: the browser scrolls a frame that scrolls itself, unless a <base>
// (rich surfaces) points the fragment at another URL. Most surfaces are as tall as
// their content, though, so the viewer has to do the scrolling; scroll-to tells it
// where the target sits.
// Exported so the resize-guard regression test can run the exact shipped script
// in a vm, instead of scraping it back out of rendered HTML.
//
// Fullscreen (the trailing IIFE; documented here because comments inside the
// string ship in every surface document). The frame is sandboxed at an opaque
// origin with no fullscreen permission, so the native Fullscreen API always
// rejects in it — a deck's "Fullscreen" button could never take over the
// screen. Rather than grant that permission to untrusted content, the STANDARD
// API is routed through the bridge:
// - `el.requestFullscreen()` posts `{type:'fullscreen', on:true}` and resolves
//   when the host confirms (rejects on a denial or after 3s). The host expands
//   THIS iframe in place — real browser fullscreen when it can, else filling the
//   viewer window — and gates the request on a user gesture, so content can't
//   take over unprompted (see Card.tsx `onFrameFullscreen`).
// - The host answers (and reports its own expand button / Esc) with a message
//   `{__sideshow:true, type:'fullscreen', on}`, accepted only from `parent`. It
//   drives `document.fullscreenElement` and `fullscreenchange`; a host-initiated
//   expand reports the root element.
// - `:fullscreen` can't be polyfilled, so the active element carries
//   `[data-sideshow-fullscreen]`, with a rule mirroring the UA's `:fullscreen`
//   sheet so a non-root element fills the frame (which now fills the screen).
//   The zero-specificity `:where()` background stands in for `::backdrop`.
// - On the way out the host sizes the frame from height reports again, and it
//   ignored them while expanded — so the reporter forgets what it last sent and
//   re-measures once the frame has shrunk (ResizeObserver, plus timers for a
//   frame whose size didn't change).
// - Esc can't reach the host while focus is inside the frame, so it is
//   forwarded as an exit request. (In real fullscreen the browser handles Esc.)
// - Top-level /s/:id loads (no parent) keep the native API.
export const BRIDGE_JS = `
window.sendPrompt = function (text) {
  parent.postMessage({ __sideshow: true, type: 'send-prompt', text: String(text) }, '*');
};
window.openLink = function (url) {
  parent.postMessage({ __sideshow: true, type: 'open-link', url: String(url) }, '*');
};
window.copyToClipboard = function (text) {
  parent.postMessage({ __sideshow: true, type: 'copy', text: String(text) }, '*');
};
document.addEventListener('click', function (e) {
  var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
  if (!a) return;
  var ref = a.getAttribute('href');
  if (ref.charAt(0) === '#') {
    if (a.href.split('#')[0] !== location.href.split('#')[0]) e.preventDefault();
    var name = ref.slice(1);
    try { name = decodeURIComponent(name); } catch (err) {}
    var target = document.getElementById(name) || document.getElementsByName(name)[0];
    if (target || !name || name === 'top') {
      var top = target ? target.getBoundingClientRect().top + window.scrollY : 0;
      parent.postMessage({ __sideshow: true, type: 'scroll-to', top: top }, '*');
    }
    return;
  }
  if (/^https?:/.test(a.href)) { e.preventDefault(); window.openLink(a.href); }
});
// Cmd+Option+Up/Down switches sessions in the sidebar, but keydowns fire in
// whichever document holds focus — once the user clicks into a surface, this
// sandboxed iframe swallows them. Forward just that combo to the host.
document.addEventListener('keydown', function (e) {
  if (!e.metaKey || !e.altKey || e.ctrlKey || e.shiftKey) return;
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  e.preventDefault();
  parent.postMessage({ __sideshow: true, type: 'switch-session', key: e.key }, '*');
});
// Report content height to the parent so it can size this iframe, while
// breaking a feedback loop that can peg a CPU core.
//
// The loop: the parent sets the iframe's height to whatever we report, but some
// content's height *inverts* with the frame's height — a scrollbar that appears
// at height A reflows the content to height B, then disappears at B and reflows
// back to A (or any 100vh / percentage-derived layout). The ResizeObserver then
// fires on every flip, so reported heights alternate A, B, A, B... forever. With
// a cheap surface that's a brief blip; with a heavy one (a big syntax-highlighted
// diff/markdown surface) each relayout is expensive and the tab sits at 100% CPU
// until the surface unmounts.
//
// A plain h !== __lastH guard can't stop this: in a 2-cycle every value differs
// from the one immediately before it. So we remember the previous height too and
// defer a return to it *if it recurs faster than a human could* (< 250ms) — that's
// the runaway. The deferred pass keeps one trailing re-measure and reports the
// taller height in the pair, so an ordinary font/image reflow can't leave the
// frame permanently clipped.
var __lastH = 0;
var __prevH = 0;
var __lastT = 0;
var __seenH = 0;
var __trailTimer = 0;
var __trailH = 0;
var __FLIP_MS = 250;
var __TRAIL_MS = 350;
function __now() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
}
function __measureHeight() {
  return document.body
    ? document.body.scrollHeight
    : document.documentElement.scrollHeight;
}
function __postHeight(h, t) {
  __prevH = __lastH;
  __lastH = h;
  __lastT = t;
  parent.postMessage({ __sideshow: true, type: 'resize', height: h }, '*');
}
function __clearTrailing() {
  if (__trailTimer && typeof clearTimeout !== 'undefined') clearTimeout(__trailTimer);
  __trailTimer = 0;
  __trailH = 0;
}
function __flushTrailing() {
  __trailTimer = 0;
  var measured = __measureHeight();
  if (measured > 0) __seenH = measured;
  var target = Math.max(__trailH || 0, measured || 0);
  __trailH = 0;
  if (target <= 0 || target === __lastH) return;
  __postHeight(target, __now());
}
function __scheduleTrailing(h, reset) {
  __trailH = Math.max(__trailH || 0, h || 0, __lastH || 0);
  if (__trailTimer) {
    if (!reset) return;
    if (typeof clearTimeout !== 'undefined') clearTimeout(__trailTimer);
  }
  __trailTimer = setTimeout(__flushTrailing, __TRAIL_MS);
}
function __report() {
  var h = __measureHeight();
  if (h <= 0) return; // no content yet
  var changed = h !== __seenH;
  __seenH = h;
  if (h === __lastH) return; // unchanged
  var t = __now();
  if (h === __prevH && (__trailTimer || t - __lastT < __FLIP_MS)) {
    __scheduleTrailing(h, true); // rapid A<->B flip: defer one settled report
    return;
  }
  __clearTrailing();
  __postHeight(h, t);
}
if (document.readyState === 'complete') __report();
else window.addEventListener('load', function () { requestAnimationFrame(__report); });
setTimeout(__report, 60);
setTimeout(__report, 350);
setTimeout(__report, 1500);
setTimeout(__report, 3000);
setTimeout(__report, 6000);
setTimeout(__report, 10000);
if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
  document.fonts.ready.then(function () { __report(); });
}
if (window.ResizeObserver) {
  window.__ssRO = new ResizeObserver(__report);
  window.__ssRO.observe(document.documentElement);
  if (document.body) window.__ssRO.observe(document.body);
}
(function () {
  if (parent === window || typeof Element === 'undefined') return;
  var root = document.documentElement;
  var A = 'data-sideshow-fullscreen';
  var active = null, pending = null, exits = [];
  function ask(on) {
    parent.postMessage({ __sideshow: true, type: 'fullscreen', on: on }, '*');
  }
  function settle(ok) {
    var p = pending;
    pending = null;
    if (!p) return null;
    clearTimeout(p.t);
    if (ok) p.ok();
    else p.no(new TypeError('Fullscreen request denied'));
    return p.el;
  }
  function mark(el) {
    var prev = active;
    if (prev === el) return;
    if (prev) prev.removeAttribute(A);
    active = el;
    if (el) el.setAttribute(A, '');
    (el || prev).dispatchEvent(new Event('fullscreenchange', { bubbles: true }));
  }
  var css = document.createElement('style');
  css.textContent = '[' + A + ']:not(:root){position:fixed!important;inset:0!important;margin:0!important;box-sizing:border-box!important;min-width:0!important;max-width:none!important;min-height:0!important;max-height:none!important;width:100%!important;height:100%!important;transform:none!important;z-index:2147483647}:where([' + A + ']:not(:root)){background:var(--color-background-primary,Canvas);overflow:auto}';
  (document.head || root).appendChild(css);
  Element.prototype.requestFullscreen = function () {
    var el = this;
    return new Promise(function (ok, no) {
      settle(false);
      pending = { el: el, ok: ok, no: no, t: setTimeout(settle, 3000) };
      ask(true);
    });
  };
  document.exitFullscreen = function () {
    if (!active) return Promise.reject(new TypeError('Not in fullscreen'));
    return new Promise(function (ok) { exits.push(ok); ask(false); });
  };
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: function () { return active; } });
  Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true });
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (e.source !== parent || !d || d.__sideshow !== true || d.type !== 'fullscreen') return;
    if (d.on) return mark(settle(true) || active || root);
    settle(false);
    mark(null);
    exits.splice(0).forEach(function (ok) { ok(); });
    __clearTrailing();
    __lastH = __prevH = 0;
    setTimeout(__report, 60);
    setTimeout(__report, 350);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && active && !e.defaultPrevented) ask(false);
  });
})();
`;

// Fits a complete document's frame to its content. Runs after BRIDGE_JS and
// replaces its measurement: a document has its own margins and scroller, so its
// height is what overflows the frame or, when nothing does, the box of <html>.
//
// A page laid out from the window height (a 100vh hero above more content) can't
// be fitted: every time the frame grows, so does the page. Those keep a fixed
// frame and scroll in it, which `{type:'resize', scroll:true}` asks the host for.
// The tell is a height that changes just because the frame's did, so it is checked
// inside the resize event. One mismatch could also be an animation or a late
// image, so it only counts once the height has held still and then moves again
// with the next resize.
export const DOC_FIT_JS = `
(function () {
  if (parent === window) return;
  var fit = true, settling = false, retry = 0, last = 0, width = innerWidth;
  function scroll() {
    parent.postMessage({ __sideshow: true, type: 'resize', scroll: true }, '*');
  }
  function natural() {
    var b = document.body;
    if (!b) return 0;
    var e = document.scrollingElement || document.documentElement;
    if (e.scrollHeight > e.clientHeight) return e.scrollHeight;
    var bottom = b.getBoundingClientRect().bottom + scrollY + (parseFloat(getComputedStyle(b).marginBottom) || 0);
    return Math.ceil(Math.max(document.documentElement.getBoundingClientRect().height, bottom));
  }
  function moved(h) { return Math.abs(h - last) > 1; }
  function settle() {
    var h = natural();
    if (moved(h)) { last = h; setTimeout(settle, 200); return; }
    settling = false;
    retry = __now();
    __postHeight(h, retry);
  }
  __measureHeight = function () {
    return fit && !settling ? (last = natural()) : 0;
  };
  addEventListener('resize', function () {
    var sameWidth = innerWidth === width;
    width = innerWidth;
    if (!fit || settling || !last || !sameWidth || document.fullscreenElement) return;
    var h = natural();
    if (!moved(h)) return;
    __clearTrailing();
    if (retry && __now() - retry < 1000) { fit = false; scroll(); return; }
    last = h;
    settling = true;
    setTimeout(settle, 200);
  });
})();
`;

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Wrap one html surface in the themed, sandboxed document the iframe loads. The
// workspace's color tokens (theme-dependent) are injected first so the static base
// + kit resolve against them; `theme` defaults to the github preset.
// CSP for a rich surface (markdown/mermaid/diff). These render markup our own
// libraries produced — they never load CDN scripts and never need the network,
// so the policy is *tighter* than an html surface's: only the inline bridge runs,
// and there is no `connect-src`, so even if a sanitizer regression let agent
// markup execute, the script is boxed into an opaque origin with no way to
// phone home. `img-src origin` lets inline markdown images at <origin>/a/:id
// load (the iframe is opaque-origin, so `'self'` matches nothing — same reason
// buildCsp adds it explicitly).
function buildRichCsp(origin: string): string {
  return [
    `default-src 'none'`,
    `script-src 'unsafe-inline'`,
    `style-src 'unsafe-inline'`,
    `img-src https: data: blob: ${origin}`,
    `font-src data:`,
  ].join("; ");
}

// Wrap pre-rendered, *untrusted* markup (markdown HTML, a mermaid SVG, a diff's
// SSR output) in the same opaque-origin sandbox html surfaces get. The markup was
// built as a STRING in the trusted viewer (string building is not a DOM sink),
// and only becomes live DOM here, inside the iframe — so a markdown-it / shiki /
// mermaid / DOMPurify / @pierre-diffs sanitizer bypass can no longer reach the
// workspace. `css` is the surface-specific stylesheet (prose/diff/mermaid rules);
// chrome theme vars come from viewerThemeCss so the surface matches the viewer.
// `mode` PINS those vars (and any shiki dark-flip the css carries) to the
// scheme the chrome resolved, so this frame can't diverge from it — and that
// includes `color-scheme`. A sandboxed, opaque-origin iframe loaded by URL
// defaults to `color-scheme: normal` (i.e. light): in dark mode the UA paints a
// WHITE canvas behind the transparent body, and the dark-mode text (--text) is
// washed out over it. (An earlier note here assumed omitting the property kept
// the frame transparent; it doesn't — it just leaves the canvas light.) Pinning
// the scheme, exactly as an html surface does, makes the UA canvas track the
// card so the frame reads as transparent in both schemes.
export function renderSandboxedPart(doc: {
  body: string;
  css: string;
  origin: string;
  theme?: Theme | string;
  mode?: Mode;
}): string {
  const theme =
    typeof doc.theme === "string" || doc.theme == null ? themeById(doc.theme) : doc.theme;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${buildRichCsp(doc.origin)}">
<!-- srcdoc's base URL is about:srcdoc, so relative URLs (e.g. a markdown
     image at /a/:id) would not resolve; pin the base to the server origin.
     img-src in buildRichCsp allows that origin. (html surfaces don't need this —
     they load via /s/:id, whose URL is already the base.) -->
<base href="${doc.origin}/">
<style>${viewerThemeCss(theme, doc.mode)}${doc.css}${colorSchemeCss(doc.mode)}</style>
</head>
<body>
${doc.body}
<script>${BRIDGE_JS}</script>
</body>
</html>`;
}

// Mermaid can't run without a DOM, so it can't be server-rendered like the
// other rich surfaces; instead the server emits a self-rendering doc that loads
// mermaid from the CDN allowlist and renders inside the sandboxed iframe (the
// "(B)" path). Unlike the other rich surfaces it needs CDN script/connect access,
// so it uses the html-surface CSP (buildCsp), NOT the tight rich CSP. mermaid's
// own DOMPurify (securityLevel 'strict') runs first; the opaque origin is the
// second boundary. Theme colors are baked into the diagram at render time, so —
// like shiki's flip — they're PINNED to the chrome-resolved mode the viewer
// passed. On a direct no-mode load, the iframe's own JS chooses the user's
// system scheme before mermaid renders.

const MERMAID_CSS = `
body { margin: 0; padding: 14px 16px; background: transparent; text-align: center; }
svg { max-width: 100%; height: auto; }
.mmd-error {
  text-align: left; color: var(--danger);
  font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.mmd-error pre {
  margin: 6px 0 0; padding: 8px 10px; color: var(--text);
  background: var(--panel); border: 0.5px solid var(--border);
  border-radius: 8px; overflow: auto; white-space: pre-wrap;
}
`;

// Mermaid `base` theme variables + themeCSS derived from the resolved palette,
// so the diagram matches sideshow's look instead of mermaid's stock theme.
// Mirrors sideshowTheme() in the old viewer MermaidPart, but reads palette
// fields directly rather than getComputedStyle.
//
// `mode` must match the scheme `p` was resolved into (renderMermaidPage picks
// the palette off the same mode): mermaid's `base` theme DERIVES every variable
// we don't set here, and many of those derivations branch on a `darkMode` flag
// (row stripes, the cScale/surface color ramps, the edge-label background).
// Leave it unset and they're all computed for a light canvas, so they never
// flip — "some of the diagram changes on toggle, but not all of it."
function mermaidThemeVars(
  p: Palette,
  mode?: Mode,
): {
  themeVariables: Record<string, string | boolean>;
  themeCSS: string;
} {
  const text = p.text;
  const muted = p.muted;
  const border = p.border2;
  const panel = p.panel;
  const surface = p.surface;
  const bg = p.bg;
  const accent = p.info.text;
  const accentBg = p.info.bg;
  return {
    themeVariables: {
      // Pin the scheme so mermaid's darkMode-branched derivations resolve the
      // same way the palette we read from did (both come from `mode`).
      darkMode: mode === "dark",
      fontFamily: `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`,
      fontSize: "14px",
      // The canvas mermaid derives against. Several colors default to
      // invert(background) — most visibly `arrowheadColor` — so a pinned value
      // here is what lets them track the theme instead of inverting the
      // hardcoded #f4f4f4 default (which stays light in both modes). Use the
      // real backdrop the SVG sits on (the card surface).
      background: surface,
      primaryColor: panel,
      primaryBorderColor: border,
      primaryTextColor: text,
      secondaryColor: surface,
      tertiaryColor: bg,
      mainBkg: panel,
      nodeBorder: border,
      lineColor: muted,
      // Arrowheads default to invert(background); point them at the line color
      // so the whole edge reads as one color in both schemes.
      arrowheadColor: muted,
      textColor: text,
      // Text colors mermaid would otherwise invert()-derive from box/canvas
      // colors. Pin them to our text token so every label — node, title,
      // cluster, class-member — reads as the viewer's text color in both modes.
      nodeTextColor: text,
      titleColor: text,
      classText: text,
      secondaryTextColor: text,
      tertiaryTextColor: text,
      clusterBkg: bg,
      clusterBorder: border,
      edgeLabelBackground: bg,
      actorBkg: panel,
      actorBorder: border,
      actorTextColor: text,
      actorLineColor: muted,
      signalColor: muted,
      signalTextColor: text,
      labelBoxBkgColor: surface,
      labelBoxBorderColor: border,
      labelTextColor: text,
      loopTextColor: text,
      noteBkgColor: accentBg,
      noteBorderColor: border,
      noteTextColor: text,
      sequenceNumberColor: surface,
    },
    themeCSS: `
      .node rect, .node polygon, rect.actor, .labelBox { rx: 8px; ry: 8px; }
      .node rect, rect.actor { stroke-width: 1px; }
      .edgePath .path, .flowchart-link, .actor-line,
      .messageLine0, .messageLine1 { stroke-width: 1px; }
      .node.accent > rect, .node.accent > polygon, .node.accent > circle,
      .node.accent > path { fill: ${accentBg}; stroke: ${accent}; }
      .node.accent .nodeLabel, .node.accent span, .node.accent text { fill: ${accent}; color: ${accent}; }
      .flowchart-link.accentLine, .edgePath.accentLine > .path { stroke: ${accent}; }
    `,
  };
}

// Pinned mermaid CDN module (within CDN_ALLOWLIST). Pinned to a major so a
// breaking mermaid release can't silently change rendering; bump deliberately.
const MERMAID_CDN = "https://esm.sh/mermaid@11";

export function renderMermaidPage(doc: {
  mermaid: string;
  origin: string;
  theme?: Theme | string;
  mode?: Mode;
}): string {
  const theme =
    typeof doc.theme === "string" || doc.theme == null ? themeById(doc.theme) : doc.theme;
  const enc = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");
  const pinned = doc.mode
    ? mermaidThemeVars(doc.mode === "dark" ? theme.dark : theme.light, doc.mode)
    : null;
  const light = pinned ? null : mermaidThemeVars(theme.light, "light");
  const dark = pinned ? null : mermaidThemeVars(theme.dark, "dark");
  const autoTheme = pinned
    ? ""
    : `const __mql = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
const __systemDark = !!(__mql && __mql.matches);
const themeVariables = __systemDark ? ${enc(dark!.themeVariables)} : ${enc(light!.themeVariables)};
const themeCSS = __systemDark ? ${enc(dark!.themeCSS)} : ${enc(light!.themeCSS)};`;
  const themeConfig = pinned
    ? `themeVariables: ${enc(pinned.themeVariables)},\n  themeCSS: ${enc(pinned.themeCSS)},`
    : `themeVariables,\n  themeCSS,`;
  // Embed source + theme as JS literals; escape `<` so a `</script>` in the
  // diagram source can't break out of the module script.
  const loader = `
import mermaid from ${enc(MERMAID_CDN)};
const src = ${enc(doc.mermaid ?? "")};
${autoTheme}
mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',
  suppressErrorRendering: true,
  theme: 'base',
  ${themeConfig}
});
const el = document.getElementById('m');
try {
  const { svg } = await mermaid.render('mmd-svg', src);
  el.innerHTML = svg;
} catch (e) {
  // Match the old viewer fallback: a message plus the source echoed so the
  // agent can see what failed. textContent keeps the source inert.
  el.className = 'mmd-error';
  el.textContent = 'Couldn\\u2019t render diagram \\u2014 ' + (e && e.message ? e.message : 'parse error');
  const pre = document.createElement('pre');
  pre.textContent = src;
  el.appendChild(pre);
}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${buildCsp(doc.origin)}">
<base href="${doc.origin}/">
<style>${viewerThemeCss(theme, doc.mode)}${MERMAID_CSS}${colorSchemeCss(doc.mode)}</style>
</head>
<body>
<div id="m"></div>
<script type="module">${loader}</script>
<script>${BRIDGE_JS}</script>
</body>
</html>`;
}

// Response CSP for a complete HTML document. It has to travel as a header: the
// markup is served as written, so there is no wrapper to carry a <meta> policy.
// Same sources as a fragment, plus the sandbox every surface response carries.
export const documentCsp = (origin: string): string => `sandbox allow-scripts; ${buildCsp(origin)}`;

// A complete HTML document, untouched except for the scripts appended at the end.
// The parser moves a trailing script into <body>, so nothing has to be spliced
// into markup we didn't write.
export const renderHtmlDocument = (html: string): string =>
  `${html}\n<script>${BRIDGE_JS}${DOC_FIT_JS}</script>\n`;

export function renderHtmlPage(doc: {
  title: string;
  html: string;
  origin: string;
  theme?: Theme | string;
  // Pins the iframe's color scheme to the one the chrome resolved (see Mode).
  // Omitted → the scheme follows the OS via tokenThemeCss's media query.
  mode?: Mode;
  // Opt-in kits (kits.ts): their CSS/JS is injected after the base kit. The JS
  // is plain inline script — same trust level as the bridge, already covered by
  // the html-surface CSP's `script-src 'unsafe-inline'`. Unknown ids are ignored.
  kits?: string[];
}): string {
  const theme =
    typeof doc.theme === "string" || doc.theme == null ? themeById(doc.theme) : doc.theme;
  const kit = kitAssets(doc.kits);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${buildCsp(doc.origin)}">
<title>${escapeHtml(doc.title)}</title>
<style>${tokenThemeCss(theme, doc.mode)}${TOKENS_CSS}${KIT_CSS}${kitAccentCss(doc.mode)}${kit.css}${colorSchemeCss(doc.mode)}</style>
</head>
<body>
${SVG_DEFS}
${doc.html}
<script>${BRIDGE_JS}</script>
${kit.js ? `<script>${kit.js}</script>` : ""}
</body>
</html>`;
}
