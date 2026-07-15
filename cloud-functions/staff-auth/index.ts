// ═══════════════════════════════════════════════════════════════════════════
// HOD STAFF AUTH — server-side staff login (Path A, 2026-07-07)
//
// COPY this file into the separate `hod-tickets` Firebase Functions project
// (e.g. `functions/src/staff-auth/index.ts`) and re-export from
// `functions/src/index.ts`:
//
//   export { staffLogin, setStaffPin, migrateStaffPins } from "./staff-auth";
//
// It does NOT run inside this monorepo — this folder is the canonical,
// documented reference source (same model as cloud-functions/edc/).
//
// Region: asia-south1 (matches createWalletOrder / edcCharge* / etc).
// Runtime: firebase-functions v1 API, same as the EDC set.
//
// WHAT THIS REPLACES
//   Today the POS compares typed PINs against a staff roster that every
//   anonymous-auth client can read from Firestore (posStaff, plaintext pins).
//   After cutover:
//     • PINs live ONLY as salted HMAC-SHA256 hashes in `posStaffSecrets`
//       (a collection that Firestore rules lock to `read, write: if false`
//       — Admin SDK/functions only).
//     • The tablet sends EmpID + PIN here over HTTPS; on success it receives
//       a Firebase CUSTOM TOKEN whose claims carry the staffer's identity,
//       role and access flags. The tablet signs in with that token and every
//       Firestore request it makes carries those verified claims — which the
//       v9 rules enforce collection-by-collection.
//     • Wrong-PIN lockout is server-side (per-IP AND per-EmpID), so clearing
//       browser storage no longer resets the attempt counter.
//
// SECRETS (set with `firebase functions:secrets:set` or env config):
//   STAFF_PIN_SALT — long random hex string. HMAC salt for PIN hashes.
//                    Generate once: `openssl rand -hex 32`. NEVER rotate
//                    casually — rotating invalidates every stored hash.
//
// ENDPOINTS
//   POST /staffLogin       { empId, pin }                    → { ok, token, staff }
//   POST /staffLogin       { empId, pin, verifyOnly: true }  → { ok, staff }   (no token; idle-unlock / re-checks)
//   POST /staffLogin       { pin, requireManager: true }     → { ok, staff }   (manager-approval modals, PIN-only)
//   POST /staffLogin       { pin, pinOnlyManager: true }     → { ok, token, staff } (Boss tile: PIN-only login,
//                                                              manager/admin roster staff only — the venue-wide
//                                                              Manager PIN is approval-only and can NOT log in)
//   POST /setStaffPin      Authorization: Bearer <idToken>   { targetEmpId, newPin } → { ok }
//   POST /migrateStaffPins Authorization: Bearer <idToken>   { deletePlaintext? }    → { ok, migrated, cleared }
//
// FAILURE REASONS (uniform — never leaks whether an EmpID exists):
//   invalid_input | bad_credentials | locked | forbidden | error
// ═══════════════════════════════════════════════════════════════════════════

import * as functionsV1 from "firebase-functions";
import * as admin from "firebase-admin";
import * as crypto from "crypto";

if (admin.apps.length === 0) admin.initializeApp();
const db = admin.firestore();

// ── Config ─────────────────────────────────────────────────────────────────
const STAFF_PIN_SALT = process.env.STAFF_PIN_SALT || "";

const MAX_FAILS = 5;                       // fails before lockout…
const LOCK_WINDOW_MS = 10 * 60 * 1000;     // …within a rolling 10-minute window
const THROTTLE_COLLECTION = "staffAuthThrottle";
const SECRETS_COLLECTION = "posStaffSecrets";
const ROSTER_COLLECTION = "posStaff";
const MANAGER_PIN_DOC = "managerPinConfig"; // legacy sha256 doc inside posStaff

// ── Helpers ────────────────────────────────────────────────────────────────

/** Salted HMAC-SHA256 — the ONLY form a staff PIN is ever stored in. */
function hashPin(pin: string): string {
  return crypto.createHmac("sha256", STAFF_PIN_SALT).update(pin).digest("hex");
}

/** Plain sha256 hex — matches the POS client's legacy managerPinConfig hash. */
function sha256Hex(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex");
}

/** Constant-time string compare (both hex, same length in practice). */
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function clientIp(req: functionsV1.https.Request): string {
  const fwd = (req.headers["x-forwarded-for"] as string) || "";
  return (fwd.split(",")[0] || req.ip || "unknown").trim().slice(0, 64);
}

