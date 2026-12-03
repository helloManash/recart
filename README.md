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

Every push to `main` runs the tests and deploys to Vercel (`.github/workflows/deploy.yml`, using the repo secret `VERCEL_TOKEN`). Live site: https://recart-gamma.vercel.app/store/

`web/` is the static site. `api/` holds the Vercel functions:

- `POST /api/session`: saves the checkout session (customer, cart, points) in Upstash Redis.
- `POST /api/cart-drop`: on drop-off, builds the `CART_DROP` event (best points program, reason, customer message) and sends it to `QUEUE_URL`.
- `GET /api/events`: the latest events, whether the queue accepted them, and the per-customer limit.
- `GET|POST /api/test-queue`: a stand-in queue for testing.

Vercel environment variables: `QUEUE_URL`, `ALLOWED_PHONES` (comma-separated E.164 numbers that may be sent to the queue), `MAX_EVENTS_PER_CUSTOMER` (default 4), `EVENT_LIMIT_WINDOW_HOURS` (0 = no reset), and the Upstash ones (`KV_REST_API_URL`, `KV_REST_API_TOKEN`), which Vercel adds when the database is connected.

## Working on it together

1. The repo owner adds you: Settings → Collaborators → Add people (your GitHub username). Accept the email invite.
2. `git clone git@github.com:helloManash/recart.git` (or the HTTPS URL), make a branch, push it, and open a pull request. Merging to `main` deploys.
3. Before pushing: `node --test test/*.test.mjs`. If you change anything in `src/`, run `node scripts/sync-web-lib.mjs` too.
4. Never commit keys or tokens. They belong in Vercel environment variables or GitHub secrets.

## Sign-in (only the 3 test users)

Every page and API needs a signed-in tester. Amazon Cognito holds the users and checks passwords; this code never stores or checks a password.

- User pool `ap-south-1_slkoo2zRm` (team account, ap-south-1), app client `recart-web` (no secret), group `recart-testers`. No self sign-up.
- Users: hanako@, taro@, priya@example.com. Sign in with the email or the mobile number on the account (e.g. `8638988338`, `+91 86389 88338`, `090-0000-0003`). That number also becomes the number ReCart calls. Passwords are not in the repo; ask manasdb.
- `middleware.js` checks the Cognito ID token (cookie `recart_id`, HttpOnly, 1 hour) on every request. Pages without one go to `/signin.html`; APIs return 401. Every API handler checks again (`withAuth` in `api/_lib/auth.js`).
- The token must be signed by the pool, for our client, not expired, and in the `recart-testers` group. If the `COGNITO_*` env vars are missing, everything is locked.
- `/api/auth/login`, `/api/auth/refresh` (1-day refresh cookie on `/api/auth` only), `/api/auth/logout` (revokes the refresh token), `/api/auth/me`.
- 5 wrong passwords for an email blocks it for 15 minutes, on top of Cognito's own limits.
- Add a tester: `aws cognito-idp admin-create-user` + `admin-set-user-password --permanent` + `admin-add-user-to-group --group-name recart-testers`.
