# ReCart

A demo store that notices when a shopper leaves checkout, has an AI agent remind them that their points can pay for most of the order, and sends a one-tap link back to checkout with the points applied. All data is synthetic.

Run it with Node 20 or later. There are no dependencies.

    RECART_IGNORE_QUIET_HOURS=1 node server.mjs    # http://127.0.0.1:7420/store/

Without cloud credentials, the agent uses built-in templates. Optional: Bedrock (Claude) and Polly through an AWS profile (`RECART_AWS_PROFILE`), SMS through AWS End User Messaging (`RECART_REAL_SMS_TO`), and phone calls through ElevenLabs (`ELEVENLABS_*`).

Tests: `node --test test/*.test.mjs`

## Static version (web/)

`web/` is the same demo as a static site: no server, no database, nothing sent anywhere. The logic from `src/` runs in the browser (copied into `web/js/lib/` by `node scripts/sync-web-lib.mjs`; a test fails if the copies drift). State is kept in localStorage, other tabs update through a BroadcastChannel, and the agent uses its templates. When a shopper leaves checkout, any open ReCart tab counts it as a drop-off after 20 seconds and the reminder appears as an in-page notification and in the Inbox (`/store/inbox.html`), with a one-time link `/r.html?t=<token>` that reopens checkout with the points applied.

Try it locally with any static server on 127.0.0.1, for example `python3 -m http.server -b 127.0.0.1 -d web 8080`. Browser check: `node test/e2e-web.mjs` (needs Firefox; it serves `web/` itself).

## Deploy on Vercel

1. In Vercel, Add New → Project → import `github.com/helloManash/recart`.
2. Framework Preset: **Other**. Root Directory: the repo root. Build Command: leave empty. Output Directory: **`web`**. No environment variables.
3. Deploy. `vercel.json` already sets the output directory, `noindex` and security headers. There are no serverless functions.
4. Recommended: Project Settings → Deployment Protection → turn on **Vercel Authentication** so only people you invite can open it.