type ThrottleDoc = { fails: number; firstAt: number };

/** Rolling-window throttle on an arbitrary key ("ip:1.2.3.4" / "emp:HOD001").
 *  Returns ms until unlock when locked, else 0. */
async function throttleCheck(key: string): Promise<number> {
  const snap = await db.collection(THROTTLE_COLLECTION).doc(key).get();
  if (!snap.exists) return 0;
  const d = snap.data() as ThrottleDoc;
  const elapsed = Date.now() - (d.firstAt || 0);
  if (elapsed > LOCK_WINDOW_MS) return 0;                 // window expired
  if ((d.fails || 0) >= MAX_FAILS) return LOCK_WINDOW_MS - elapsed;
  return 0;
}

async function throttleFail(key: string): Promise<void> {
  const ref = db.collection(THROTTLE_COLLECTION).doc(key);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const now = Date.now();
    if (!snap.exists) { tx.set(ref, { fails: 1, firstAt: now }); return; }
    const d = snap.data() as ThrottleDoc;
    if (now - (d.firstAt || 0) > LOCK_WINDOW_MS) tx.set(ref, { fails: 1, firstAt: now });
    else tx.set(ref, { fails: (d.fails || 0) + 1, firstAt: d.firstAt }, { merge: true });
  });
}

async function throttleClear(key: string): Promise<void> {
  await db.collection(THROTTLE_COLLECTION).doc(key).delete().catch(() => {});
}

type StaffProfile = {
  id: string;
  name: string;
  role: string;
  roles?: string[];
  active?: boolean;
  canSettle?: boolean;
  canRedeem?: boolean;
  kdsAccess?: string;
  phone?: string;
};

/** Strip anything secret-ish from a roster doc before returning to a client. */
function publicProfile(id: string, d: FirebaseFirestore.DocumentData): StaffProfile {
  return {
    id,
    name: (d.name as string) || id,
    role: (d.role as string) || "hostess",
    roles: Array.isArray(d.roles) ? (d.roles as string[]) : undefined,
    active: d.active !== false,
    canSettle: d.canSettle === true,
    canRedeem: d.canRedeem === true,
    kdsAccess: typeof d.kdsAccess === "string" ? (d.kdsAccess as string) : undefined,
    phone: typeof d.phone === "string" ? (d.phone as string) : undefined,
  };
}

function rolesOf(p: StaffProfile): string[] {
  return p.roles && p.roles.length > 0 ? p.roles : [p.role];
}
function isMgr(p: StaffProfile): boolean {
  const r = rolesOf(p);
  return r.includes("manager") || r.includes("admin");
}
function isBoss(p: StaffProfile): boolean {
  return rolesOf(p).includes("admin");
}

/** Verify a candidate PIN for a specific EmpID.
 *  Order: posStaffSecrets hash → legacy plaintext posStaff.pin (transition
 *  window only). On a legacy plaintext match the hash is auto-backfilled so
 *  the roster converges to hashed with zero manual work; the plaintext field
 *  is NOT deleted here (old flag-off builds still need it until cutover —
 *  `migrateStaffPins { deletePlaintext: true }` clears it on cutover day). */
async function verifyStaffPin(empId: string, pin: string): Promise<boolean> {
  const secret = await db.collection(SECRETS_COLLECTION).doc(empId).get();
  const stored = secret.exists ? (secret.data() as { pinHash?: string }).pinHash : undefined;
  if (typeof stored === "string" && stored.length === 64) {
    return safeEqual(stored, hashPin(pin));
  }
  // Legacy fallback — plaintext pin still on the roster doc.
  const roster = await db.collection(ROSTER_COLLECTION).doc(empId).get();
  if (!roster.exists) return false;
  const plain = (roster.data() as { pin?: string }).pin;
  if (typeof plain !== "string" || plain.length < 4) return false;
  if (!safeEqual(sha256Hex(plain), sha256Hex(pin))) return false;
  // Auto-backfill the hash (keep plaintext until explicit migration).
  await db.collection(SECRETS_COLLECTION).doc(empId).set({
    pinHash: hashPin(pin),
    backfilledAt: admin.firestore.FieldValue.serverTimestamp(),
    backfilledFrom: "legacy_plaintext_login",
  }, { merge: true }).catch(() => {});
  return true;
}

/** PIN-only manager verification (approval modals type just a PIN):
 *   1. legacy posStaff/managerPinConfig sha256 hash (the venue Manager PIN)
 *   2. any ACTIVE roster staffer with manager/admin role whose personal PIN
 *      matches (hashed first, then legacy plaintext during transition). */
