# ReCart

A demo store that notices when a shopper leaves checkout, has an AI agent remind them that their points can pay for most of the order, and sends a one-tap link back to checkout with the points applied. All data is synthetic.

Run it with Node 20 or later. There are no dependencies.

    RECART_IGNORE_QUIET_HOURS=1 node server.mjs    # http://127.0.0.1:7420/store/

Without cloud credentials, the agent uses built-in templates. Optional: Bedrock (Claude) and Polly through an AWS profile (`RECART_AWS_PROFILE`), SMS through AWS End User Messaging (`RECART_REAL_SMS_TO`), and phone calls through ElevenLabs (`ELEVENLABS_*`).

Tests: `node --test test/*.test.mjs`
