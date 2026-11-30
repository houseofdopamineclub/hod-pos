# 🤖 DEPLOY THE WHATSAPP BOT — 5 STEPS, ONE AT A TIME

This is the fixed `whatsappBot.js` (6 bugs from Khushi's draft patched).
Live target: `~/Documents/HOD LIVE APP/hod-app-complete/cloud-functions/functions/`

## STEP 1 — COPY THE BOT FILE TO YOUR MAC

From this Replit folder `cloud-functions-patch/`, copy `whatsappBot.js` into your Mac functions folder. From Mac Terminal:

```
cd ~/Documents/"HOD LIVE APP"/hod-app-complete/cloud-functions/functions
```

Then drag-and-drop `whatsappBot.js` from your Downloads into this folder via Finder.

🛟 **FALLBACK:** if drag-drop fails, just open `whatsappBot.js` in TextEdit, select all, copy, then create a new file in the functions folder and paste.

---

## STEP 2 — WIRE IT INTO `index.js`

Open `index.js` in TextEdit. At the very BOTTOM of the file, add this ONE line:

```js
exports.whatsappWebhook = require('./whatsappBot').whatsappWebhook;
```

💾 **CMD+S** to save.

🛟 **FALLBACK:** if you want to verify before saving, run `tail -5 index.js` — you should see the new line at the end.

---

## STEP 3 — DEPLOY (use the gen1 CPU workaround if needed)

```
firebase deploy --only functions:whatsappWebhook --project hod-tickets
```

If you get the `Cannot set CPU on the functions sendWhatsAppTemplate, sendWhatsAppText` error → comment those 2 functions in `index.js` first (the trick from replit.md), deploy, then restore.

✅ Look for `✔ Deploy complete!` at the bottom. Note the function URL — it'll look like:
```
https://asia-south1-hod-tickets.cloudfunctions.net/whatsappWebhook
```

---

## STEP 4 — CONFIGURE META WEBHOOK

Go to https://developers.facebook.com/apps → your HOD app → WhatsApp → Configuration.

1. **Callback URL:** paste the function URL from Step 3
2. **Verify Token:** `hod_webhook_verify_2026` (case-sensitive, exact)
3. Click **Verify and Save**

If it says "Verification failed" → check the function logs:
```
firebase functions:log --only whatsappWebhook --lines 20 --project hod-tickets
```

4. **Subscribe to webhook fields:** check the `messages` checkbox.

🛟 **FALLBACK:** if Meta won't verify → make sure ALL THREE secrets are set:
```
firebase functions:secrets:set WHATSAPP_PHONE_ID --project hod-tickets
firebase functions:secrets:set WHATSAPP_TOKEN --project hod-tickets
firebase functions:secrets:set WHATSAPP_APP_SECRET --project hod-tickets
```

🔒 **GET WHATSAPP_APP_SECRET FROM META:**
1. Go to https://developers.facebook.com/apps → your HOD app
2. Settings → Basic
3. Click **Show** next to "App Secret" → paste that value when prompted
4. This is what locks the webhook — without it, anyone could fake bookings

Then redeploy the function.

---

## STEP 5 — TEST FROM YOUR PHONE

Send `HI` to your HOD WhatsApp number. You should get the welcome menu back.

Test the full booking flow:
1. `BOOK`
2. `Khushi, 9999999999, khushi@hod.in`
3. `17 May, 4, Couple, 1`

You should see the booking in `/admin → Live Monitor`.

🛟 **FALLBACK:** if no reply → check logs immediately:
```
firebase functions:log --only whatsappWebhook --lines 30 --project hod-tickets
```
Common issues:
- `WHATSAPP_PHONE_ID / WHATSAPP_TOKEN missing` → re-set secrets (Step 4 fallback)
- Meta webhook not subscribed to `messages` field → revisit Step 4

---

## 🔍 WHAT WAS FIXED FROM YOUR DRAFT

| # | Bug | Fix |
|---|-----|-----|
| 1 | No `.region()` → deploys to us-central1 | Pinned to `asia-south1` |
| 2 | No `runWith({secrets})` → can't read WHATSAPP_TOKEN | Bound both secrets |
| 3 | Wrote to `hodBookings`, `hodTableReservations`, read `hodEvents` (all invisible to admin) | Renamed to canonical `bookings`, `tableReservations`, `events` |
| 4 | KB searched twice per idle msg | Single search |
| 5 | No interactive list/button text extraction | Now reads `button.text` + `interactive.list_reply.title` |
| 6 | Bot crashed if `WHATSAPP_PHONE_ID` undefined (vague error) | Clear log line + graceful return |
| 7 | 🚨 **NO signature check** on webhook POST → anyone could spoof bookings/reservations | Verifies Meta's `X-Hub-Signature-256` HMAC with `WHATSAPP_APP_SECRET`; rejects with 403 if invalid |

---

## 🚧 STILL OPEN — DECIDE LATER

- **WhatsApp template for proactive sends (24-hr window):** still pending — bot only replies, can't initiate.
- **Razorpay payment confirmation back to bot:** booking sits in `status: pending_payment` forever unless `walletRechargeWebhook.js` is wired to mark it paid by `ref`. Confirm this works after first real test.
- **Spam/rate-limiting:** none. If you get spammed, add a simple rate limit by `from` phone (10 msgs/min).
