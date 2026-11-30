# HOD Cloud Functions — Aggregator Booking Automation

Backend for parsing Swiggy / EazyDiner / Zomato booking emails (and SMS via SMS Forwarder), auto-assigning tables, and writing to your existing `tableReservations` Firestore collection so the door tablet sees them automatically.

---

## What this deploys

| Function | Type | What it does |
|---|---|---|
| `pollAggregatorEmails` | Scheduled (every 5 min) | Reads new emails from `bookings.hodclub@gmail.com`, parses, writes to `aggregatorBookings` |
| `manualPoll` | Callable | Same as above but on-demand (for admin UI / testing) |
| `smsWebhook` | HTTP POST | Endpoint for SMS Forwarder Android app — reuses same parsers |
| `onAggregatorBookingCreated` | Firestore trigger | Auto-assigns a table, writes to `tableReservations` |
| `onAggregatorBookingUpdated` | Firestore trigger | Frees the table on cancellation, updates on modification |
| `sendBookingEmail` | Callable | Brevo email send (replaces EmailJS) |

Region: **`asia-south1`** (Mumbai) — closest to HOD's users.

---

## File layout

```
functions/
├── package.json              ← deps + scripts
├── index.js                  ← Cloud Functions exports
├── parsers.js                ← Swiggy / EazyDiner / Zomato parsers
├── autoAssign.js             ← table assignment logic
├── gmailPoll.js              ← Gmail API integration
├── brevo.js                  ← Brevo email wrapper
├── get-refresh-token.js      ← one-time helper for Gmail OAuth
├── .env.example              ← config template
└── README.md                 ← this file
```

---

## Setup — one-time (~30 minutes total)

### 1. Install Firebase CLI (skip if you already have it)

```bash
npm install -g firebase-tools
firebase login
```

### 2. Initialize Functions in your repo

In your HOD repo root (where `index.html` lives):

```bash
firebase init functions
```

When prompted:
- "Use an existing project" → select **hod-tickets**
- Language: **JavaScript**
- ESLint: **No** (the code is already lint-clean enough)
- Install dependencies now: **Yes**

This creates a `functions/` folder. **Replace its contents with the files in this package.**

### 3. Install dependencies

```bash
cd functions
npm install
```

### 4. Set up Gmail API access

#### 4a. Create OAuth credentials in Google Cloud Console

1. Go to: https://console.cloud.google.com/apis/credentials?project=hod-tickets
2. Click **+ Create Credentials → OAuth client ID**
3. Application type: **Desktop app**
4. Name: `HOD Gmail Poller`
5. Click **Create** → copy the **Client ID** and **Client Secret**

#### 4b. Enable Gmail API

- https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=hod-tickets
- Click **Enable**

#### 4c. Add `bookings.hodclub@gmail.com` as a test user

- https://console.cloud.google.com/apis/credentials/consent?project=hod-tickets
- Under "Test users" → add `bookings.hodclub@gmail.com`

#### 4d. Get the refresh token

```bash
cp .env.example .env
# edit .env and set GMAIL_CLIENT_ID + GMAIL_CLIENT_SECRET
npm install dotenv         # only needed for the helper script
node get-refresh-token.js
```

Follow the on-screen instructions. Sign in as `bookings.hodclub@gmail.com`. Copy the printed `GMAIL_REFRESH_TOKEN` into `.env`.

### 5. Brevo setup

1. Sign up: https://app.brevo.com (free)
2. Verify your sender email (e.g. `bookings@hodclub.com` or use a personal address you own)
3. Go to **SMTP & API → API Keys → Generate a new API key** (v3)
4. Copy the key starting with `xkeysib-...` into `.env` as `BREVO_API_KEY`
5. In `brevo.js`, update `DEFAULT_FROM.email` to the verified sender address

### 6. Set up Gmail forwarding (so aggregator emails reach `bookings.hodclub@gmail.com`)

In your existing inbox that currently receives Zomato/Swiggy/EazyDiner emails:
- Gmail Settings → **Filters and Blocked Addresses** → Create a new filter
- From: `swiggy.in OR zomato.com OR eazydiner.com OR district.in`
- Click **Create filter** → check **Forward it to** → add `bookings.hodclub@gmail.com`

