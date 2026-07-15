# HOD Staff Auth — Owner Deploy Guide (Path A, 5-Layer Security)

This folder is the **reference source** for the server-side staff login system.
Nothing here runs inside this Replit project — you copy it into the separate
`hod-tickets` Firebase project and deploy it there, exactly like the EDC
functions (`cloud-functions/edc/`).

**What you get after cutover:**

| Layer | What it does |
|---|---|
| 1. Server-side login | PINs checked by a cloud function, never by the tablet. Wrong-PIN lockout (5 fails / 10 min) is enforced on the server — clearing the browser can no longer reset it. |
| 2. Hashed PINs | PINs stored ONLY as salted hashes in `posStaffSecrets` (locked to functions-only). Plaintext pins are deleted from `posStaff`. |
| 3. Firestore rules v9 | Every collection locked to verified staff claims. Anonymous devices can only read the public stuff (menu, events). |
| 4. Storage rules v2 | Uploads locked down the same way. |
| 5. App Check | Only your real app (hodclub.in + POS domains) can talk to Firebase at all. |

**The feature flag:** the POS build only uses the new login when it is built
with `VITE_STAFF_AUTH=1`. Without the flag, the app behaves EXACTLY like today
— so nothing breaks until you flip it, and you can roll back by rebuilding
without the flag.

---

## FILES IN THIS FOLDER

| File | Where it goes |
|---|---|
| `index.ts` | → `hod-tickets/functions/src/staff-auth/index.ts` |
| `firestore.rules.v9.txt` | → Firebase Console → Firestore → Rules (paste, AFTER cutover step 6) |
| `storage.rules.v2.txt` | → Firebase Console → Storage → Rules (paste, AFTER cutover step 6) |

---

## CUTOVER — DO THESE STEPS IN THIS EXACT ORDER

> Do this on a quiet afternoon, NOT during service. Total time ≈ 30–45 min.
> Nothing breaks until step 5 — steps 1–4 are fully safe to do any time.

### STEP 1 — Create the PIN salt secret (one time, never rotate)

On your computer, in the `hod-tickets` project folder:

```bash
openssl rand -hex 32          # copy the output
firebase functions:secrets:set STAFF_PIN_SALT
# paste the random string when prompted
```

⚠ **NEVER change this salt later** — changing it invalidates every stored PIN
hash and every staffer would be locked out until you re-run the migration.

### STEP 2 — Copy + deploy the cloud functions

1. Copy `index.ts` from this folder to
   `hod-tickets/functions/src/staff-auth/index.ts`.
2. In `hod-tickets/functions/src/index.ts` add:
   ```ts
   export { staffLogin, setStaffPin, migrateStaffPins } from "./staff-auth";
   ```
3. Deploy:
   ```bash
   firebase deploy --only functions:staffLogin,functions:setStaffPin,functions:migrateStaffPins
   ```

> **Troubleshooting — 500 `{ok:false, reason:"error"}` on every call:** the
> functions must *declare* the secret with
> `.runWith({ secrets: ["STAFF_PIN_SALT"] })` (already present in this
> `index.ts` since 2026-07-12). If you deployed an older copy without it,
> the secret never reaches the function and the salt check at the top of
> `staffLogin` fails. Re-copy this file and redeploy. Confirm in the logs:
> `staffLogin: STAFF_PIN_SALT is not set` means exactly this.

> **Troubleshooting — 500 with `Permission 'iam.serviceAccounts.signBlob'
> denied` in the logs:** minting custom tokens requires two one-time project
> settings (hit during the 2026-07-12 cutover):
> 1. Enable the **IAM Service Account Credentials API**:
>    `https://console.developers.google.com/apis/api/iamcredentials.googleapis.com/overview?project=hod-tickets`
> 2. In IAM (`https://console.cloud.google.com/iam-admin/iam?project=hod-tickets`),
>    edit `hod-tickets@appspot.gserviceaccount.com` and add the role
>    **Service Account Token Creator**, then save.
> Wait ~2 minutes and retry. One-time setup — never needs repeating.

Endpoints appear at
`https://asia-south1-hod-tickets.cloudfunctions.net/staffLogin` (etc).

### STEP 3 — Migrate PINs, phase 1 (hash, keep plaintext)

This copies every staffer's current PIN into the hashed `posStaffSecrets`
collection. Plaintext stays in place, so today's tablets keep working.

Log into the POS as **Boss/admin** on any device, open the browser DevTools
console (F12) and paste:

