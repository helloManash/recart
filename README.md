# ReCart

A demo store that notices when a shopper leaves checkout, has an AI agent remind them that their points can pay for most of the order, and sends a one-tap link back to checkout with the points applied. All data is synthetic.

Run it with Node 20 or later. There are no dependencies.

    RECART_IGNORE_QUIET_HOURS=1 node server.mjs    # http://127.0.0.1:7420/store/

Without cloud credentials, the agent uses built-in templates. Optional: Bedrock (Claude) and Polly through an AWS profile (`RECART_AWS_PROFILE`), SMS through AWS End User Messaging (`RECART_REAL_SMS_TO`), and phone calls through ElevenLabs (`ELEVENLABS_*`).

Tests: `node --test test/*.test.mjs`

## Static version (web/)

`web/` is the same demo as a static site: no server, no database, nothing sent anywhere. The logic from `src/` runs in the browser (copied into `web/js/lib/` by `node scripts/sync-web-lib.mjs`; a test fails if the copies drift). State is kept in localStorage, other tabs update through a BroadcastChannel, and the agent uses its templates. When a shopper leaves checkout (closes the tab, or goes from checkout to the home page or cart; other store pages pause it), it counts as a drop-off after 10 seconds: any open ReCart tab notices, and on Vercel `/api/session` also waits the 10 s itself, so a closed tab still gets its CART_DROP and the reminder appears as an in-page notification and in the Inbox (`/store/inbox.html`), with a one-time link `/r.html?t=<token>` that reopens checkout with the points applied.

Try it locally with any static server on 127.0.0.1, for example `python3 -m http.server -b 127.0.0.1 -d web 8080`. Browser check: `node test/e2e-web.mjs` (needs Firefox; it serves `web/` itself).

## Deploy on Vercel

Every push to `main` runs the tests and deploys to Vercel (`.github/workflows/deploy.yml`, using the repo secret `VERCEL_TOKEN`). Live site: https://recart-gamma.vercel.app/store/

`web/` is the static site. `api/` holds the Vercel functions:

- `POST /api/session`: saves the checkout session (customer, cart, points) in Upstash Redis.
- `POST /api/cart-drop`: on drop-off, builds the `CART_DROP` event (best points program, reason, customer message) and sends it to `QUEUE_URL`.
- `GET /api/events`: the latest events, whether the queue accepted them, and the per-customer limit.
- `GET|POST /api/test-queue`: a stand-in queue for testing.

Vercel environment variables: `QUEUE_URL`, `ALLOWED_PHONES` (comma-separated E.164 numbers that may be sent to the queue), `MAX_EVENTS_PER_CUSTOMER` (default 4, 0 = no limit), `EVENT_LIMIT_WINDOW_HOURS` (0 = no reset), and the Upstash ones (`KV_REST_API_URL`, `KV_REST_API_TOKEN`), which Vercel adds when the database is connected.

## Working on it together

1. The repo owner adds you: Settings → Collaborators → Add people (your GitHub username). Accept the email invite.
2. `git clone git@github.com:helloManash/recart.git` (or the HTTPS URL), make a branch, push it, and open a pull request. Merging to `main` deploys.
3. Before pushing: `node --test test/*.test.mjs`. If you change anything in `src/`, run `node scripts/sync-web-lib.mjs` too.
4. Never commit keys or tokens. They belong in Vercel environment variables or GitHub secrets.

## Sign-in (only the 3 test users)

Every page and API needs a signed-in tester. Amazon Cognito holds the users and checks passwords; this code never stores or checks a password.

