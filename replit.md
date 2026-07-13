# HOD Nightclub POS System

Full POS + reporting system for HOD nightclub (Bangalore). Staff manage door check-ins, bar wallets, table bookings, billing, and nightly reporting. Customer wallet at hodclub.in lets guests pre-order food/drinks from their phone.

## Run & Operate

- `pnpm --filter @workspace/pos-system run dev` — run the POS (main artifact, port from workflow)
- `pnpm --filter @workspace/pos-system run typecheck` — typecheck POS only
- `pnpm run typecheck` — full typecheck across all packages

## Where things live

| File | Purpose |
|---|---|
| `artifacts/pos-system/src/pages/DoorMode.tsx` | Door check-in, cover activation, 2 AM guard |
| `artifacts/pos-system/src/pages/BarMode.tsx` | Bar wallet scan, redemption, nightly reports |
| `artifacts/pos-system/src/pages/CaptainMode.tsx` | Table ordering, KOT, billing |
| `artifacts/pos-system/src/pages/AdminPage.tsx` | Staff management, settings, audit log |
| `artifacts/pos-system/src/pages/MenuEditor.tsx` | Live menu editor (syncs to customer wallet) |
| `artifacts/pos-system/src/pages/EventsMode.tsx` | Standalone EVENTS mode (`/events`) — Events tab moved out of Boss Mode |
| `artifacts/pos-system/src/lib/venue-sales.ts` | Sales Report builder (`buildSalesTickets`) |
| `artifacts/pos-system/src/lib/firestore-hod.ts` | All Firestore read/write helpers |
| `artifacts/pos-system/src/lib/utils-pos.ts` | `getOperationalNightStr`, `getCoverExpiryFor` |
| `artifacts/hod-preview/public/wallet.js` | **THE customer wallet** — 4117-line self-contained SPA |
| `artifacts/hod-preview/public/index.html` | Wallet shell HTML — loads wallet.js |
| `customer-wallet/menu-firestore.js` | Drop-in Firestore menu sync for hodclub.in |
| `customer-wallet/README.md` | Integration guide + Firestore security rules |
| `cloud-functions/` | Reference source for Firebase Cloud Functions (hod-tickets project) |

## Architecture decisions

