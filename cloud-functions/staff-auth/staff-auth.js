// ═══════════════════════════════════════════════════════════════════════════
// HOD STAFF AUTH — server-side staff login (Path A)
// Copy into: hod-tickets/cloud-functions/functions/staff-auth.js
// Then add to index.js:  const { staffLogin, setStaffPin, migrateStaffPins } = require("./staff-auth");
//                        exports.staffLogin = staffLogin;
//                        exports.setStaffPin = setStaffPin;
//                        exports.migrateStaffPins = migrateStaffPins;
// Region: asia-south1
// ═══════════════════════════════════════════════════════════════════════════

const functionsV1 = require("firebase-functions");
const admin = require("firebase-admin");
const crypto = require("crypto");

if (admin.apps.length === 0) admin.initializeApp();
const db = admin.firestore();

// ── Config ──────────────────────────────────────────────────────────────────
const STAFF_PIN_SALT = process.env.STAFF_PIN_SALT || "";
const MAX_FAILS = 5;
const LOCK_WINDOW_MS = 10 * 60 * 1000;
const THROTTLE_COLLECTION = "staffAuthThrottle";
const SECRETS_COLLECTION = "posStaffSecrets";
const ROSTER_COLLECTION = "posStaff";
const MANAGER_PIN_DOC = "managerPinConfig";

// ── Helpers ──────────────────────────────────────────────────────────────────

function hashPin(pin) {
  return crypto.createHmac("sha256", STAFF_PIN_SALT).update(pin).digest("hex");
}

function sha256Hex(s) {
  return crypto.createHash("sha256").update(s).digest("hex");
}

function safeEqual(a, b) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"] || "";
  return (fwd.split(",")[0] || req.ip || "unknown").trim().slice(0, 64);
}

async function throttleCheck(key) {
  const snap = await db.collection(THROTTLE_COLLECTION).doc(key).get();
  if (!snap.exists) return 0;
  const d = snap.data();
  const elapsed = Date.now() - (d.firstAt || 0);
  if (elapsed > LOCK_WINDOW_MS) return 0;
  if ((d.fails || 0) >= MAX_FAILS) return LOCK_WINDOW_MS - elapsed;
  return 0;
}

async function throttleFail(key) {
  const ref = db.collection(THROTTLE_COLLECTION).doc(key);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const now = Date.now();
    if (!snap.exists) { tx.set(ref, { fails: 1, firstAt: now }); return; }
    const d = snap.data();
    if (now - (d.firstAt || 0) > LOCK_WINDOW_MS) tx.set(ref, { fails: 1, firstAt: now });
    else tx.set(ref, { fails: (d.fails || 0) + 1, firstAt: d.firstAt }, { merge: true });
  });
}

async function throttleClear(key) {
  await db.collection(THROTTLE_COLLECTION).doc(key).delete().catch(() => {});
}

function publicProfile(id, d) {
  return {
    id,
    name: d.name || id,
    role: d.role || "hostess",
    roles: Array.isArray(d.roles) ? d.roles : undefined,
    active: d.active !== false,
    canSettle: d.canSettle === true,
    canRedeem: d.canRedeem === true,
    kdsAccess: typeof d.kdsAccess === "string" ? d.kdsAccess : undefined,
    phone: typeof d.phone === "string" ? d.phone : undefined,
  };
}

function rolesOf(p) {
  return p.roles && p.roles.length > 0 ? p.roles : [p.role];
}
function isMgr(p) {
  const r = rolesOf(p);
  return r.includes("manager") || r.includes("admin");
}
function isBoss(p) {
  return rolesOf(p).includes("admin");
}

async function verifyStaffPin(empId, pin) {
  const secret = await db.collection(SECRETS_COLLECTION).doc(empId).get();
  const stored = secret.exists ? (secret.data().pinHash) : undefined;
  if (typeof stored === "string" && stored.length === 64) {
    return safeEqual(stored, hashPin(pin));
  }
  const roster = await db.collection(ROSTER_COLLECTION).doc(empId).get();
  if (!roster.exists) return false;
  const plain = roster.data().pin;
  if (typeof plain !== "string" || plain.length < 4) return false;
  if (!safeEqual(sha256Hex(plain), sha256Hex(pin))) return false;
  await db.collection(SECRETS_COLLECTION).doc(empId).set({
    pinHash: hashPin(pin),
    backfilledAt: admin.firestore.FieldValue.serverTimestamp(),
    backfilledFrom: "legacy_plaintext_login",
  }, { merge: true }).catch(() => {});
  return true;
}