- User pool `ap-south-1_slkoo2zRm` (team account, ap-south-1), app client `recart-web` (no secret), group `recart-testers`. No self sign-up.
- Users: hanako@example.com, Taro = recart.demo@gmail.com (changed 4 Dec for email notify), priya@example.com. Sign in with the email. Each account also has a mobile number (Hanako: manasdb's, Taro: Ayush's, Priya: made up); after sign-in it becomes the number ReCart calls. Passwords are not in the repo; ask manasdb.
- Sign-in with the mobile number is wired in our code but Cognito rejects it ("Incorrect username or password") even with a verified number. Not fixed; use the email.
- `middleware.js` checks the Cognito ID token (cookie `recart_id`, HttpOnly, 1 hour) on every request. Pages without one go to `/signin.html`; APIs return 401. Every API handler checks again (`withAuth` in `api/_lib/auth.js`).
- The token must be signed by the pool, for our client, not expired, and in the `recart-testers` group. If the `COGNITO_*` env vars are missing, everything is locked.
- `/api/auth/login`, `/api/auth/refresh` (1-day refresh cookie on `/api/auth` only), `/api/auth/logout` (revokes the refresh token), `/api/auth/me`.
- 5 wrong passwords for an email blocks it for 15 minutes, on top of Cognito's own limits.
- Add a tester: `aws cognito-idp admin-create-user` + `admin-set-user-password --permanent` + `admin-add-user-to-group --group-name recart-testers`.

## Runbook

Everything below needs you to be signed in, except where it says otherwise. Secrets live in Vercel env vars, never in the repo.

**Test a call from the store.** Sign in at https://recart-gamma.vercel.app/store/ (Taro calls Ayush's phone, Hanako calls manasdb's). Add an item, open checkout, press "Skip the wait". Then open `/api/events`: `202` + `CALLING` means Ayush's queue started the call; `502 FAILED` means it was valid but his call provider failed; `401` means our `QUEUE_API_SECRET` is wrong.

**Test a call from a terminal.** Sign in first and keep the cookie: `curl -c jar -X POST $SITE/api/auth/login -H 'content-type: application/json' -d '{"email":"…","password":"…"}'`, then `curl -b jar -X POST $SITE/api/cart-drop -H 'content-type: application/json' -d @drop.json` with a new `sessionId` each time (a used one is skipped).

**Who can be called.** Calls go to the signed-in tester's number from Your Account (`/store/account.html`), or the mobile number on their sign-in account if they haven't saved one; the server picks it, not the page. A number saved on Your Account is callable. Any other number must be in the `ALLOWED_PHONES` env var (comma-separated E.164); change it in Vercel and redeploy. Every call also needs the customer's consent to promotional calls, and the per-number limit below applies.

**Call limit.** `MAX_EVENTS_PER_CUSTOMER` (default 4, 0 = no limit; set to 0 on 3 Dec) per number, `EVENT_LIMIT_WINDOW_HOURS` (0 = never resets). Failed calls don't count. To reset one number, delete the Upstash key `limit:<number>` (Upstash console → Data Browser, or the REST API with `["DEL","limit:+91…"]`). `/api/events` shows the count per number.

**Sign-in problems.** "Too many attempts" clears after 15 minutes (or delete `login-fail:<email>` in Upstash). "Sign-in is not set up yet" means a `COGNITO_*` env var is missing. Add or reset a tester with the aws cognito-idp commands in the section above (pool `ap-south-1_slkoo2zRm`, team account).

**Deploy.** `~/bin/ship-recart "message"` runs the tests, pushes to main, and GitHub Actions deploys to production. A preview build: `VERCEL_TOKEN=… VERCEL_TARGET=preview node scripts/vercel-deploy.mjs`.

**After the hackathon.** Delete both Cognito pools (`ap-south-1_slkoo2zRm` and the unused `ap-south-1_u7NfYw5IV`), and rotate the Vercel token, Upstash tokens, `QUEUE_API_SECRET`, ElevenLabs and Twilio keys.

## Resume link (/cart/resume)

After a "yes" on the call, the queue backend texts the customer a link: `/cart/resume?sessionId=…&eventId=…&exp=…&sig=…`, where `sig` is the hex HMAC-SHA256 of `${sessionId}.${eventId}.${exp}` with `DISCOUNT_LINK_SECRET`.