async function verifyManagerByPinOnly(pin: string): Promise<StaffProfile | null> {
  // 1. Venue-wide Manager PIN (legacy doc, sha256 unsalted — set by owner card).
  try {
    const cfg = await db.collection(ROSTER_COLLECTION).doc(MANAGER_PIN_DOC).get();
    const h = cfg.exists ? (cfg.data() as { pinHash?: string }).pinHash : undefined;
    if (typeof h === "string" && /^[0-9a-f]{64}$/.test(h) && safeEqual(h, sha256Hex(pin))) {
      return { id: "MANAGER_PIN", name: "Manager (venue PIN)", role: "manager", active: true };
    }
  } catch { /* fall through */ }
  // 2. Personal PIN of a manager/admin staffer — hashed lookup.
  const hashed = hashPin(pin);
  const bySecret = await db.collection(SECRETS_COLLECTION).where("pinHash", "==", hashed).limit(5).get();
  for (const s of bySecret.docs) {
    const roster = await db.collection(ROSTER_COLLECTION).doc(s.id).get();
    if (!roster.exists) continue;
    const p = publicProfile(s.id, roster.data() as FirebaseFirestore.DocumentData);
    if (p.active && isMgr(p)) return p;
  }
  // 3. Transition window: legacy plaintext scan (roster is small, ~30 docs).
  const all = await db.collection(ROSTER_COLLECTION).where("active", "==", true).get();
  for (const docSnap of all.docs) {
    const d = docSnap.data() as FirebaseFirestore.DocumentData & { pin?: string };
    if (typeof d.pin !== "string" || d.pin !== pin) continue;
    const p = publicProfile(docSnap.id, d);
    if (isMgr(p)) return p;
  }
  return null;
}