async function verifyManagerByPinOnly(pin) {
  try {
    const cfg = await db.collection(ROSTER_COLLECTION).doc(MANAGER_PIN_DOC).get();
    const h = cfg.exists ? cfg.data().pinHash : undefined;
    if (typeof h === "string" && /^[0-9a-f]{64}$/.test(h) && safeEqual(h, sha256Hex(pin))) {
      return { id: "MANAGER_PIN", name: "Manager (venue PIN)", role: "manager", active: true };
    }
  } catch { /* fall through */ }
  const hashed = hashPin(pin);
  const bySecret = await db.collection(SECRETS_COLLECTION).where("pinHash", "==", hashed).limit(5).get();
  for (const s of bySecret.docs) {
    const roster = await db.collection(ROSTER_COLLECTION).doc(s.id).get();
    if (!roster.exists) continue;
    const p = publicProfile(s.id, roster.data());
    if (p.active && isMgr(p)) return p;
  }
  const all = await db.collection(ROSTER_COLLECTION).where("active", "==", true).get();
  for (const docSnap of all.docs) {
    const d = docSnap.data();
    if (typeof d.pin !== "string" || d.pin !== pin) continue;
    const p = publicProfile(docSnap.id, d);
    if (isMgr(p)) return p;
  }
  return null;
}

function setCors(res) {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

async function callerClaims(req) {
  const h = req.headers.authorization || "";
  const m = h.match(/^Bearer (.+)$/);
  if (!m) return null;
  try { return await admin.auth().verifyIdToken(m[1]); } catch { return null; }
}

// ═══════════════════════════════════════════════════════════════════════════
// staffLogin
// ═══════════════════════════════════════════════════════════════════════════
const staffLogin = functionsV1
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
      const body = req.body || {};
      const pin = String(body.pin || "").trim();
      const requireManager = body.requireManager === true;
      const pinOnlyManager = body.pinOnlyManager === true;
      const verifyOnly = body.verifyOnly === true || requireManager;
      const empId = String(body.empId || "").trim().toUpperCase();

      if (!/^\d{4,6}$/.test(pin)) { res.status(400).json({ ok: false, reason: "invalid_input" }); return; }
      if (!requireManager && !pinOnlyManager && !/^[A-Z0-9]{4,12}$/.test(empId)) {
        res.status(400).json({ ok: false, reason: "invalid_input" }); return;
      }

      const ip = clientIp(req);
      const keys = [`ip:${ip}`, ...(empId ? [`emp:${empId}`] : [])];
      for (const k of keys) {
        const waitMs = await throttleCheck(k);
        if (waitMs > 0) {
          res.status(429).json({ ok: false, reason: "locked", retryAfterSec: Math.ceil(waitMs / 1000) });
          return;
        }
      }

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

      if (pinOnlyManager) {
        const mgr = await verifyManagerByPinOnly(pin);
        if (!mgr || mgr.id === "MANAGER_PIN") {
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

      const rosterSnap = await db.collection(ROSTER_COLLECTION).doc(empId).get();
      const rosterData = rosterSnap.exists ? rosterSnap.data() : null;
      const profile = rosterData ? publicProfile(empId, rosterData) : null;
      const pinOk = profile && profile.active ? await verifyStaffPin(empId, pin) : false;

      if (!profile || !profile.active || !pinOk) {
        await Promise.all(keys.map(throttleFail));
        res.status(401).json({ ok: false, reason: "bad_credentials" });
        return;
      }

      await Promise.all(keys.map(throttleClear));

      if (verifyOnly) {
        res.json({ ok: true, staff: profile });
        return;
      }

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
// setStaffPin
// ═══════════════════════════════════════════════════════════════════════════
const setStaffPin = functionsV1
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
      const body = req.body || {};
      const target = String(body.targetEmpId || "").trim().toUpperCase();
      const newPin = String(body.newPin || "").trim();
      if (!/^[A-Z0-9]{4,12}$/.test(target) || !/^\d{4,6}$/.test(newPin)) {
        res.status(400).json({ ok: false, reason: "invalid_input" }); return;
      }
      const rosterSnap = await db.collection(ROSTER_COLLECTION).doc(target).get();
      if (!rosterSnap.exists) { res.status(404).json({ ok: false, reason: "invalid_input" }); return; }
      const targetProfile = publicProfile(target, rosterSnap.data());
      if (caller.boss !== true && isMgr(targetProfile)) {
        res.status(403).json({ ok: false, reason: "forbidden" }); return;
      }
      await db.collection(SECRETS_COLLECTION).doc(target).set({
        pinHash: hashPin(newPin),
        updatedBy: String(caller.staffId),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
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
// migrateStaffPins
// ═══════════════════════════════════════════════════════════════════════════
const migrateStaffPins = functionsV1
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
        if (docSnap.id === MANAGER_PIN_DOC) continue;
        const d = docSnap.data();
        if (typeof d.pin === "string" && /^\d{4,6}$/.test(d.pin)) {
          const secretRef = db.collection(SECRETS_COLLECTION).doc(docSnap.id);
          const existing = await secretRef.get();
          if (!existing.exists || !existing.data().pinHash) {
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

module.exports = { staffLogin, setStaffPin, migrateStaffPins };