- `DISCOUNT_LINK_SECRET` (Vercel env, encrypted, Production + Preview) must be the same value as in the queue backend. Without it every link shows "not valid".
- `api/resume.js` (via the `vercel.json` rewrite) checks the link (`api/_lib/resume-link.js`), loads `session:<sessionId>`, requires its stored `eventId` to match, sets `linkOpenedAt` on first open, and shows the cart with the stored recommendation applied. Amounts never come from the URL. Every failure shows the same "This link has expired or is not valid" page with no cart data.
- Checkout opens the normal SPC with that program selected and its amount applied (`spc.html?purchase=…&apply=<program>&pts=<yen>`).
- The customer signs in first, like any page here. The page sends no referrer, isn't indexed or cached, never shows the phone number, and the URL is never logged.

## Send the cart link: email, WhatsApp or text message (/api/notify)

After a "yes" on the call, the voice backend asks ReCart to send the customer the signed `/cart/resume` link. Pick the channel with `channel`:

| `channel` | Sends to | Through |
|---|---|---|
| `email` (default) | `Email` | Gmail |
| `whatsapp` | `MobileNumber` | Twilio |
| `sms` | `MobileNumber` | Twilio |

The `CART_DROP` event carries `customer.email`: the signed-in tester's email from the Cognito ID token (trimmed, lowercased; left out if the account has none), never from the page. Our event log and API responses only show it masked.

    POST https://agentic-amazon-recart.vercel.app/api/notify
    Authorization: Bearer <NOTIFY_API_SECRET>
    { "Text": "Here is your cart link", "link": "https://agentic-amazon-recart.vercel.app/cart/resume?sessionId=…&eventId=…&exp=…&sig=…",
      "Email": "someone@gmail.com", "MobileNumber": "+91…", "eventId": "…", "channel": "whatsapp" }

- **Replies:**
  - `200 {"status":"SENT","channel":"whatsapp","to":"+9170****230","messageSid":"SM…"}`
  - `200 {"status":"ALREADY_SENT"}` when the same `eventId` comes again on the same channel, so retries are safe. Email and WhatsApp for one `eventId` each go out once.
  - `401` wrong or missing secret.
  - `400` bad email, phone, link or channel.
  - `403` address or phone not allowed.
  - `429` too many.
  - `502 {"status":"FAILED","error":"…"}` with Gmail's or Twilio's reason. Twilio code 63015 means the phone hasn't joined the WhatsApp sandbox.
- Field names work in any casing (`Text`, `TExt`, `text`).
- **Server-to-server:** the middleware lets `/api/notify` through without a sign-in cookie, and `api/_lib/notify.js` checks the Bearer secret instead. `vercel.json` rewrites it to the resume function (Hobby: 12 functions); `api/_lib/twilio.js` is a helper, not a function.
- **Limits:** it only sends https ReCart `/cart/resume` links with all four signed parameters, or the voice backend's short links (exactly `https://voice-automation-workflow.vercel.app/r/` + 10 letters or digits, nothing after). It only sends to addresses in `NOTIFY_ALLOWED_EMAILS` or phones in `NOTIFY_ALLOWED_NUMBERS`, and at most `NOTIFY_MAX_PER_HOUR` (default 10) per address or phone. The link is never logged.
- **Vercel env vars:**
  - `NOTIFY_API_SECRET`: share it with the voice backend directly, not in a channel.
  - Email: `GMAIL_USER`, `GMAIL_APP_PASSWORD` (a Gmail app password; the account needs 2-Step Verification), `NOTIFY_ALLOWED_EMAILS` (comma-separated).
  - WhatsApp and text message: `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET` (a Twilio API key, which you can revoke), `TWILIO_WHATSAPP_FROM` (the WhatsApp sandbox number), and `NOTIFY_ALLOWED_NUMBERS` (comma-separated, like `+919876543210`).
  - Optional: `TWILIO_SMS_FROM` (a Twilio number for text messages), `NOTIFY_SMS_FALLBACK=1` (try a text message if WhatsApp fails), `NOTIFY_LINK_HOSTS`, `NOTIFY_MAX_PER_HOUR`.
- **WhatsApp sandbox:** each demo phone has to send the sandbox's `join <code>` message once (Twilio Console > Messaging > Try it out > Send a WhatsApp message). Do it again on demo day, because the sandbox only reaches phones that wrote to it recently.