function setCors(res: functionsV1.Response): void {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

/** Verify the caller's Firebase ID token and return its claims, or null. */
async function callerClaims(req: functionsV1.https.Request): Promise<admin.auth.DecodedIdToken | null> {
  const h = (req.headers.authorization as string) || "";
  const m = h.match(/^Bearer (.+)$/);
  if (!m) return null;
  try { return await admin.auth().verifyIdToken(m[1]); } catch { return null; }
}

// ═══════════════════════════════════════════════════════════════════════════
// staffLogin — verify EmpID + PIN, mint a custom token with role claims.
// ═══════════════════════════════════════════════════════════════════════════
export const staffLogin = functionsV1
  .runWith({ secrets: ["STAFF_PIN_SALT"] })
  .region("asia-south1")
  .https.onRequest(async (req, res) => {
    setCors(res);
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }
    if (req.method !== "POST") { res.status(405).json({ ok: false, reason: "invalid_input" }); return; }
    try {
      if (!STAFF_PIN_SALT) {
        functionsV1.logger.error("staffLogin: STAFF_PIN_SALT is not set");
        res.status(500).json({ ok: false, reason: "error" });
        return;
      }
      const body = (req.body || {}) as {
        empId?: string; pin?: string; verifyOnly?: boolean; requireManager?: boolean; pinOnlyManager?: boolean;
      };
      const pin = String(body.pin || "").trim();
      const requireManager = body.requireManager === true;
      const pinOnlyManager = body.pinOnlyManager === true;
      const verifyOnly = body.verifyOnly === true || requireManager;
      const empId = String(body.empId || "").trim().toUpperCase();

      if (!/^\d{4,6}$/.test(pin)) { res.status(400).json({ ok: false, reason: "invalid_input" }); return; }
      if (!requireManager && !pinOnlyManager && !/^[A-Z0-9]{4,12}$/.test(empId)) {
        res.status(400).json({ ok: false, reason: "invalid_input" }); return;
      }

      // ── Throttle: per-IP always; per-EmpID when one was supplied. ──
      const ip = clientIp(req);
      const keys = [`ip:${ip}`, ...(empId ? [`emp:${empId}`] : [])];
      for (const k of keys) {
        const waitMs = await throttleCheck(k);
        if (waitMs > 0) {
          res.status(429).json({ ok: false, reason: "locked", retryAfterSec: Math.ceil(waitMs / 1000) });
          return;
        }
      }

      // ── Manager-approval mode (PIN only, no session change). ──
      if (requireManager) {
        const mgr = await verifyManagerByPinOnly(pin);
        if (!mgr) {
          await Promise.all(keys.map(throttleFail));
          res.status(401).json({ ok: false, reason: "bad_credentials" });
          return;
        }
        await Promise.all(keys.map(throttleClear));
        res.json({ ok: true, staff: { id: mgr.id, name: mgr.name, role: mgr.role } });
        return;
      }

      // ── Boss-tile PIN-only login: manager/admin roster staff only. ──
      if (pinOnlyManager) {
        const mgr = await verifyManagerByPinOnly(pin);
        if (!mgr || mgr.id === "MANAGER_PIN") {
          // Venue-wide Manager PIN approves actions but is NOT a login identity.
          await Promise.all(keys.map(throttleFail));
          res.status(401).json({ ok: false, reason: "bad_credentials" });
          return;
        }
        await Promise.all(keys.map(throttleClear));
        const mClaims = {
          staffId: mgr.id, staffName: mgr.name, role: mgr.role, roles: rolesOf(mgr),
          mgr: true, boss: isBoss(mgr), canSettle: true, canRedeem: true,
        };
        const mToken = await admin.auth().createCustomToken(mgr.id, mClaims);
        db.collection("posAuditLog").add({
          action: "server_login", staffId: mgr.id, staffName: mgr.name, staffRole: mgr.role,
          at: admin.firestore.FieldValue.serverTimestamp(), details: { ip, via: "staffLogin_cf_pinOnly" },
        }).catch(() => {});
        res.json({ ok: true, token: mToken, staff: mgr });
        return;
      }

      // ── Normal login / verifyOnly for a specific EmpID. ──
      const rosterSnap = await db.collection(ROSTER_COLLECTION).doc(empId).get();
      const rosterData = rosterSnap.exists ? rosterSnap.data() as FirebaseFirestore.DocumentData : null;
      const profile = rosterData ? publicProfile(empId, rosterData) : null;
      const pinOk = profile && profile.active ? await verifyStaffPin(empId, pin) : false;

      if (!profile || !profile.active || !pinOk) {
        // Uniform response — do NOT reveal whether the EmpID exists/is active.
        await Promise.all(keys.map(throttleFail));
        res.status(401).json({ ok: false, reason: "bad_credentials" });
        return;
      }

      await Promise.all(keys.map(throttleClear));

      if (verifyOnly) {
        res.json({ ok: true, staff: profile });
        return;
      }

      // Mint the custom token. uid = EmpID so audit trails line up 1:1.
      const claims = {
        staffId: profile.id,
        staffName: profile.name,
        role: profile.role,
        roles: rolesOf(profile),
        mgr: isMgr(profile),
        boss: isBoss(profile),
        canSettle: profile.canSettle === true || isMgr(profile),
        canRedeem: profile.canRedeem === true || profile.canSettle === true || isMgr(profile),
      };
      const token = await admin.auth().createCustomToken(profile.id, claims);

      // Audit (best-effort, never blocks login).
      db.collection("posAuditLog").add({
        action: "server_login",
        staffId: profile.id,
        staffName: profile.name,
        staffRole: profile.role,
        at: admin.firestore.FieldValue.serverTimestamp(),
        details: { ip, via: "staffLogin_cf" },
      }).catch(() => {});

      res.json({ ok: true, token, staff: profile });
    } catch (e) {
      functionsV1.logger.error("staffLogin error", e);
      res.status(500).json({ ok: false, reason: "error" });
    }
  });

