# Messaging bot reliability release (not deployed)

Verify the live Firebase project and deployed source before replacing anything: this workspace is not proof that production matches it. Do not publish the archived `deliverables/` copy unchanged. No live Meta messages, production logs, payments, or Firebase deploys were used to validate this release.

## Merge together

- `whatsappBot.js`: signed WhatsApp/Instagram ingress, per-conversation inbound queue, guarded bot sends, one-minute recovery scheduler, outage-history preservation.
- `index.js`: exports both `whatsappWebhook` and `retryPendingBotInbound` alongside the existing functions.
- `whatsappInboxAdmin.js`: existing boss-authenticated inbox API gains `bot_failures` (paged alerts) and `ack_bot_failure`; WhatsApp conversation DTOs include `botFailure`.
- `whatsappBot.reliability.test.js`: focused queue/processor regressions.
- `cloud-functions/firestore.rules.v9.txt`: deny direct client reads/writes of `botInboundQueues` and `botInboundFailures`. Merge these deny rules into the *actual* deployed rules rather than replacing other current rules with this historical file. Admin SDK bypasses client rules.

Deploy both function exports and the admin inbox function from the same verified functions package. `retryPendingBotInbound` is a Firebase v2 scheduled function in `asia-south1`, once per minute, with a 60-second timeout. Deployment requires Firebase Functions v2 scheduler support, the Cloud Scheduler API and a billing-enabled Firebase/Google Cloud project. Give the scheduler the existing `WHATSAPP_TOKEN`, `WHATSAPP_AUTOMATION_PHONE_ID`, `GEMINI_API_KEY`, and `INSTAGRAM_ACCESS_TOKEN` secrets. Keep the verified webhook's app-signature secrets and existing Meta subscriptions intact. Never substitute the operational/template sender for the automation phone ID. Confirm deployed functions, scheduler, indexes and app permissions in the target project before traffic is switched; no DNS changes are required.

## Operator status and safety

`botInboundQueues/{sha256(conversationKey)}` stores bounded pending messages and processed IDs. A busy conversation remains pending; one queued message is processed at a time under its existing lease. Meta IDs deduplicate retries. The webhook returns 503 if persistence fails/queue capacity is exceeded rather than acknowledging unsaved messages. A started operation is **not replayed** automatically: a crash, ambiguous Meta send or possible booking mutation becomes `needs_attention` and is written to `botInboundFailures/{sha256(message key)}` with `{id,channel,conversationKey,reason,atMs,unresolved}`. WhatsApp summaries also expose `botFailure` to the boss-authorized inbox. `bot_failures` returns alerts for both WhatsApp and Instagram; `ack_bot_failure` acknowledges an alert after staff review, without sending or rebooking. Do not send a fallback outside the existing takeover fence.

## Verification and limits

Run `NODE_PATH=\"$PWD/deliverables/HOD-VAPT-LIVE-FUNCTIONS-MERGED-20260903/functions/node_modules\" node --test cloud-functions/whatsapp-bot-merged/*.test.js` when that installed dependency tree is available. Local result: **129 pass, 0 fail**. Syntax checks passed for `whatsappBot.js` and `whatsappInboxAdmin.js`. Tests use mocks and cannot certify Meta delivery, Gemini availability, booking transactions, live permissions or production deployment parity.

Existing WhatsApp form callbacks retain their previous handler (the new queue covers normal text/button messages); they still require separate live verification. Paused staff-takeover conversations are not auto-replayed. There is no safe automatic retry after provider dispatch or booking mutation. A bare name is saved in turn history during Gemini outages but its booking interpretation still depends on the existing validated processor; names alone never trigger booking creation. The original screenshots cannot identify the specific historic failure without correlated production evidence.