---
"sideshow": minor
---

Publish complete HTML documents. An html surface that starts with `<!doctype html>` or `<html>` is now shown as written, in a card that grows or shrinks to fit it, instead of being wrapped in sideshow's styles and cut off at 4,000px. A page laid out from the window height gets a fixed-height card that scrolls. Fragments and existing posts are unchanged.

In-page `#links` inside surfaces now scroll to their target instead of opening a new tab. Post versions are stored one row each, so revising a large post no longer risks exceeding the Durable Object row limit; existing history is moved over on startup.