// ═══════════════════════════════════════════════════════════════════════════
// setStaffPin — owner/manager sets or resets any staffer's PIN (Staff tab).
//   • boss (admin role) may set anyone's PIN.
//   • mgr may set PINs for NON-manager, NON-admin staff only.
//   Writes ONLY the salted hash to posStaffSecrets. Never stores plaintext.
//   Also deletes any legacy plaintext `pin` field left on the roster doc.
// ═══════════════════════════════════════════════════════════════════════════
export const setStaffPin = functionsV1
  .runWith({ secrets: ["STAFF_PIN_SALT"] })
  .region("asia-south1")
  .https.onRequest(async (req, res) => {
    setCors(res);
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }
    if (req.method !== "POST") { res.status(405).json({ ok: false, reason: "invalid_input" }); return; }
    try {
      if (!STAFF_PIN_SALT) { res.status(500).json({ ok: false, reason: "error" }); return; }
      const caller = await callerClaims(req);
      if (!caller || caller.staffId === undefined || (caller.mgr !== true && caller.boss !== true)) {
        res.status(403).json({ ok: false, reason: "forbidden" }); return;
      }
      const body = (req.body || {}) as { targetEmpId?: string; newPin?: string; keepPlaintext?: boolean };
      const target = String(body.targetEmpId || "").trim().toUpperCase();
      const newPin = String(body.newPin || "").trim();
      if (!/^[A-Z0-9]{4,12}$/.test(target) || !/^\d{4,6}$/.test(newPin)) {
        res.status(400).json({ ok: false, reason: "invalid_input" }); return;
      }
      const rosterSnap = await db.collection(ROSTER_COLLECTION).doc(target).get();
      if (!rosterSnap.exists) { res.status(404).json({ ok: false, reason: "invalid_input" }); return; }
      const targetProfile = publicProfile(target, rosterSnap.data() as FirebaseFirestore.DocumentData);

      // Managers cannot change manager/admin PINs — boss only.
      if (caller.boss !== true && isMgr(targetProfile)) {
        res.status(403).json({ ok: false, reason: "forbidden" }); return;
      }

      await db.collection(SECRETS_COLLECTION).doc(target).set({
        pinHash: hashPin(newPin),
        updatedBy: String(caller.staffId),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });

      // Clear any legacy plaintext pin unless explicitly told to keep it
      // (pre-cutover: old flag-off builds still log in via plaintext).
      if (body.keepPlaintext !== true) {
        await db.collection(ROSTER_COLLECTION).doc(target)
          .set({ pin: admin.firestore.FieldValue.delete() }, { merge: true })
          .catch(() => {});
      }

      db.collection("posAuditLog").add({
        action: "staff_pin_set",
        staffId: String(caller.staffId),
        staffName: String(caller.staffName || ""),
        at: admin.firestore.FieldValue.serverTimestamp(),
        details: { target },
      }).catch(() => {});

      res.json({ ok: true });
    } catch (e) {
      functionsV1.logger.error("setStaffPin error", e);
      res.status(500).json({ ok: false, reason: "error" });
    }
  });

// ═══════════════════════════════════════════════════════════════════════════
// migrateStaffPins — boss-only, one-off (run twice):
//   Phase 1 (pre-cutover, {}):                hash every plaintext pin into
//                                             posStaffSecrets; plaintext kept
//                                             so the OLD build keeps working.
//   Phase 2 (cutover day, {deletePlaintext:true}): delete every plaintext
//                                             `pin` field from posStaff.
// ═══════════════════════════════════════════════════════════════════════════
export const migrateStaffPins = functionsV1
  .runWith({ secrets: ["STAFF_PIN_SALT"] })
  .region("asia-south1")
  .https.onRequest(async (req, res) => {
    setCors(res);
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }
    if (req.method !== "POST") { res.status(405).json({ ok: false, reason: "invalid_input" }); return; }
    try {
      if (!STAFF_PIN_SALT) { res.status(500).json({ ok: false, reason: "error" }); return; }
      const caller = await callerClaims(req);
      if (!caller || caller.boss !== true) {
        res.status(403).json({ ok: false, reason: "forbidden" }); return;
      }
      const deletePlaintext = (req.body || {}).deletePlaintext === true;

      const roster = await db.collection(ROSTER_COLLECTION).get();
      let migrated = 0;
      let cleared = 0;
      for (const docSnap of roster.docs) {
        if (docSnap.id === MANAGER_PIN_DOC) continue; // sha256 config doc, handled separately
        const d = docSnap.data() as { pin?: string };
        if (typeof d.pin === "string" && /^\d{4,6}$/.test(d.pin)) {
          const secretRef = db.collection(SECRETS_COLLECTION).doc(docSnap.id);
          const existing = await secretRef.get();
          if (!existing.exists || !(existing.data() as { pinHash?: string }).pinHash) {
            await secretRef.set({
              pinHash: hashPin(d.pin),
              migratedAt: admin.firestore.FieldValue.serverTimestamp(),
              migratedBy: String(caller.staffId || "boss"),
            }, { merge: true });
            migrated++;
          }
          if (deletePlaintext) {
            await docSnap.ref.set({ pin: admin.firestore.FieldValue.delete() }, { merge: true });
            cleared++;
          }
        }
      }

      db.collection("posAuditLog").add({
        action: "staff_pins_migrated",
        staffId: String(caller.staffId || ""),
        at: admin.firestore.FieldValue.serverTimestamp(),
        details: { migrated, cleared, deletePlaintext },
      }).catch(() => {});

      res.json({ ok: true, migrated, cleared });
    } catch (e) {
      functionsV1.logger.error("migrateStaffPins error", e);
      res.status(500).json({ ok: false, reason: "error" });
    }
  });