(You'll need to verify the forwarding address from `bookings.hodclub@gmail.com` first.)

### 7. Deploy

For local `.env` testing (emulator only):
```bash
npm run serve
```

For production, set secrets via Firebase secrets manager (more secure than `.env`):
```bash
firebase functions:secrets:set GMAIL_CLIENT_ID
firebase functions:secrets:set GMAIL_CLIENT_SECRET
firebase functions:secrets:set GMAIL_REFRESH_TOKEN
firebase functions:secrets:set BREVO_API_KEY
firebase functions:secrets:set SMS_WEBHOOK_SECRET
```

Then deploy:
```bash
npm run deploy
# or: firebase deploy --only functions
```

After deploy, watch logs:
```bash
npm run logs
# or: firebase functions:log
```

---

## Verifying it works

### Quick test
Forward any of these emails to `bookings.hodclub@gmail.com`:
- A real Swiggy Dineout booking confirmation
- A real EazyDiner booking confirmation
- Any historic aggregator email

Then either:
- Wait up to 5 minutes for the scheduled poll, OR
- Call `manualPoll` from your admin console:
  ```js
  firebase.functions().httpsCallable('manualPoll')()
    .then(r => console.log(r.data));
  ```

In Firestore, you should see:
1. New doc in `aggregatorBookings/{source}-{externalId}` with parsed fields
2. New doc in `tableReservations` with `source: "swiggy"` (or eazydiner/zomato)

In the door tablet, **Door Mode → Tables tab**, the booking shows up under the appropriate filter pill.

### When parsers miss

If a parser returns `null`, the email is left UNREAD in Gmail and logged to Cloud Functions logs. To fix:
1. Open the email manually
2. Compare the actual format to the regex in `parsers.js`
3. Update the regex to match the real format
4. Redeploy

The parsers are intentionally defensive — they prefer skipping over creating bad data.

---

## SMS Forwarder setup (post-APK)

When you ship the APK and want SMS-based aggregator notifications:

1. Install **SMS Forwarder** on the venue Android phone (free on Play Store)
2. Add a forwarder rule:
   - Sender: `*ZOMATO*`, `*SWGY*`, `*EZDINE*` (and any other aggregator sender IDs you see)
   - URL: `https://asia-south1-hod-tickets.cloudfunctions.net/smsWebhook`
   - Method: `POST`
   - Headers:
     - `Content-Type: application/json`
     - `X-SMS-Secret: <your SMS_WEBHOOK_SECRET value>`
   - Body: `{"from":"%from%","text":"%text%","sentStamp":"%sentStamp%"}`

The same parsers handle SMS — no separate code path.

---

## Cost

All within free tier for HOD's volume:

| Service | Free tier | HOD usage |
|---|---|---|
| Cloud Functions invocations | 2M/month | ~9k/month (288 polls/day) |
| Cloud Functions compute | 400K GB-s | well under |
| Firestore reads/writes | 50K reads, 20K writes/day | ~500/day |
| Gmail API | 1B units/day | ~100/day |
| Brevo email | 300/day, 9k/month | ~50/day |

**Expected cost: ₹0/month** (Firebase Blaze plan must be enabled, but you're already on it).

---

## Troubleshooting

**"Gmail credentials not configured"**
→ Make sure `.env` has all three GMAIL_* vars, OR set them as secrets and reference them in deployment.

**"Brevo API error 401"**
→ API key wrong. Regenerate at app.brevo.com.

**"Brevo error: sender not authorized"**
→ Verify the `from` email in Brevo dashboard before sending.

**Email parsed but no tableReservation created**
→ Check `aggregatorBookings` doc — if `tableReservationId` is empty, look at logs for `[onAggregatorBookingCreated]` errors. Most common: `bookingDate` empty (date parsing failed). Fix `parseIndianDateTime` in `parsers.js`.

**"No parser matched"**
→ The email's format isn't recognized. Open the email, identify the source, and tighten that parser's regex. Common fixes:
  - Add an alternative regex pattern (e.g. `/Booking\s*ID/i` AND `/Confirmation\s*#/i`)
  - Loosen the sender check (e.g. add new sender domain)

---

## Where to extend

- **WhatsApp confirmations** → swap Brevo `sendBookingEmail` for a WhatsApp Cloud API call in a new function
- **Conflict detection** → add a Firestore trigger that warns if two bookings overlap
- **Event-day capacity warnings** → cron job that pings if dining/rooftop is >80% booked
- **Admin override panel** → callable function that lets admin force-assign a specific table
