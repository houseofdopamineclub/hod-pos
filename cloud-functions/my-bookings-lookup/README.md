# Fix for VAPT Finding #2 — "Lack of Authentication on Reservation Check" (High)

**What the auditors found:** the "Find My Bookings" feature on hodclub.in lets
anyone type ANY phone number and see that person's bookings — with no limit on
how many numbers they can try. A script could enumerate thousands of numbers
and harvest guest names + booking details.

**The fix:** server-side rate limiting on the `myBookingsLookup` cloud
function — the exact same throttle pattern already protecting staff login.
A device gets 30 lookups/hour; any single phone number can be queried at most
12 times/hour across all devices. Real guests never hit these limits (the
site also caches results for 5 minutes on the phone).

**What this does NOT change:** the lookup queries, the response shape, and
the website itself are untouched. If the function is somehow unreachable the
site already shows a retry/error state (it never falls back to broad reads).

---

## Deploy steps (10 minutes)

1. **Copy the file** `my-bookings-throttle.js` (in this folder) into your
   `hod-tickets` functions folder — the same folder that contains `index.js`
   (where you previously added `staff-auth.js`).

2. **Open `index.js`** (or wherever your existing `myBookingsLookup` function
   lives) and find its handler. Near the top you'll see where it reads the
   phone number from the request — something like:

   ```js
   const phone = String((req.body && req.body.phone) || "").replace(/\D/g, "").slice(-10);
   ```

3. **Add ONE require at the top of the file** (next to the other requires):

   ```js
   const { lookupThrottle } = require("./my-bookings-throttle");
   ```

4. **Add this block IMMEDIATELY AFTER the phone is parsed** (and after the
   existing CORS/OPTIONS handling, before any Firestore queries):

   ```js
   // 🔒 VAPT #2 — anti-enumeration rate limit (30/hr per IP, 12/hr per phone)
   const throttle = await lookupThrottle(db, req, phone);
   if (throttle.blocked) {
     res.status(429).json({ ok: false, error: "rate_limited", retryAfterSec: throttle.retryAfterSec });
     return;
   }
   ```

   Note: `db` is your existing `admin.firestore()` instance — if the handler
   uses a different variable name for it, use that name. The handler function
   must be `async` (it almost certainly already is, since it awaits Firestore
   queries) — if not, add `async` before its `(req, res)`.

   Fail-closed by design: if the throttle store itself ever errors, the
   lookup returns an error instead of skipping the limit — the site's normal
   retry/error state handles it, and the anti-enumeration guarantee is never
   silently dropped.

5. **Deploy just this function:**

   ```bash
   firebase deploy --only functions:myBookingsLookup
   ```

6. **Verify (2 minutes):**
   - On your own phone, open hodclub.in → MY BOOKINGS → enter your number →
     bookings appear as normal. ✅
   - Tap "Find My Bookings" repeatedly with DIFFERENT made-up numbers.
     After ~30 tries the site should show its error/retry state instead of
     results — that's the throttle working. ✅ (Your own device is then
     blocked for up to an hour — expected; use another device/network if you
     need to look up bookings meanwhile.)

## Rollback

Remove the 5 added lines from the handler and redeploy
`--only functions:myBookingsLookup`. Nothing else depends on the throttle.

## Honest scope note

This closes the *enumeration at scale* attack the VAPT describes. Someone who
already knows a specific guest's phone number can still see that guest's
bookings (12 tries/hour won't stop a targeted lookup of one known number).
Full protection would need an OTP step ("we sent a code to your WhatsApp") —
a bigger job we can do later using your existing WhatsApp cloud functions if
you want reservation lookups to be truly private.