- **No "PICK YOUR MODE" overlay (removed 2026-07-12):** after login everyone lands on the "/" tile home screen (LoginPage tiles, role-filtered). `ModePickerOverlay` in `SessionOverlays.tsx` is kept on disk but no longer rendered.
- **Login always lands on "/" (2026-07-12):** LoginPage `tryLogin` calls `setLocation("/")` on success — the browser URL may be parked on a mode route (e.g. /admin) from a previous session, and without the redirect login resumed that mode directly.
- **Venue Sales Net/Gross tiles = Detailed Sales numbers (2026-07-12):** SalesTab headline tiles show `recon.net`/`recon.total` computed automatically after every LOAD with the Detailed Sales engine (`fetchVenueRange` + `buildSalesTickets` + `buildRunningTickets` + `buildAccountSummary`), latest-wins token guarded (`reconSeq`). The old accrual headline (incl. NC staff tabs + running-table timing) and the on-demand "why more than Detailed Sales?" bridge panel are retired; running tables appear as a count-only info note. All other tiles/charts/CSVs stay accrual-based.
- **5% Service Charge option (2026-07-12):** Captain Mode bill preview AND settle screen offer 10%/5% SC pills next to the existing on/off toggle. Engine: `computeHodBreakdownAdjusted` gained optional 4th param `scRate` (default `HOD_SC_RATE` 0.10) — all other callers unchanged. Settle: switching to 5% is Manager-PIN gated (same policy as full waive); on confirm, tabs ≥ ₹1500 get a second PIN + reason + `sc-waiver` audit row (valueBefore = full 10% SC, valueAfter = reduced SC). Preview pills are PIN-free (matches existing preview waive toggle) with a "match on Settle screen" warning note. Reports are safe: settle stamps `serviceChargeAmount` (actual ₹). **Known quirk (pre-existing design):** BILL DUE always accrues at FULL 10% SC on the NC tab via `computeChargeBill` regardless of the settle toggle/rate — do not change (`bill-due.ts` feeds venue-sales).
- **Signed wallet links everywhere in Captain Mode (2026-07-12):** hodclub.in rejects `?wallet=` links without `&s=<walletSecret>`. Row cards resolve the secret via `linkedCover` subscription OR a by-ref fallback (`getCoverByRef`) for captain-created HODTAB tables that lack `linkedCoverDocId`. SEND MENU builds the URL AFTER the aggregator cover mint (mint's returned secret is used) and is **fail-closed**: no resolvable secret → blocking "Wallet link not ready" notice, never an unsigned link. SHARE WALLET QR does a last-chance fetch on tap and is also fail-closed. Free-form fallback message reformatted to the booking-confirmation template style; the Meta `table_ready` template text itself is fixed in Meta Business Manager (only the URL param is code-controlled).
- **Walk-in modal tabs are single-purpose (2026-07-12):** BUY COVERS has no Entry Ticket field, ENTRY ONLY has no Cover Amount field; the hidden field is hard-zeroed in the money model so a stale typed value can't leak into totals after switching tabs.
- **Per-staff access toggles (Boss → Staff):** `menuAccess` shows the 📖 MENU tile AND opens the MenuMode/MenuEditor gates (both honour it plus the `roles[]` array); `eventsAccess` does the same for the 🎟 EVENTS tile (`/events`, EventsMode wrapping EventsAdmin). Admin/manager always have both. Neither grants Boss Mode.

- **Two separate Firebase projects:** `hod-tickets` (Firestore + Auth for customer wallets, bookings) and the POS Firebase project. Cloud functions live in `hod-tickets`, not this monorepo.
- **Customer wallet = `artifacts/hod-preview/public/wallet.js`** — a standalone 4100-line prebuilt SPA served by Vite as a static file. `src/` in hod-preview is scaffold leftover — do NOT edit it. The real wallet is `public/wallet.js`.
- **Wallet style = Gumroad/Digitory:** white (#F4F4F0) background, bold black borders (2px solid #000), pink (#FF90E8) accents. NOT gold/black. Theme scoped to `.hod-wallet-v2`.
- **Operational night = noon-to-noon IST.** `getOperationalNightStr()` returns yesterday's date before noon IST. Cover expiry = 2:00 AM IST the morning after (was 3 AM, changed to 2 AM).
- **NC billing taxonomy:** NC COMP (`complimentary/ncComp`) and OWNER tabs (`ownerTab`) are excluded from Sales Report. BILL DUE (`movedToBillDue`, Staff F&F) is a real GST/SC sale and stays in Sales Report under "Due Payment".
- **Manager gating is client-side by design** — trusted tablets + Firestore security rules are the server-side layer. No cloud function enforces POS manager PIN.

## Product

- **Door Mode:** Check guests in, activate ₹ cover wallets, manage guest list, prevent new wallets after 2 AM
- **Bar Mode:** Scan customer QR, show wallet balance, process pre-orders, nightly cash/wallet reconciliation
- **Captain Mode:** Table ordering, KOT printing, bill generation, payment settlement
- **Admin/Reports:** Sales Report (GST/SC), NC dashboard, Door Reports, void/leakage audit, staff management
- **Customer wallet (hodclub.in):** Guests open their wallet URL, see balance + QR, pre-order food/drinks, get "Wallet Expired" screen after 2 AM

## User preferences

- **Never touch the Sales Report numbers** when working on other bugs — it is the accountant's source of truth.
- **Always check the actual source file before creating new files** — the wallet at `artifacts/hod-preview/public/wallet.js` already has expiry handling, menu loading, etc. built in.
- **Give the full POS bundle** as a source zip (not dist) after significant changes: `hod-pos-YYYYMMDD-descriptor-src.zip` containing `artifacts/ lib/ scripts/ + root configs`.
- **Summarise before building** when the user asks — wait for confirmation.

## Gotchas

- `artifacts/hod-preview/src/` is scaffold — never edit it. The real wallet is `public/wallet.js` and `public/index.html`.
- `pnpm run build` needs workflow-provided `PORT` + `BASE_PATH` env vars — use `typecheck` to verify, not `build`.
- Cover `expiresAt` is set to **2:00 AM IST** by `getCoverExpiryFor()`. wallet.js uses `_isWalletExpired` (line ~332) to detect this and show the expired screen. BarMode uses `isExpired` (line ~681). Both are client-side checks.
- NC comp proxy covers (DJ/artist tables on proxy reservation) have no `complimentary` flag on the cover doc — must cross-reference via `ncCompCoverRefs` Set built from reservations.
- `coverActivated` field includes bar recharges (`rechargeCover`). To get true door cash: `coverActivated - topUpTotal`.

## Staff Auth Path A — server-side login (5-layer security)

POS staff login can run fully server-side instead of comparing typed PINs
against the anonymous-readable `posStaff` roster. Off by default behind a
feature flag; flag-off builds are behaviour-identical to legacy.

- **LIVE IN PRODUCTION since 2026-07-13:** cutover steps 1–6 executed (salt,
  CFs deployed, both migration phases — 35 staff hashed, plaintext cleared,
  `VITE_STAFF_AUTH=1` set as Cloudflare Pages env var, v9 Firestore + v2
  Storage rules published). **Attendance:** owner confirmed the attendance
  app is NOT in use, so `/staff`, `/attendance` (Firestore) and the
  attendance Storage folder are locked to `isTrusted()` — no open exceptions
  remain. If the attendance app is ever revived, migrate it onto staffLogin
  first. Full PIN
  rotation completed same night (all 35 staff + owner + manager PINs).
  Remaining: App Check enforcement (after 2–3 day monitor window).
  **Known quirk:** redeploying a new bundle mid-session can stale the staff
  custom-token session — every Firestore call returns "Missing or insufficient
  permissions" and the roster falls back to the seed list. Fix: logout → login.

- **Enable:** build `pos-system` with `VITE_STAFF_AUTH=1`. Client entry points
  are all gated by `STAFF_AUTH_ENABLED` in
  `artifacts/pos-system/src/lib/staff-auth.ts` (fetch helpers + flag).
- **Cloud functions live in the separate `hod-tickets` Firebase project.**
  Reference source: `cloud-functions/staff-auth/index.ts` (copy to
  `hod-tickets/functions/src/staff-auth/`, re-export, deploy). Region
  `asia-south1`. Secret: `STAFF_PIN_SALT` (never rotate — invalidates all
  hashes).
- **Endpoints:** `staffLogin` (login → custom token; `verifyOnly` for idle
  unlock; `requireManager` for approval modals; `pinOnlyManager` for the Boss
  tile), `setStaffPin` (Staff-tab PIN writes, hashed server-side),
  `migrateStaffPins` (two-phase: hash-keep-plaintext, then
  `deletePlaintext:true` on cutover day).
- **Storage:** PIN hashes in `posStaffSecrets` (rules-locked `read,write: if
  false`); throttling in `staffAuthThrottle` (per-IP + per-EmpID, 5 fails /
  10 min, server-side). Roster docs under the flag carry `pin: ""` never
  plaintext — v9 rules reject the `pin` key in client writes.
- **Client wiring under the flag:** `firebase.ts` `authReady` waits for the
  first auth emission (custom token OR anon) and exports `resetToAnonymous()`
  (used on logout); `staff-context.tsx` adds `loginByStaffIdServer` /
  `loginPinOnlyServer` / `unlockIdleServer` and only restores a persisted
  session when `auth.currentUser.uid === staffId`; `manager-pin.ts`
  `checkManagerPin` and BillView manager approval route through
  `serverVerifyManagerPin` (fail-closed); AdminPage PIN writes (owner
  rotation, add staff, edit staff, door seed) strip plaintext and call
  `serverSetStaffPin`.
- **Rules files:** `cloud-functions/staff-auth/firestore.rules.v9.txt` +
  `storage.rules.v2.txt` — paste ONLY after the flag build is live and
  phase-2 migration ran (cutover order matters).
- **Owner runbook:** `cloud-functions/staff-auth/README.md` — 8-step cutover
  (salt → deploy CF → migrate p1 → flag build → migrate p2 → paste rules →
  App Check → rotate ALL pins because old bundles shipped plaintext fallback
  pins) + rollback (re-paste v8 rules, rebuild without flag).

## VAPT remediation (report 2026-07-12)

- **#1 Admin Account Takeover (Critical):** CLOSED 2026-07-13 via Staff Auth Path A cutover + full PIN rotation.
- **#2 Reservation-check enumeration (High):** CLOSED — throttle + WhatsApp OTP gate both DEPLOYED & VERIFIED live 2026-07-13 (owner received OTP and saw bookings on hodclub.in). Throttle: per-IP 30/hr + per-phone 12/hr in `cloud-functions/my-bookings-lookup/`. OTP gate — `myBookingsRequestOtp` (same file) WhatsApps a 6-digit code via Meta AUTHENTICATION template `booking_lookup_otp` (instantly approved; reuses `WHATSAPP_ACCESS_TOKEN`/`WHATSAPP_PHONE_NUMBER_ID` secrets + managerOtp.js send pattern: body param + button url index "0", graph v21.0). `myBookingsLookup` now requires the code: hash-only storage at `myBookingsOtps/{phone10}`, 10-min TTL multi-use, 6 wrong tries burns it, 45s send cooldown reuses live code. Client (`artifacts/hod-preview/public/index.html`): OTP panel between lookup button and results; gate skipped when 5-min result cache is warm or `window._hodBkOtp` (<9 min) matches; 401/429 never retried (retry-once only for network errors); wrong code reopens panel without resending. Deploy order: functions first, then site (old function ignores `code`; new function 401s the old site).
- **#4–7 Missing security headers (Low):** hodclub.in side DONE — owner added `customer-wallet/_headers` to the Netlify repo 2026-07-13. POS side: `artifacts/pos-system/public/_headers` ships in the next POS build for Cloudflare Pages (SAMEORIGIN + camera=self because the POS scans QR codes). CSP kept to `frame-ancestors`/`base-uri`/`form-action` on purpose — a full script-src policy risks breaking Razorpay/Firebase/OneSignal.
- **#3 Admin panel publicly accessible (High):** accepted risk for now (staff log in from anywhere); server-side login + throttling is the mitigation.

## EDC Cloud (Razorpay POS + Pine Labs)

Door Mode can charge cards through a cloud-dispatched EDC machine instead of manual reconciliation. Off by default behind a feature flag.

- **Enable in browser:** set `VITE_EDC=1` for the `pos-system` build, then restart the `artifacts/pos-system: web` workflow. Without it, Card payments fall back to the legacy "mark paid" flow with no behaviour change. Optional `VITE_EDC_VENDOR=razorpay|pinelabs` sets the default vendor; the bouncer can override per-device from the picker on the EDC PIN panel (saved to `localStorage` under `hod.edc.vendor`).
- **Cloud functions live in the separate `hod-tickets` Firebase project**, not in this monorepo. The reference source lives at `cloud-functions/edc/` — copy it into `hod-tickets/functions/src/edc/` and deploy.
- **Required cloud-function env vars** (set in `hod-tickets`, not here):
  - `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` — reuse the wallet-recharge keys
  - `RAZORPAY_EDC_TERMINAL_ID` — the door card-machine's POS Terminal ID
  - `RAZORPAY_EDC_WEBHOOK_SECRET` — HMAC secret for `razorpayEdcWebhook`
  - `EDC_BOUNCER_PIN_SALT` — random hex string used to hash bouncer PINs server-side
  - `PINELABS_MERCHANT_ID`, `PINELABS_STORE_ID`, `PINELABS_CLIENT_ID`, `PINELABS_SECURITY_TOKEN` — Pine Labs Plutus Smart Cloud creds (skip the set if the venue is Razorpay-only)
  - `PINELABS_WEBHOOK_SECRET` — HMAC secret for `pineLabsEdcWebhook`
  - `PINELABS_BASE_URL` — optional override (defaults to production; set to `https://www.plutuscloudserviceuat.in:8201` for UAT)
- **Endpoints called from the browser** (region `asia-south1`):
  - `POST /edcChargeRazorpay` → returns `{ txnId }`
  - `POST /edcChargePineLabs` → returns `{ txnId }` (or `vendor_disabled` if `PINELABS_*` secrets are unset)
  - `POST /edcCancelCharge` → best-effort cancel
- **Firestore source of truth:** `edcTransactions/{txnId}` — every charge attempt with status (`pending|success|failed|cancelled`), vendor, amount, card metadata. Reports → "💳 EDC Card" tab subscribes live and exports CSV for accountant reconciliation.
- **Security:** the cloud function reads canonical amount **only** from `covers/{coverRef}.coverBalance` then `bookings/{bookingId}.total` — no browser-writable path is honoured. `expectedAmount` from the browser is treated as a sanity check and rejected with `amount_mismatch` on divergence. Bouncer PIN is verified server-side against `hodStaffPins` with per-IP throttling (5 fails / 10 min). Webhooks are HMAC-verified (raw Buffer) before any `success` write. Idempotency keyed on `bookingRef + coverRef + minute_bucket`; the same key returns the existing txnId for `pending`/`success` and rejects re-dispatch for terminal `failed`/`cancelled` to prevent operator-driven double charges. **Constraint:** first-time activations with custom cover amounts must update `bookings/{id}.total` via the existing admin path before the EDC charge — the door tablet cannot inject ad-hoc amounts.
- **Rollout checklist:** see `cloud-functions/edc/README.md` (Razorpay dashboard setup → secrets → deploy → flip `VITE_EDC=1` → ₹1 live test).
- **Default vendor — venue-wide override (Admin → ⚙️ Settings):** owners can flip the venue's default card machine from Admin → Settings → "Default card machine" without rebuilding. Stored at Firestore `venueSettings/edc.defaultVendor`. Door Mode subscribes live and uses it as the default *unless* the tablet has a per-device override (set by the bouncer toggle on the EDC PIN panel, persisted to `localStorage` under `hod.edc.vendor`). Priority: per-device localStorage > venue Firestore default > build-time `VITE_EDC_VENDOR`. **Firestore rules:** add a rule allowing authenticated reads/writes to `venueSettings/{doc}` (matches the pattern already used for `posHappyHour` / `posAggregatorSettings`).

## Editable Customer Menu (📋 Menu Editor)

The customer wallet at hodclub.in used to ship hardcoded `HOD_FOOD_MENU` /
`HOD_BAR_MENU` / `HOD_SMOKE_MENU` arrays. They are now Firestore-backed and
live-editable from POS Admin → "📋 Menu Editor".

- **Storage:** one doc per tab at `venueMenu/{food|liquor|nab|smoke}` in the
  `hod-tickets` Firebase project. Shape: `{ tabId, categories: [{cat, items: [{n,p,t,alc,v?,oos?,sub?}]}], updatedBy, updatedAt }`.
- **POS editor:** `artifacts/pos-system/src/pages/MenuEditor.tsx`. CRUD on
  categories + items per tab, veg toggle (food only), out-of-stock toggle,
  search, and "Restore Defaults" (re-seeds from `hod-menu.ts`). Manager-PIN
  gated using the same `MANAGER_HASH_ADMIN` (PIN 8888) as the existing
  OOS/Discount tab. Every publish writes to `posAuditLog` with
  `action: "venue_menu_published"` plus tab + counts.
- **Firestore helpers:** `subscribeToVenueMenuTab`, `getVenueMenuTab`,
  `saveVenueMenuTab` in `artifacts/pos-system/src/lib/firestore.ts`. Types
  + seed defaults in `artifacts/pos-system/src/lib/venue-menu.ts`.
- **Customer wallet (separate `hodclub.in` repo):** drop-in script lives at
  `customer-wallet/menu-firestore.js` with integration steps in
  `customer-wallet/README.md`. It paints from `localStorage` cache instantly
  on boot, attaches a Firestore listener for live updates, and falls back to
  the original baked-in arrays when offline / cache-empty. Items with
  `oos:true` are hidden from the customer view (kept editable in POS).
- **Firestore rules** (add to `hod-tickets` project — do NOT use a bare
  `auth != null` write rule, that's too weak for anonymous auth):
  ```
  match /venueMenu/{tabId} {
    allow read: if true;
    // Require a custom claim set on POS-authorised identities only.
    allow write: if request.auth != null
                 && request.auth.token.posManager == true;
  }
  ```
  The editor UI is *also* gated to `admin` / `manager` roles and behind the
  existing manager-PIN prompt before publish (defence in depth).
- **Why per-tab docs (not per-item):** the wallet renders one tab at a time,
  so a single subscription per tab is the cheapest read pattern. Each tab doc
  stays well under Firestore's 1 MiB limit (current full menu ≈ 90 KB).
- **Note — independent of the existing OOS/Discount tab:** the legacy "OOS /
  Discount" admin tab still drives `posMenuOverrides` for in-house
  Captain/Bar mode. The new Menu Editor is for the customer-facing wallet.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