```js
firebase.auth().currentUser.getIdToken().then(t =>
  fetch("https://asia-south1-hod-tickets.cloudfunctions.net/migrateStaffPins", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + t },
    body: JSON.stringify({}),
  }).then(r => r.json()).then(console.log));
```

Expected: `{ ok: true, migrated: <number of staff>, cleared: 0 }`.

> NOTE: this call needs a **staff-auth token** (custom claims). If you run it
> before ever logging in with the new flow, run it AFTER step 4 instead —
> log in once with the new build, then run phase 1 + phase 2 back-to-back.

### STEP 4 — Build + release the POS with the flag ON

In Replit: set `VITE_STAFF_AUTH=1` for the `pos-system` build, rebuild /
republish, then hard-refresh every tablet. From now on every login goes
through the cloud function.

Sanity test before continuing:
- Log in with a real EmpID + PIN → works.
- Type a wrong PIN 5 times → locked for 10 min (server message).
- Boss Mode opens for admin/manager logins only. (Since the 2026-07-07
  unified login there is NO second PIN on the Boss tile — the main
  EmpID+PIN login is the gate, and the tile only appears for verified
  admin/manager sessions. The old "Boss tile PIN-only" test no longer
  applies; the `pinOnlyManager` endpoint remains for future use.)

### STEP 5 — Migrate PINs, phase 2 (delete plaintext)

Same console snippet as step 3, but with `{ "deletePlaintext": true }` as the
body. Expected: `{ ok: true, migrated: 0, cleared: <number of staff> }`.

After this, PINs exist ONLY as hashes. Old app builds (without the flag) can
no longer log in — that is the point.

### STEP 6 — Paste the new Firestore + Storage rules

1. Firebase Console → Firestore → Rules → **save a copy of the current (v8)
   rules somewhere first** → paste the full contents of
   `firestore.rules.v9.txt` → Publish.
2. Firebase Console → Storage → Rules → same routine with
   `storage.rules.v2.txt`.

Immediately test on one tablet: login, place an order, settle a bill, open
Reports. If anything is broken, roll back (see below).

### STEP 7 — Turn on App Check

1. Firebase Console → App Check → register the web app with **reCAPTCHA v3**.
2. Start in **monitor mode** (unenforced) for 2–3 days; watch the metrics.
3. When verified traffic ≈ 100%, click **Enforce** for Firestore, Storage and
   Functions.

### STEP 8 — Rotate every PIN (do not skip)

Old app builds shipped a fallback staff list with plaintext PINs baked into
the JavaScript bundle. Those PINs must be treated as PUBLIC.

Admin → Staff tab → Edit each staffer → set a NEW PIN. (Under the flag this
routes through the `setStaffPin` function and is hashed server-side.) Also
rotate the Boss PIN and the venue Manager PIN.

---

## ROLLBACK (if service is on fire)

1. Firebase Console → Firestore → Rules → paste back the saved v8 rules →
   Publish. (Same for Storage if you changed it.)
2. Rebuild/republish the POS **without** `VITE_STAFF_AUTH` → tablets are back
   on the legacy login within minutes.
3. If you already ran phase 2 (plaintext deleted), the legacy login has no
   pins to compare — re-set the pins you need via Admin → Staff (legacy write
   puts plaintext back) or keep the flag on and only roll back rules.

App Check: flip enforcement OFF from the console at any time — instant.

---

## HOW THE PIECES TALK (for future-you)

- POS client code lives in `artifacts/pos-system/src/lib/staff-auth.ts`
  (all fetches), gated everywhere by `STAFF_AUTH_ENABLED`.
- Login → `staffLogin` → custom token → `signInWithCustomToken` → Firestore
  requests carry claims (`staffId`, `role`, `roles`, `mgr`, `boss`) that the
  v9 rules check.
- Idle unlock → `staffLogin { verifyOnly: true }` (no session change).
- Manager-approval modals → `staffLogin { requireManager: true }` — accepts
  the venue Manager PIN or any active manager/admin staffer's personal PIN,
  and tells the tablet WHO approved (for the audit trail).
- Boss tile → `staffLogin { pinOnlyManager: true }` — personal PINs of
  manager/admin roster staff only.
- Staff tab PIN writes → `setStaffPin` (requires manager/boss token).
- All failures are uniform (`bad_credentials`) — the API never reveals
  whether an EmpID exists.
- Throttling: `staffAuthThrottle` collection, per-IP and per-EmpID,
  5 fails / 10 min. Functions-only (locked by rules).
