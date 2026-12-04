# Overview geocoding test harness

`overview_harness.mjs` runs the real `static/js/views/overview.js` in a Node
`vm` context with a minimal DOM, controllable timers and a controllable
`fetch` stub. It has no third-party dependencies and does not need a browser,
Node package install or the Python app.

Used by `tests/test_overview_geocode.mjs`. Run from the repository root:

```sh
node tests/test_overview_geocode.mjs
```

The harness exposes `resolveByUrl(...)` / `pendingGeocode()` so a test can
return responses slowly, quickly, out of order or as a `rate_limited` error,
and inspect the rendered card text plus the exact number of `/api/geocode`
requests.
