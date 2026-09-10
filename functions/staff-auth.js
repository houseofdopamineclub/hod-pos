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
const STAFF_AUTH_BOOTSTRAP_TOKEN = process.env.STAFF_AUTH_BOOTSTRAP_TOKEN || "";
// Every venue tablet shares the Cloudflare-bypassed public IP. Keep a broad
// abuse ceiling for that IP, but lock individual employee/IP pairs quickly.
const PAIR_MAX_FAILS = 5;
const IP_MAX_FAILS = 100;
const LOCK_WINDOW_MS = 10 * 60 * 1000;
const THROTTLE_COLLECTION = "staffAuthThrottle";
const SECRETS_COLLECTION = "posStaffSecrets";
const ROSTER_COLLECTION = "posStaff";
const MANAGER_PIN_DOC = "managerPinConfig";
const BOOTSTRAP_COLLECTION = "staffAuthBootstrap";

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
  const chain = String(fwd).split(",").map((v) => v.trim()).filter(Boolean);
  // Prefer Express/Firebase's normalized peer address. If unavailable, use
  // the proxy-appended end of XFF rather than attacker-controlled first input.
  return String(req.ip || chain[chain.length - 1] || "unknown").trim().slice(0, 64);
}

async function optionalAuthenticatedStaffId(req) {
  const h = req.headers.authorization || "";
  const m = h.match(/^Bearer (.+)$/);
  if (!m) return "";
  try {
    const claims = await admin.auth().verifyIdToken(m[1]);
    return typeof claims.staffId === "string" ? claims.staffId : "";
  } catch {
    return "";
  }
}

async function throttleCheck(key) {
  const snap = await db.collection(THROTTLE_COLLECTION).doc(key).get();
  if (!snap.exists) return 0;
  const d = snap.data();
  const elapsed = Date.now() - (d.firstAt || 0);
  if (elapsed > LOCK_WINDOW_MS) return 0;
  const maxFails = key.startsWith("ip:") ? IP_MAX_FAILS : PAIR_MAX_FAILS;
  if ((d.fails || 0) >= maxFails) return LOCK_WINDOW_MS - elapsed;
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
    canRedeem: d.canRedeem === true || d.canWalletScan === true,
    kdsAccess: typeof d.kdsAccess === "string" ? d.kdsAccess : undefined,
    menuAccess: d.menuAccess === true,
    eventsAccess: d.eventsAccess === true,
    canSettleBillDue: d.canSettleBillDue === true,
    phone: typeof d.phone === "string" ? d.phone : undefined,
    authVersion: Number.isInteger(d.authVersion) ? Number(d.authVersion) : 0,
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
function isCaptain(p) {
  return rolesOf(p).includes("captain");
}

async function verifyStaffPin(empId, pin) {
  const secret = await db.collection(SECRETS_COLLECTION).doc(empId).get();
  const stored = secret.exists ? (secret.data().pinHash) : undefined;
  return typeof stored === "string"
    && /^[0-9a-f]{64}$/.test(stored)
    && safeEqual(stored, hashPin(pin));
}

async function verifyManagerByPinOnly(pin) {
  try {
    const secret = await db.collection(SECRETS_COLLECTION).doc(MANAGER_PIN_DOC).get();
    const secretHash = secret.exists ? secret.data().pinHash : undefined;
    if (typeof secretHash === "string"
        && /^[0-9a-f]{64}$/.test(secretHash)
        && safeEqual(secretHash, hashPin(pin))) {
      return { id: "MANAGER_PIN", name: "Manager (venue PIN)", role: "manager", active: true };
    }
  } catch { /* fall through to legacy config and manager staff PINs */ }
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
  return null;
}

function setCors(res) {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.set("Cache-Control", "no-store");
}

async function callerClaims(req, allowLegacyVersion = false) {
  const h = req.headers.authorization || "";
  const m = h.match(/^Bearer (.+)$/);
  if (!m) return null;
  try {
    const claims = await admin.auth().verifyIdToken(m[1]);
    if (typeof claims.staffId !== "string" || claims.uid !== claims.staffId) return null;
    const snap = await db.collection(ROSTER_COLLECTION).doc(claims.staffId).get();
    if (!snap.exists) return null;
    const data = snap.data();
    if (data.active === false) return null;
    const rosterVersion = Number.isInteger(data.authVersion) ? Number(data.authVersion) : null;
    const tokenVersion = Number.isInteger(claims.authVersion) ? Number(claims.authVersion) : null;
    if (rosterVersion === null || tokenVersion === null) {
      return allowLegacyVersion && rosterVersion === null
        && (tokenVersion === null || tokenVersion === 0) ? claims : null;
    }
    return rosterVersion === tokenVersion ? claims : null;
  } catch { return null; }
}

const bootstrapStaffAuth = functionsV1
  .runWith({ secrets: ["STAFF_PIN_SALT", "STAFF_AUTH_BOOTSTRAP_TOKEN"] })
  .region("asia-south1")
  .https.onRequest(async (req, res) => {
    setCors(res);
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }
    if (req.method !== "POST") { res.status(405).json({ ok: false, reason: "invalid_input" }); return; }
    if (!STAFF_PIN_SALT || !STAFF_AUTH_BOOTSTRAP_TOKEN) {
      functionsV1.logger.error("bootstrapStaffAuth unavailable", { code: "missing_bootstrap_secret" });
      res.status(503).json({ ok: false, reason: "service_unavailable" });
      return;
    }
    const ipKey = sha256Hex(clientIp(req));
    const keys = [`ip:${ipKey}`, `pair:${sha256Hex(`${ipKey}:bootstrap`)}`];
    const blocked = await Promise.all(keys.map(throttleCheck));
    if (blocked.some((retryMs) => retryMs > 0)) {
      res.status(429).json({ ok: false, reason: "locked" });
      return;
    }
    const reject = async (status = 401) => {
      await Promise.all(keys.map(throttleFail));
      functionsV1.logger.warn("bootstrapStaffAuth rejected", {
        event: "bootstrap_rejected", ipKey: ipKey.slice(0, 16),
      });
      res.status(status).json({ ok: false, reason: status === 401 ? "bad_credentials" : "forbidden" });
    };
    const authorization = String(req.headers.authorization || "");
    const match = authorization.match(/^Bearer ([^\s]+)$/);
    const presented = match ? match[1] : "";
    if (!safeEqual(presented, STAFF_AUTH_BOOTSTRAP_TOKEN)) { await reject(); return; }
    const body = req.body || {};
    const empId = String(body.empId || "").trim().toUpperCase();
    const pin = String(body.pin || "").trim();
    if (!/^[A-Z0-9]{4,12}$/.test(empId) || !/^\d{4,6}$/.test(pin)) {
      await reject(); return;
    }
    try {
      await db.runTransaction(async (tx) => {
        const markerRef = db.collection(BOOTSTRAP_COLLECTION).doc("used");
        const rosterRef = db.collection(ROSTER_COLLECTION).doc(empId);
        const secretRef = db.collection(SECRETS_COLLECTION).doc(empId);
        const [marker, roster, anySecret, anyVersion] = await Promise.all([
          tx.get(markerRef),
          tx.get(rosterRef),
          tx.get(db.collection(SECRETS_COLLECTION).limit(1)),
          tx.get(db.collection(ROSTER_COLLECTION).where("authVersion", ">=", 0).limit(1)),
        ]);
        if (marker.exists || !anySecret.empty || !anyVersion.empty || !roster.exists) {
          throw new Error("bootstrap_forbidden");
        }
        const data = roster.data();
        const profile = publicProfile(empId, data);
        if (data.active === false || !isBoss(profile) || Number.isInteger(data.authVersion)) {
          throw new Error("bootstrap_forbidden");
        }
        tx.create(secretRef, {
          pinHash: hashPin(pin),
          bootstrappedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        tx.update(rosterRef, {
          authVersion: 1,
          pin: admin.firestore.FieldValue.delete(),
          authBootstrappedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        tx.create(markerRef, {
          used: true, schema: 1,
          usedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      });
      await admin.auth().revokeRefreshTokens(empId).catch(() => {});
      await Promise.all(keys.map(throttleClear));
      res.json({ ok: true });
    } catch {
      await reject(403);
    }
  });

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
        functionsV1.logger.error("staffLogin unavailable", { code: "missing_staff_pin_salt" });
        res.status(503).json({ ok: false, reason: "service_unavailable" });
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

      const ipKey = sha256Hex(clientIp(req));
      // Manager approval is a shared venue PIN used by many logged-in staff.
      // Never put every Captain/Bar/Door tablet into one five-failure bucket.
      // Isolate approval failures by the authenticated staff session instead.
      const approvalStaffId = requireManager ? await optionalAuthenticatedStaffId(req) : "";
      const pairSubject = approvalStaffId || empId;
      const pairKey = pairSubject ? sha256Hex(`${ipKey}:${pairSubject}`) : "";
      const keys = [`ip:${ipKey}`, ...(pairKey ? [`pair:${pairKey}`] : [])];
      for (const k of keys) {
        const waitMs = await throttleCheck(k);
        if (waitMs > 0) {
          functionsV1.logger.warn("staffLogin throttled", {
            event: "auth_lockout",
            ipKey: ipKey.slice(0, 16),
            subjectKey: sha256Hex(empId || "manager-pin").slice(0, 16),
          });
          res.set("Retry-After", String(Math.ceil(waitMs / 1000)));
          res.status(429).json({ ok: false, reason: "locked", retryAfterSec: Math.ceil(waitMs / 1000) });
          return;
        }
      }

      if (requireManager) {
        const mgr = await verifyManagerByPinOnly(pin);
        if (!mgr) {
          await Promise.all(keys.map(throttleFail));
          functionsV1.logger.warn("staffLogin rejected", {
            event: "bad_credentials",
            ipKey: ipKey.slice(0, 16),
            subjectKey: sha256Hex("manager-pin").slice(0, 16),
          });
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
          functionsV1.logger.warn("staffLogin rejected", {
            event: "bad_credentials",
            ipKey: ipKey.slice(0, 16),
            subjectKey: sha256Hex("manager-pin").slice(0, 16),
          });
          res.status(401).json({ ok: false, reason: "bad_credentials" });
          return;
        }
        await Promise.all(keys.map(throttleClear));
        const mClaims = {
          staffId: mgr.id, staffName: mgr.name, role: mgr.role, roles: rolesOf(mgr),
          mgr: true, boss: isBoss(mgr), canSettle: true, canRedeem: true,
          kdsAccess: mgr.kdsAccess || null, menuAccess: mgr.menuAccess === true,
          eventsAccess: mgr.eventsAccess === true, canSettleBillDue: true,
          authVersion: mgr.authVersion,
        };
        const mToken = await admin.auth().createCustomToken(mgr.id, mClaims);
        db.collection("posAuditLog").add({
          action: "server_login", staffId: mgr.id, staffName: mgr.name, staffRole: mgr.role,
           at: admin.firestore.FieldValue.serverTimestamp(), details: { via: "staffLogin_cf_pinOnly" },
        }).catch(() => {});
        res.json({ ok: true, token: mToken, staff: mgr });
        return;
      }

      const rosterRef = db.collection(ROSTER_COLLECTION).doc(empId);
      const rosterSnap = await rosterRef.get();
      const rosterData = rosterSnap.exists ? rosterSnap.data() : null;
      const profile = rosterData ? publicProfile(empId, rosterData) : null;
      const pinOk = profile && profile.active ? await verifyStaffPin(empId, pin) : false;

      if (!profile || !profile.active || !pinOk) {
        await Promise.all(keys.map(throttleFail));
        functionsV1.logger.warn("staffLogin rejected", {
          event: "bad_credentials",
          ipKey: ipKey.slice(0, 16),
          subjectKey: sha256Hex(empId).slice(0, 16),
        });
        res.status(401).json({ ok: false, reason: "bad_credentials" });
        return;
      }

      await Promise.all(keys.map(throttleClear));

      // Older Captain/Bar roster rows can pre-date the strict authVersion
      // rollout. Their PIN is valid and login succeeds, but Firestore rejects
      // every operational write because the roster has no integer version.
      // Repair only after the employee PIN has been verified, then mint the
      // token with the same version. This preserves strict rules.
      if (!Number.isInteger(rosterData.authVersion)) {
        profile.authVersion = await db.runTransaction(async (tx) => {
          const current = await tx.get(rosterRef);
          const currentVersion = current.exists && Number.isInteger(current.data().authVersion)
            ? Number(current.data().authVersion)
            : null;
          if (currentVersion !== null) return currentVersion;
          tx.set(rosterRef, {
            authVersion: 1,
            authVersionMigratedAt: admin.firestore.FieldValue.serverTimestamp(),
            authVersionMigratedBy: "staffLogin_verified",
          }, { merge: true });
          return 1;
        });
      }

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
        canRedeem: profile.canRedeem === true || profile.canSettle === true || isMgr(profile) || isCaptain(profile),
        kdsAccess: profile.kdsAccess || null,
        menuAccess: profile.menuAccess === true,
        eventsAccess: profile.eventsAccess === true,
        canSettleBillDue: profile.canSettleBillDue === true || isMgr(profile),
        authVersion: profile.authVersion,
      };
      const token = await admin.auth().createCustomToken(profile.id, claims);

      db.collection("posAuditLog").add({
        action: "server_login",
        staffId: profile.id,
        staffName: profile.name,
        staffRole: profile.role,
        at: admin.firestore.FieldValue.serverTimestamp(),
         details: { via: "staffLogin_cf" },
      }).catch(() => {});

      res.json({ ok: true, token, staff: profile });
    } catch {
      functionsV1.logger.error("staffLogin failed", { code: "internal" });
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
      if (!STAFF_PIN_SALT) {
        functionsV1.logger.error("setStaffPin unavailable", { code: "missing_staff_pin_salt" });
        res.status(503).json({ ok: false, reason: "service_unavailable" });
        return;
      }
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
      await db.collection(ROSTER_COLLECTION).doc(target)
        .set({ pin: admin.firestore.FieldValue.delete() }, { merge: true });
      db.collection("posAuditLog").add({
        action: "staff_pin_set",
        staffId: String(caller.staffId),
        staffName: String(caller.staffName || ""),
        at: admin.firestore.FieldValue.serverTimestamp(),
        details: { target },
      }).catch(() => {});
      res.json({ ok: true });
    } catch {
      functionsV1.logger.error("setStaffPin failed", { code: "internal" });
      res.status(500).json({ ok: false, reason: "error" });
    }
  });

// Owner-only rotation of the shared venue Manager approval PIN. The salted
// hash lives in the server-only secret vault; the roster doc keeps metadata
// only so Boss Mode can display when it was last changed.
const setManagerPin = functionsV1
  .runWith({ secrets: ["STAFF_PIN_SALT"] })
  .region("asia-south1")
  .https.onRequest(async (req, res) => {
    setCors(res);
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }
    if (req.method !== "POST") { res.status(405).json({ ok: false, reason: "invalid_input" }); return; }
    try {
      if (!STAFF_PIN_SALT) {
        res.status(503).json({ ok: false, reason: "service_unavailable" }); return;
      }
      const caller = await callerClaims(req);
      if (!caller || caller.boss !== true) {
        res.status(403).json({ ok: false, reason: "forbidden" }); return;
      }
      const newPin = String((req.body || {}).newPin || "").trim();
      if (!/^\d{4}$/.test(newPin)) {
        res.status(400).json({ ok: false, reason: "invalid_input" }); return;
      }
      const now = admin.firestore.FieldValue.serverTimestamp();
      await db.collection(SECRETS_COLLECTION).doc(MANAGER_PIN_DOC).set({
        pinHash: hashPin(newPin),
        updatedBy: String(caller.staffId),
        updatedAt: now,
      }, { merge: true });
      await db.collection(ROSTER_COLLECTION).doc(MANAGER_PIN_DOC).set({
        pinConfigured: true,
        pinHash: admin.firestore.FieldValue.delete(),
        pinUpdatedAt: now,
        pinUpdatedBy: String(caller.staffName || caller.staffId),
      }, { merge: true });
      db.collection("posAuditLog").add({
        action: "manager_pin_rotated",
        staffId: String(caller.staffId),
        staffName: String(caller.staffName || ""),
        at: now,
        details: { storage: "server_secret" },
      }).catch(() => {});
      res.json({ ok: true });
    } catch {
      functionsV1.logger.error("setManagerPin failed", { code: "internal" });
      res.status(500).json({ ok: false, reason: "error" });
    }
  });

// Server-authoritative Captain wallet redemption. Strict VAPT rules
// intentionally prevent the browser from mutating wallet balances directly.
// This endpoint verifies the signed staff session and live roster capability,
// then updates the cover and table ledger atomically with Admin SDK.
const redeemTableWallet = functionsV1
  .region("asia-south1")
  .https.onRequest(async (req, res) => {
    setCors(res);
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }
    if (req.method !== "POST") { res.status(405).json({ ok: false, reason: "invalid_input" }); return; }
    try {
      const caller = await callerClaims(req);
      if (!caller) { res.status(403).json({ ok: false, reason: "forbidden" }); return; }
      const rosterSnap = await db.collection(ROSTER_COLLECTION).doc(String(caller.staffId)).get();
      const roster = rosterSnap.exists ? rosterSnap.data() : {};
      const roles = Array.isArray(caller.roles) ? caller.roles : [caller.role];
      const mayRedeem = roles.some((r) => ["admin", "manager", "captain", "steward"].includes(String(r)))
        || caller.canRedeem === true
        || caller.canSettle === true
        || roster.canRedeem === true
        || roster.canWalletScan === true
        || roster.canSettle === true;
      if (!mayRedeem) { res.status(403).json({ ok: false, reason: "forbidden" }); return; }

      const body = req.body || {};
      const reservationDocId = String(body.reservationDocId || "").trim();
      const walletDocId = String(body.walletDocId || "").trim();
      const requested = Math.round(Number(body.requested) * 100) / 100;
      const billCap = Math.round(Number(body.billCap || 0) * 100) / 100;
      const validDocId = (v) => v.length > 0 && v.length <= 300 && !v.includes("/");
      if (!validDocId(reservationDocId) || !validDocId(walletDocId)
          || !Number.isFinite(requested) || requested <= 0 || requested > 10000000
          || !Number.isFinite(billCap) || billCap < 0 || billCap > 10000000) {
        res.status(400).json({ ok: false, reason: "invalid_input" }); return;
      }

      const at = new Date().toISOString();
      const txId = `${reservationDocId}-${walletDocId}-${Date.now()}`;
      const resvRef = db.collection("tableReservations").doc(reservationDocId);
      const coverRef = db.collection("covers").doc(walletDocId);
      const captainName = String(caller.staffName || caller.staffId || "Captain").slice(0, 100);
      let result = null;

      await db.runTransaction(async (tx) => {
        const [resvSnap, coverSnap] = await Promise.all([tx.get(resvRef), tx.get(coverRef)]);
        if (!resvSnap.exists) throw Object.assign(new Error("Table reservation not found"), { status: 404, reason: "reservation_not_found" });
        if (!coverSnap.exists) throw Object.assign(new Error("Wallet not found"), { status: 404, reason: "wallet_not_found" });
        const resv = resvSnap.data() || {};
        const cover = coverSnap.data() || {};
        if (resv.paymentStatus === "paid" && (resv.paymentMode || resv.paidAt)) {
          throw Object.assign(new Error("Bill already settled — cannot redeem more"), { status: 409, reason: "bill_settled" });
        }
        if (resv.status === "voided") {
          throw Object.assign(new Error("Bill is voided — cannot redeem"), { status: 409, reason: "bill_voided" });
        }
        const expiryValue = cover.expiresAt;
        const expiryMs = expiryValue && typeof expiryValue.toMillis === "function"
          ? expiryValue.toMillis()
          : new Date(expiryValue || "").getTime();
        if (Number.isFinite(expiryMs) && expiryMs < Date.now()) {
          throw Object.assign(new Error(`Wallet expired at ${new Date(expiryMs).toLocaleString("en-IN")}`), { status: 409, reason: "wallet_expired" });
        }
        const publicRef = String(cover.ref || walletDocId);
        const balance = Number(cover.coverBalance || 0);
        if (!Number.isFinite(balance) || balance <= 0) {
          throw Object.assign(new Error(`Wallet ${publicRef} has zero balance`), { status: 409, reason: "zero_balance" });
        }
        const existing = Array.isArray(resv.walletRedemptions) ? resv.walletRedemptions : [];
        const dupe = existing.find((r) =>
          r && r.walletRef === publicRef
          && Math.abs(Number(r.amount || 0) - requested) < 0.01
          && Date.now() - new Date(r.redeemedAt || 0).getTime() < 60000);
        if (dupe) {
          result = { amountRedeemed: Number(dupe.amount || 0), newWalletBalance: balance, redemption: dupe, duplicate: true };
          return;
        }
        if (existing.some((r) => r && r.walletRef === publicRef)) {
          throw Object.assign(new Error(`Wallet ${publicRef} already redeemed at this table — undo first to re-scan`), { status: 409, reason: "already_redeemed" });
        }
        const existingTotal = existing.reduce((sum, r) => sum + Number((r && r.amount) || 0), 0);
        const capRemaining = billCap > 0
          ? Math.max(0, Math.round((billCap - existingTotal) * 100) / 100)
          : Infinity;
        if (capRemaining <= 0) {
          throw Object.assign(new Error(`Bill already fully covered by wallets (${existingTotal} of ${billCap})`), { status: 409, reason: "bill_cap_reached" });
        }
        const amountRedeemed = Math.round(Math.min(requested, balance, capRemaining) * 100) / 100;
        const newWalletBalance = Math.round((balance - amountRedeemed) * 100) / 100;
        const redemption = {
          walletRef: publicRef,
          walletDocId,
          walletName: String(cover.name || ""),
          walletPhone: String(cover.phone || ""),
          amount: amountRedeemed,
          redeemedAt: at,
          redeemedBy: captainName,
          txId,
        };
        const oldUsed = Number(cover.coverUsed || 0);
        const rounds = Array.isArray(cover.tabRounds) ? cover.tabRounds : [];
        let roundsTouched = false;
        const settledRounds = rounds.map((round) => {
          if (round && (round.status === "preparing" || round.status === "activated")
              && (!round.placedAt || String(round.placedAt) <= at)) {
            roundsTouched = true;
            return { ...round, status: "served", servedAt: at, servedBy: captainName };
          }
          return round;
        });
        const coverUpdate = {
          coverBalance: newWalletBalance,
          coverUsed: Math.round((oldUsed + amountRedeemed) * 100) / 100,
          transactions: admin.firestore.FieldValue.arrayUnion({
            type: "table-redemption",
            amount: amountRedeemed,
            note: `Redeemed at table ${resv.tableId || "?"} by ${captainName}`,
            timestamp: at,
            staff: captainName,
            paymentId: txId,
          }),
        };
        if (roundsTouched) coverUpdate.tabRounds = settledRounds;
        tx.update(coverRef, coverUpdate);
        tx.update(resvRef, { walletRedemptions: [...existing, redemption] });
        result = { amountRedeemed, newWalletBalance, redemption };
      });

      functionsV1.logger.info("redeemTableWallet completed", {
        staffId: String(caller.staffId),
        reservationDocId,
        walletDocId,
        amount: result.amountRedeemed,
        duplicate: result.duplicate === true,
      });
      res.json({ ok: true, ...result });
    } catch (error) {
      const status = Number(error && error.status) || 500;
      const reason = String((error && error.reason) || "error");
      if (status >= 500) functionsV1.logger.error("redeemTableWallet failed", { code: reason });
      res.status(status).json({
        ok: false,
        reason,
        error: status < 500 ? String(error.message || "Redemption failed") : "Redemption service unavailable",
      });
    }
  });

function releaseNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function releaseCloseMoney(a, b) {
  return Math.abs(releaseNumber(a) - releaseNumber(b)) <= 1;
}

function releaseMillis(value) {
  if (value && typeof value.toMillis === "function") return value.toMillis();
  if (value && typeof value.toDate === "function") return value.toDate().getTime();
  const parsed = new Date(value || "").getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function releaseTenderMethod(value) {
  const method = String(value || "").trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (method === "qr" || method === "phonepe" || method === "googlepay") return "upi";
  if (method === "debitcard" || method === "creditcard") return "card";
  return method;
}

function releaseAddTender(map, method, amount) {
  const normalized = releaseTenderMethod(method);
  const value = releaseNumber(amount);
  if (!normalized || !Number.isFinite(value) || value < 0) return false;
  map[normalized] = (map[normalized] || 0) + value;
  return true;
}

function releaseTenderMap(tenders) {
  if (!Array.isArray(tenders) || tenders.length === 0) return null;
  const result = {};
  for (const tender of tenders) {
    if (!tender || !releaseAddTender(result, tender.method, tender.amount)) return null;
  }
  return result;
}

function releaseTendersMatch(actual, expected) {
  const actualKeys = Object.keys(actual || {}).sort();
  const expectedKeys = Object.keys(expected || {}).sort();
  if (actualKeys.join("|") !== expectedKeys.join("|")) return false;
  const actualTotal = actualKeys.reduce((sum, key) => sum + releaseNumber(actual[key]), 0);
  const expectedTotal = expectedKeys.reduce((sum, key) => sum + releaseNumber(expected[key]), 0);
  return releaseCloseMoney(actualTotal, expectedTotal)
    && expectedKeys.every((key) => releaseCloseMoney(actual[key] || 0, expected[key] || 0));
}

function releaseItemFingerprint(items) {
  if (!Array.isArray(items)) return "";
  return items
    .filter((item) => item && releaseNumber(item.qty) > 0)
    .map((item) => [
      String(item.n || item.name || "").trim(),
      releaseNumber(item.p == null ? item.price : item.p).toFixed(2),
      releaseNumber(item.qty).toFixed(2),
    ].join("\u001f"))
    .sort().join("\u001e");
}

function releaseRoundItems(rounds) {
  const result = [];
  for (const round of Array.isArray(rounds) ? rounds : []) {
    for (const item of Array.isArray(round && round.items) ? round.items : []) {
      if (item && releaseNumber(item.qty) > 0) result.push(item);
    }
  }
  return result;
}

function releaseRoundFingerprint(rounds) {
  return JSON.stringify((Array.isArray(rounds) ? rounds : []).map((round) => ({
    roundNum: releaseNumber(round && round.roundNum),
    placedAt: releaseMillis(round && round.placedAt),
    activatedAt: releaseMillis(round && round.activatedAt),
    status: String(round && round.status || ""),
    items: releaseItemFingerprint(round && round.items),
    roundTotal: releaseNumber(round && round.roundTotal),
  })));
}

function releaseBillTotal(data) {
  const amounts = data && data.amounts;
  if (amounts && Number.isFinite(Number(amounts.total))) return Number(amounts.total);
  return Number.isFinite(Number(data && data.total)) ? Number(data.total) : NaN;
}

function releaseBillSerial(data, id) {
  return String(data && (data.billNumber || data.invoiceNumber) || id || "");
}

function releaseBillSnapshot(snap) {
  const data = snap.data() || {};
  return {
    docId: String(snap.id),
    reservationId: String(data.reservationId || ""),
    billNumber: String(data.billNumber || ""),
    invoiceNumber: String(data.invoiceNumber || ""),
    total: releaseBillTotal(data),
    items: Array.isArray(data.items) ? data.items : [],
    tenders: Array.isArray(data.tenders) ? data.tenders : [],
    createdAtMs: releaseMillis(data.createdAt),
  };
}

function releaseFinalBill(snaps, reservationDocId, bookingRef, paidAt) {
  const candidates = [];
  for (const snap of (snaps && snaps.docs) || []) {
    const data = snap.data() || {};
    if (String(data.reservationId || "") !== reservationDocId || data.kind !== "bill") continue;
    if (bookingRef && data.bookingRef && String(data.bookingRef) !== bookingRef) continue;
    if (data.prePayment === true || data.isDuplicate === true || data.roundBill === true) continue;
    if (["nc", "nccomp", "owner", "billdue"].includes(String(data.paymentMethod || "").toLowerCase())) continue;
    if (!String(data.billNumber || data.invoiceNumber)
      || !Number.isFinite(releaseBillTotal(data))
      || !Array.isArray(data.items)
      || !Array.isArray(data.tenders)
      || data.tenders.length === 0) continue;
    candidates.push({ snap, data, bill: releaseBillSnapshot(snap) });
  }
  candidates.sort((a, b) =>
    (b.bill.createdAtMs - a.bill.createdAtMs) || String(b.snap.id).localeCompare(String(a.snap.id)));
  if (candidates.length === 0) return null;
  const selected = candidates[0];
  const paidAtMs = releaseMillis(paidAt);
  if (!selected.bill.createdAtMs
      || (paidAtMs && selected.bill.createdAtMs + 1000 < paidAtMs)) {
    throw Object.assign(
      new Error("Final bill is still syncing. Wait for the settled invoice and try Release again."),
      { status: 409, reason: "final_bill_pending" },
    );
  }
  return selected;
}

function releaseExpectedTenders(reservation) {
  const amountPaid = Math.max(0, releaseNumber(reservation.amountPaid));
  const walletPaid = Math.max(0, releaseNumber(reservation.walletPaidAmount));
  const expected = {};
  if (walletPaid > 1 && !releaseAddTender(expected, "wallet", walletPaid)) return null;
  const nonWallet = Math.max(0, amountPaid - walletPaid);
  const splits = Array.isArray(reservation.paymentSplits) ? reservation.paymentSplits : [];
  if (splits.length > 0) {
    for (const split of splits) {
      if (!["cash", "card", "upi"].includes(releaseTenderMethod(split && split.method))) return null;
      if (!releaseAddTender(expected, split && split.method, split && split.amount)) return null;
    }
    const splitTotal = Object.keys(expected)
      .filter((key) => key !== "wallet")
      .reduce((sum, key) => sum + releaseNumber(expected[key]), 0);
    return releaseCloseMoney(splitTotal, nonWallet) ? expected : null;
  }
  const modeParts = String(reservation.paymentMode || "").toLowerCase().split("+");
  const method = modeParts[modeParts.length - 1] || "";
  if (!["cash", "card", "upi"].includes(releaseTenderMethod(method))) return null;
  if (nonWallet <= 1 || !releaseAddTender(expected, method, nonWallet)) return null;
  return expected;
}

function releaseOrdinarySettlement(reservation, selectedBill) {
  if (!selectedBill) {
    throw Object.assign(
      new Error("Final bill is still syncing. Wait for the settled invoice and try Release again."),
      { status: 409, reason: "final_bill_pending" },
    );
  }
  if (reservation.billStale === true) {
    throw Object.assign(
      new Error("This table has a newer order after its last bill. Print and settle the final bill before Release."),
      { status: 409, reason: "bill_stale" },
    );
  }
  const rounds = Array.isArray(reservation.tabRounds) ? reservation.tabRounds : [];
  if (rounds.some((round) => String(round && round.status || "").toLowerCase() === "preparing")) {
    throw Object.assign(
      new Error("This table has a newly ordered round. Serve/settle the final round before Release."),
      { status: 409, reason: "new_round" },
    );
  }
  const currentItems = releaseRoundItems(rounds);
  if (currentItems.length === 0
      || releaseItemFingerprint(currentItems) !== releaseItemFingerprint(selectedBill.data.items)) {
    throw Object.assign(
      new Error("Final bill items do not match the live table. Refresh and settle the latest order before Release."),
      { status: 409, reason: "order_changed" },
    );
  }
  if (!releaseCloseMoney(reservation.amountPaid, selectedBill.bill.total)) {
    throw Object.assign(
      new Error("Settled amount does not match the final invoice. Manager review required."),
      { status: 409, reason: "settlement_mismatch" },
    );
  }
  const expected = releaseExpectedTenders(reservation);
  const actual = releaseTenderMap(selectedBill.data.tenders);
  if (!expected || !actual || !releaseTendersMatch(actual, expected)) {
    throw Object.assign(
      new Error("Final invoice tenders do not match the recorded settlement."),
      { status: 409, reason: "tender_mismatch" },
    );
  }
  const walletRows = Array.isArray(reservation.walletRedemptions)
    ? reservation.walletRedemptions : [];
  const walletTotal = walletRows.reduce(
    (sum, entry) => sum + Math.max(0, releaseNumber(entry && entry.amount)), 0);
  if (!releaseCloseMoney(walletTotal, reservation.walletPaidAmount)) {
    throw Object.assign(
      new Error("Wallet redemption ledger is incomplete. Do not release this table."),
      { status: 409, reason: "wallet_mismatch" },
    );
  }
  return {
    finalInvoice: releaseBillSerial(selectedBill.data, selectedBill.snap.id),
    finalBill: selectedBill.bill,
    finalBillTotal: selectedBill.bill.total,
    settlementTenders: selectedBill.bill.tenders,
    roundFingerprint: releaseRoundFingerprint(rounds),
  };
}

// Captains may release only a genuinely unused allocation, a legacy wallet-only
// settlement, a corrected zero-balance row, or an ordinary fully settled bill.
// The browser cannot delete tableReservations under strict rules and cannot
// prove absence of activity, so the server verifies the live row plus durable
// KOT/KDS/final-bill evidence and archives/deletes atomically.
const releaseUnusedAllocatedTable = functionsV1
  .region("asia-south1")
  .https.onRequest(async (req, res) => {
    setCors(res);
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }
    if (req.method !== "POST") { res.status(405).json({ ok: false, reason: "invalid_input" }); return; }
    try {
      const caller = await callerClaims(req);
      if (!caller) { res.status(403).json({ ok: false, reason: "forbidden" }); return; }
      const rosterSnap = await db.collection(ROSTER_COLLECTION).doc(String(caller.staffId)).get();
      const roster = rosterSnap.exists ? rosterSnap.data() : {};
      const roles = Array.isArray(caller.roles) ? caller.roles : [caller.role];
      const mayRelease = roles.some((r) => ["admin", "manager", "captain", "steward"].includes(String(r)))
        || roster.canCaptain === true
        || roster.canSettle === true;
      if (!mayRelease) { res.status(403).json({ ok: false, reason: "forbidden" }); return; }

      const reservationDocId = String((req.body || {}).reservationDocId || "").trim();
      if (!reservationDocId || reservationDocId.length > 300 || reservationDocId.includes("/")) {
        res.status(400).json({ ok: false, reason: "invalid_input" }); return;
      }
      const resvRef = db.collection("tableReservations").doc(reservationDocId);
      const historyRef = db.collection("tableHistory").doc(reservationDocId);
      let released = null;

      await db.runTransaction(async (tx) => {
        const resvSnap = await tx.get(resvRef);
        if (!resvSnap.exists) {
          const historySnap = await tx.get(historyRef);
          const archived = historySnap.exists ? historySnap.data() : null;
          const bookingRef = String(archived && archived.bookingRef || "");
          const markerId = bookingRef && !bookingRef.includes("/") && bookingRef.length <= 300
            ? bookingRef : reservationDocId;
          const markerSnap = await tx.get(db.collection("releasedReservations").doc(markerId));
          if (archived && String(archived.releaseReservationDocId || reservationDocId) === reservationDocId
              && markerSnap.exists
              && String(markerSnap.data().reservationDocId || reservationDocId) === reservationDocId) {
            released = { tableId: String(archived.tableId || ""), releasedAt: archived.releasedAt };
            return;
          }
          throw Object.assign(new Error("Table allocation was already released"), { status: 404, reason: "not_found" });
        }
        const reservation = resvSnap.data() || {};
        const bookingRef = String(reservation.bookingRef || "");
        // Group/corporate metadata is not itself a reason to trap a table.
        // The activity/payment checks below are the authoritative safety gate.
        if (!reservation.tableId) {
          throw Object.assign(new Error("This table requires manager release"), { status: 409, reason: "manager_release_required" });
        }

        // Keep the existing wallet-only and zero-balance predicates intact.
        // Their legacy data can legitimately have no final invoice and can
        // retain permanent KOTs after an item was corrected to zero.
        const evidenceReads = [
          tx.get(db.collection("posKOTs").where("reservationId", "==", reservationDocId).limit(1)),
          tx.get(db.collection("posKDSItems").where("reservationId", "==", reservationDocId).limit(1)),
        ];
        if (bookingRef) {
          evidenceReads.push(tx.get(db.collection("posKOTs").where("bookingRef", "==", bookingRef).limit(1)));
        }
        const evidence = await Promise.all(evidenceReads);
        const hasDurableActivity = evidence.some((snap) => !snap.empty);
        const redemptions = Array.isArray(reservation.walletRedemptions) ? reservation.walletRedemptions : [];
        const walletRedemptionTotal = redemptions.reduce(
          (sum, entry) => sum + Math.max(0, Number((entry && entry.amount) || 0)), 0);
        const amountPaid = Math.max(0, Number(reservation.amountPaid || 0));
        const walletPaidAmount = Math.max(0, Number(reservation.walletPaidAmount || 0));
        const paymentMode = String(reservation.paymentMode || "").toLowerCase();
        const billSettled = reservation.paymentStatus === "paid"
          && (!!reservation.paidAt || !!reservation.paymentMode);
        const settledByWalletOnly =
          billSettled
          && paymentMode === "wallet"
          && amountPaid > 0
          && walletPaidAmount >= amountPaid - 1
          && walletRedemptionTotal >= amountPaid - 1
          && (!Array.isArray(reservation.paymentSplits) || reservation.paymentSplits.length === 0)
          && reservation.movedToBillDue !== true
          && reservation.billDuePartial !== true
          && reservation.complimentary !== true;
        const managerDisposition = paymentMode === "owner"
          || paymentMode === "nccomp"
          || paymentMode === "billdue"
          || paymentMode === "aggregator"
          || paymentMode === "zomato"
          || paymentMode === "swiggy"
          || paymentMode === "eazydiner"
          || reservation.ownerTab === true
          || reservation.complimentary === true
          || reservation.movedToBillDue === true
          || reservation.billDuePartial === true;
        // The browser's mode filter is only UX. Enforce the same narrow
        // ordinary-tender scope here for direct authenticated requests.
        const supportedOrdinaryMode =
          /^(?:wallet\+)?(?:cash|card|upi|split:(?:cash|card|upi)(?:\+(?:cash|card|upi))*)$/.test(paymentMode.trim());
        const ordinarySettlement =
          billSettled && supportedOrdinaryMode && !settledByWalletOnly && !managerDisposition;
        const hasReservationActivity =
          (Array.isArray(reservation.tabRounds) && reservation.tabRounds.length > 0)
          || Number(reservation.tabTotal || 0) > 0
          || redemptions.length > 0
          || Number(reservation.billPrintCount || 0) > 0
          || !!reservation.paidAt
          || !!reservation.paymentMode
          || reservation.status === "voided"
          || reservation.billStale === true;
        const rounds = Array.isArray(reservation.tabRounds) ? reservation.tabRounds : [];
        const hasCurrentItems = rounds.some((round) =>
          Array.isArray(round && round.items)
          && round.items.some((item) => Number((item && item.qty) || 0) > 0));
        const fullyVoidedZeroBalance =
          !hasCurrentItems
          && Number(reservation.tabTotal || 0) <= 0
          && amountPaid <= 0
          && walletPaidAmount <= 0
          && walletRedemptionTotal <= 0
          && reservation.movedToBillDue !== true
          && reservation.billDuePartial !== true
          && reservation.paymentStatus !== "paid";
        const genuinelyUnused = !hasDurableActivity && !hasReservationActivity;
        let settlement = null;
        let finalBill = null;
        if (ordinarySettlement) {
          const billSnaps = await tx.get(
            db.collection("posKOTs").where("reservationId", "==", reservationDocId).limit(500));
          // A bounded query that fills its bound is not proof of the final
          // invoice: Firestore may have hidden a newer bill/order behind the
          // arbitrary result set. Fail closed and make the captain retry after
          // the venue's journal is compacted/settled.
          if ((billSnaps.docs || []).length >= 500) {
            throw Object.assign(
              new Error("Settlement evidence is still syncing. Wait and try Release again."),
              { status: 409, reason: "bill_evidence_overflow" },
            );
          }
          finalBill = releaseFinalBill(billSnaps, reservationDocId, bookingRef, reservation.paidAt);
          settlement = releaseOrdinarySettlement(reservation, finalBill);
        }
        if (!genuinelyUnused && !settledByWalletOnly && !ordinarySettlement && !fullyVoidedZeroBalance) {
          throw Object.assign(new Error("This table is not empty or fully settled by wallet redemption"), {
            status: 409, reason: "table_has_activity",
          });
        }

        const releasedAt = new Date().toISOString();
        const releasedBy = String(caller.staffName || roster.name || caller.staffId || "Captain").slice(0, 100);
        const releaseReason = settledByWalletOnly
          ? "wallet-only-settled"
          : ordinarySettlement ? "fully-settled"
            : fullyVoidedZeroBalance ? "fully-voided-zero-balance" : "unused-allocation";
        const evidenceId = settlement
          ? `settlement-${sha256Hex(`${reservationDocId}:${settlement.finalInvoice}`).slice(0, 48)}`
          : null;
        const evidenceRef = evidenceId
          ? db.collection("posSettlementEvidence").doc(evidenceId) : null;
        const markerId = bookingRef && !bookingRef.includes("/") && bookingRef.length <= 300
          ? bookingRef : reservationDocId;
        const markerRef = db.collection("releasedReservations").doc(markerId);
        const markerSnap = await tx.get(markerRef);
        if (markerSnap.exists
            && markerSnap.data().reservationDocId
            && String(markerSnap.data().reservationDocId) !== reservationDocId) {
          throw Object.assign(new Error("Release marker belongs to another reservation. Manager review required."), {
            status: 409, reason: "marker_collision",
          });
        }
        const oldHistory = await tx.get(historyRef);
        if (oldHistory.exists) {
          throw Object.assign(new Error("A different archive already uses this reservation. Manager review required."), {
            status: 409, reason: "archive_collision",
          });
        }
        let evidenceSnap = null;
        if (evidenceRef) evidenceSnap = await tx.get(evidenceRef);
        if (evidenceSnap && evidenceSnap.exists
            && (String(evidenceSnap.data().reservationDocId || "") !== reservationDocId
              || String(evidenceSnap.data().roundFingerprint || "") !== String(settlement.roundFingerprint || "")
              || String(evidenceSnap.data().finalInvoiceNumber || "") !== String(settlement.finalInvoice || ""))) {
          throw Object.assign(new Error("Settlement evidence identity collision. Manager review required."), {
            status: 409, reason: "evidence_collision",
          });
        }
        const originalCaptain = String(reservation.captainName || "");
        const archive = {
          ...reservation,
          releaseReservationDocId: reservationDocId,
          releasedAt,
          sessionDuration: reservation.bookedAt
            ? Math.round((Date.now() - new Date(reservation.bookedAt).getTime()) / 60000)
            : null,
          // A captain may release another captain's table. Keep financial
          // attribution and record the releaser independently.
          captainName: originalCaptain || releasedBy,
          originalCaptainName: originalCaptain || null,
          releasedBy,
          releasedByStaffId: String(caller.staffId),
          releaseReason,
          ...(settlement ? {
            settlementEvidenceId: evidenceId,
            finalInvoiceNumber: settlement.finalInvoice,
            finalBillTotal: settlement.finalBillTotal,
            settlementTenders: settlement.settlementTenders,
            releaseRoundFingerprint: settlement.roundFingerprint,
          } : {}),
        };
        if (evidenceRef && (!evidenceSnap || !evidenceSnap.exists)) {
          tx.create(evidenceRef, {
            evidenceVersion: 1,
            evidenceId,
            reservationDocId,
            bookingRef,
            tableId: String(reservation.tableId || ""),
            releaseReason,
            finalInvoiceNumber: settlement.finalInvoice,
            finalBill: settlement.finalBill,
            roundFingerprint: settlement.roundFingerprint,
            amountPaid,
            walletPaidAmount,
            paymentMode,
            paymentSplits: Array.isArray(reservation.paymentSplits) ? reservation.paymentSplits : [],
            paidAt: reservation.paidAt || null,
            settledBy: reservation.settledBy || reservation.captainName || null,
            captainName: originalCaptain || null,
            releasedBy,
            releasedByStaffId: String(caller.staffId),
            billPrintLog: Array.isArray(reservation.billPrintLog) ? reservation.billPrintLog : [],
            discountOverrideLog: Array.isArray(reservation.discountOverrideLog)
              ? reservation.discountOverrideLog : [],
            voidLog: Array.isArray(reservation.voidLog) ? reservation.voidLog : [],
            sourceTableReservationPath: `tableReservations/${reservationDocId}`,
            finalBillPath: `posKOTs/${finalBill.snap.id}`,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
          });
        }
        tx.set(historyRef, archive);
        tx.set(markerRef, {
          reservationDocId,
          bookingRef,
          tableId: String(reservation.tableId || ""),
          floorLabel: String(reservation.floorLabel || reservation.floor || ""),
          releasedAt,
          releasedBy,
          releasedByStaffId: String(caller.staffId),
          releaseReason,
          ...(evidenceId ? { settlementEvidenceId: evidenceId } : {}),
        });
        tx.delete(resvRef);
        released = { tableId: String(reservation.tableId), releasedAt };
      });

      functionsV1.logger.info("releaseUnusedAllocatedTable completed", {
        staffId: String(caller.staffId),
        reservationDocId,
        tableId: released.tableId,
      });
      res.json({ ok: true, ...released });
    } catch (error) {
      const status = Number(error && error.status) || 500;
      const reason = String((error && error.reason) || "error");
      if (status >= 500) functionsV1.logger.error("releaseUnusedAllocatedTable failed", { code: reason });
      res.status(status).json({
        ok: false,
        reason,
        error: status < 500 ? String(error.message || "Release failed") : "Table release service unavailable",
      });
    }
  });

const STAFF_MUTABLE_FIELDS = new Set([
  "name", "phone", "role", "roles", "active", "canSettle", "canRedeem",
  "canWalletScan", "kdsAccess", "menuAccess", "eventsAccess", "canSettleBillDue",
]);
const AUTH_FIELDS = [
  "active", "role", "roles", "canSettle", "canRedeem", "canWalletScan", "kdsAccess",
  "menuAccess", "eventsAccess", "canSettleBillDue",
];
function normalizedAuthValue(field, data) {
  if (field === "roles") return Array.isArray(data.roles) ? [...data.roles].map(String).sort() : [];
  if (field === "active") return data.active !== false;
  if (field === "role") return String(data.role || "hostess");
  if (field === "kdsAccess") return data.kdsAccess == null ? null : String(data.kdsAccess);
  return data[field] === true;
}
function authFieldsChanged(before, after) {
  return AUTH_FIELDS.some((field) =>
    JSON.stringify(normalizedAuthValue(field, before))
      !== JSON.stringify(normalizedAuthValue(field, after)));
}

const manageStaffAccess = functionsV1.region("asia-south1").https.onRequest(async (req, res) => {
  setCors(res);
  if (req.method === "OPTIONS") { res.status(204).send(""); return; }
  if (req.method !== "POST") { res.status(405).json({ ok: false, reason: "invalid_input" }); return; }
  try {
    const caller = await callerClaims(req);
    if (!caller || (caller.mgr !== true && caller.boss !== true)) {
      res.status(403).json({ ok: false, reason: "forbidden" }); return;
    }
    const body = req.body || {};
    const operation = body.operation;
    const target = String(body.targetEmpId || "").trim().toUpperCase();
    if (!["create", "update", "delete"].includes(String(operation))
        || !/^[A-Z0-9]{4,12}$/.test(target) || target === MANAGER_PIN_DOC) {
      res.status(400).json({ ok: false, reason: "invalid_input" }); return;
    }
    const supplied = body.profile && typeof body.profile === "object" ? body.profile : {};
    if (Object.keys(supplied).some((key) => !STAFF_MUTABLE_FIELDS.has(key))) {
      res.status(400).json({ ok: false, reason: "invalid_input" }); return;
    }
    const clean = {};
    for (const [key, value] of Object.entries(supplied)) if (value !== undefined) clean[key] = value;
    if (("role" in clean && typeof clean.role !== "string")
        || ("roles" in clean && (!Array.isArray(clean.roles)
          || clean.roles.some((role) => typeof role !== "string")))) {
      res.status(400).json({ ok: false, reason: "invalid_input" }); return;
    }
    const ref = db.collection(ROSTER_COLLECTION).doc(target);
    let revoke = false;
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const before = snap.exists ? snap.data() : null;
      if (operation === "create") {
        if (before) return "existed";
        const after = { ...clean, active: clean.active !== false };
        if (caller.boss !== true && isMgr(publicProfile(target, after))) throw new Error("forbidden");
        tx.create(ref, {
          ...after, authVersion: 1,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedBy: String(caller.staffId),
        });
        return "created";
      }
      if (!before) throw new Error("not_found");
      const current = publicProfile(target, before);
      const after = { ...before, ...clean };
      const desired = publicProfile(target, after);
      if (caller.boss !== true && (isMgr(current) || isMgr(desired))) throw new Error("forbidden");
      if (operation === "delete") { tx.delete(ref); revoke = true; return "deleted"; }
      const changed = authFieldsChanged(before, after);
      const currentVersion = Number.isInteger(before.authVersion) ? Number(before.authVersion) : 0;
      tx.update(ref, {
        ...clean, ...(changed ? { authVersion: currentVersion + 1 } : {}),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: String(caller.staffId),
      });
      revoke = changed;
      return "updated";
    });
    if (revoke) await admin.auth().revokeRefreshTokens(target).catch(() => {});
    res.json({ ok: true, result });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "error";
    if (reason === "forbidden") { res.status(403).json({ ok: false, reason }); return; }
    if (reason === "not_found") { res.status(404).json({ ok: false, reason: "invalid_input" }); return; }
    functionsV1.logger.error("manageStaffAccess failed", { code: "internal" });
    res.status(500).json({ ok: false, reason: "error" });
  }
});

const enforceStaffAuthVersion = functionsV1.region("asia-south1")
  .firestore.document(`${ROSTER_COLLECTION}/{staffId}`)
  .onWrite(async (change, context) => {
    const staffId = String(context.params.staffId || "");
    if (!staffId || staffId === MANAGER_PIN_DOC) return;
    if (!change.after.exists) {
      await admin.auth().revokeRefreshTokens(staffId).catch(() => {});
      return;
    }
    if (!change.before.exists) {
      const after = change.after.data();
      if (!Number.isInteger(after.authVersion)) await change.after.ref.update({ authVersion: 1 });
      return;
    }
    const before = change.before.data();
    const after = change.after.data();
    if (!authFieldsChanged(before, after)) return;
    const beforeVersion = Number.isInteger(before.authVersion) ? Number(before.authVersion) : 0;
    const afterVersion = Number.isInteger(after.authVersion) ? Number(after.authVersion) : 0;
    if (afterVersion <= beforeVersion) {
      await change.after.ref.update({ authVersion: beforeVersion + 1 });
    }
    await admin.auth().revokeRefreshTokens(staffId).catch(() => {});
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
      if (!STAFF_PIN_SALT) {
        functionsV1.logger.error("migrateStaffPins unavailable", { code: "missing_staff_pin_salt" });
        res.status(503).json({ ok: false, reason: "service_unavailable" });
        return;
      }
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
    } catch {
      functionsV1.logger.error("migrateStaffPins failed", { code: "internal" });
      res.status(500).json({ ok: false, reason: "error" });
    }
  });

const migrateStaffAuthVersions = functionsV1.region("asia-south1").https.onRequest(async (req, res) => {
  setCors(res);
  if (req.method === "OPTIONS") { res.status(204).send(""); return; }
  if (req.method !== "POST") { res.status(405).json({ ok: false, reason: "invalid_input" }); return; }
  try {
    const caller = await callerClaims(req, true);
    if (!caller || caller.boss !== true) {
      res.status(403).json({ ok: false, reason: "forbidden" }); return;
    }
    const roster = await db.collection(ROSTER_COLLECTION).get();
    let initialized = 0;
    for (const snap of roster.docs) {
      if (snap.id === MANAGER_PIN_DOC || Number.isInteger(snap.data().authVersion)) continue;
      await snap.ref.update({
        authVersion: 1,
        authVersionMigratedAt: admin.firestore.FieldValue.serverTimestamp(),
        authVersionMigratedBy: String(caller.staffId),
      });
      await admin.auth().revokeRefreshTokens(snap.id).catch(() => {});
      initialized++;
    }
    res.json({ ok: true, initialized });
  } catch {
    functionsV1.logger.error("migrateStaffAuthVersions failed", { code: "internal" });
    res.status(500).json({ ok: false, reason: "error" });
  }
});

// Boss/admin/manager-only historical bill read. Strict Firestore rules keep
// financial collections out of the browser; this function returns only the
// bounded fields needed to reproduce the original printed bill.
function billString(value, max = 160) {
  return String(value == null ? "" : value).slice(0, max);
}
function billNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}
function billCreatedAtMs(value) {
  if (value && typeof value.toMillis === "function") return value.toMillis();
  const ms = new Date(value || "").getTime();
  return Number.isFinite(ms) ? ms : null;
}
function safeItems(value) {
  return (Array.isArray(value) ? value : []).slice(0, 200).map((item) => ({
    n: billString(item && item.n, 160),
    p: billNumber(item && item.p),
    qty: billNumber(item && item.qty),
    ...((item && (item.t === "food" || item.t === "drink")) ? { t: item.t } : {}),
    ...((item && typeof item.alc === "boolean") ? { alc: item.alc } : {}),
  }));
}
function safeAmounts(value) {
  const a = value && typeof value === "object" ? value : {};
  return {
    subtotal: billNumber(a.subtotal), serviceCharge: billNumber(a.serviceCharge),
    cgst: billNumber(a.cgst), sgst: billNumber(a.sgst),
    discount: billNumber(a.discount), roundOff: billNumber(a.roundOff),
    total: billNumber(a.total),
    ...(Number.isFinite(Number(a.happyHourDiscount)) ? { happyHourDiscount: Number(a.happyHourDiscount) } : {}),
    ...(Number.isFinite(Number(a.discountPct)) ? { discountPct: Number(a.discountPct) } : {}),
  };
}
function printedBillDto(id, data) {
  const d = data || {};
  const destination = Array.isArray(d.destinations) ? String(d.destinations[0] || "") : "";
  const tabletFloor = ["ground", "first", "rooftop"].includes(d.tabletFloor)
    ? d.tabletFloor
    : destination.startsWith("gf") ? "ground"
      : destination.startsWith("rt") ? "rooftop"
        : destination.startsWith("ff") ? "first" : null;
  return {
    id: billString(id, 320), billNumber: billString(d.billNumber, 80),
    tableId: billString(d.tableId, 80), floorLabel: billString(d.floorLabel, 100),
    customerName: billString(d.customerName, 160),
    partySize: typeof d.partySize === "number" ? d.partySize : null,
    staff: billString(d.staff, 120), items: safeItems(d.items),
    amounts: safeAmounts(d.amounts), paymentMethod: billString(d.paymentMethod, 40),
    tenders: Array.isArray(d.tenders) && d.tenders.length
      ? d.tenders.slice(0, 20).map((t) => ({ method: billString(t && t.method, 40), amount: billNumber(t && t.amount) }))
      : null,
    isDuplicate: d.isDuplicate === true, roundBill: d.roundBill === true,
    approvedBy: billString(d.approvedBy, 120), notes: billString(d.notes, 500),
    time: billString(d.time, 80), createdAtMs: billCreatedAtMs(d.createdAt),
    tabletFloor,
  };
}
function ledgerBillDto(id, data, fallbackSerial) {
  const d = data || {};
  const items = safeItems(d.items);
  const subtotal = billNumber(d.subtotal) || items.reduce((sum, item) => sum + item.p * item.qty, 0);
  const serviceCharge = billNumber(d.serviceCharge);
  const tax = billNumber(d.tax);
  const total = billNumber(d.totalBill) || subtotal + serviceCharge + tax;
  return {
    id: `billdue:${billString(id, 300)}`,
    billNumber: billString(d.ncInvoiceNumber || fallbackSerial, 80),
    tableId: "NC", floorLabel: billString(`NC · ${String(d.role || d.kind || "").toUpperCase()}`, 100),
    customerName: billString(d.customerName, 160), partySize: null,
    staff: billString(d.staff, 120), items,
    amounts: { subtotal, serviceCharge, cgst: tax / 2, sgst: tax / 2, discount: 0, roundOff: 0, total },
    paymentMethod: billString(d.paymentMethod || "NC", 40).toUpperCase(),
    tenders: null, isDuplicate: false, roundBill: false,
    approvedBy: billString(d.approvedBy, 120), notes: "", time: "",
    createdAtMs: billCreatedAtMs(d.createdAt), tabletFloor: null,
  };
}
function billCandidates(raw) {
  const values = new Set([raw, raw.toUpperCase()]);
  if (/^\d{1,5}$/.test(raw)) {
    const now = new Date();
    const month = Number(new Intl.DateTimeFormat("en", { timeZone: "Asia/Kolkata", month: "numeric" }).format(now));
    const year = Number(new Intl.DateTimeFormat("en", { timeZone: "Asia/Kolkata", year: "numeric" }).format(now));
    const fyStart = month >= 4 ? year : year - 1;
    for (const y of [fyStart, fyStart - 1]) {
      const suffix = String((y + 1) % 100).padStart(2, "0");
      values.add(`HOD/${y}-${suffix}/${raw.padStart(5, "0")}`);
      const compact = String(y).slice(2) + suffix;
      values.add(`NC${compact}${raw.padStart(3, "0")}`);
      if (raw.length > 3) values.add(`NC${compact}${raw}`);
    }
  }
  return Array.from(values).slice(0, 10);
}
function operationalNightBounds(night) {
  const start = new Date(`${night}T01:30:00.000Z`);
  return {
    start: admin.firestore.Timestamp.fromDate(start),
    end: admin.firestore.Timestamp.fromMillis(start.getTime() + 24 * 60 * 60 * 1000),
  };
}

const searchPrintedBills = functionsV1.region("asia-south1").https.onRequest(async (req, res) => {
  setCors(res);
  if (req.method === "OPTIONS") { res.status(204).send(""); return; }
  if (req.method !== "POST") { res.status(405).json({ ok: false, reason: "invalid_input" }); return; }
  try {
    const caller = await callerClaims(req);
    const roles = caller ? (Array.isArray(caller.roles) ? caller.roles : [caller.role]) : [];
    if (!caller || !roles.some((role) => ["boss", "admin", "manager"].includes(String(role)))) {
      res.status(403).json({ ok: false, reason: "forbidden" }); return;
    }
    const body = req.body || {};
    const raw = String(body.query || "").trim();
    const night = String(body.night || "").trim();
    if (raw.length > 100 || (night && !/^\d{4}-\d{2}-\d{2}$/.test(night)) || (!raw && !night)) {
      res.status(400).json({ ok: false, reason: "invalid_input" }); return;
    }
    const results = new Map();
    if (night) {
      const bounds = operationalNightBounds(night);
      const [prints, ledger] = await Promise.all([
        db.collection("posKOTs").where("createdAt", ">=", bounds.start)
          .where("createdAt", "<", bounds.end).limit(500).get(),
        db.collection("billDue").where("night", "==", night).limit(100).get(),
      ]);
      const term = raw && raw.toUpperCase() !== "NC" ? raw.toLowerCase() : "";
      prints.docs.forEach((snap) => {
        const data = snap.data();
        if (data.kind !== "bill" || data.tableId !== "NC") return;
        const bill = printedBillDto(snap.id, data);
        const hay = `${bill.customerName} ${bill.approvedBy} ${bill.billNumber}`.toLowerCase();
        if (!term || hay.includes(term)) results.set(bill.billNumber || bill.id, bill);
      });
      ledger.docs.forEach((snap) => {
        const bill = ledgerBillDto(snap.id, snap.data());
        if (!bill.billNumber || results.has(bill.billNumber)) return;
        const hay = `${bill.customerName} ${bill.approvedBy} ${bill.billNumber}`.toLowerCase();
        if (!term || hay.includes(term)) results.set(bill.billNumber, bill);
      });
    } else {
      const candidates = billCandidates(raw);
      const ncCandidates = candidates.filter((value) => /^NC\d{4,}$/i.test(value));
      const [printSnaps, ledgerSnaps] = await Promise.all([
        Promise.all(candidates.map((value) =>
          db.collection("posKOTs").where("billNumber", "==", value).limit(10).get())),
        Promise.all(ncCandidates.map((value) =>
          db.collection("billDue").where("ncInvoiceNumber", "==", value.toUpperCase()).limit(10).get())),
      ]);
      printSnaps.forEach((snap) => snap.docs.forEach((doc) => {
        if (doc.data().kind === "bill") results.set(doc.id, printedBillDto(doc.id, doc.data()));
      }));
      ledgerSnaps.forEach((snap, index) => snap.docs.forEach((doc) => {
        const bill = ledgerBillDto(doc.id, doc.data(), ncCandidates[index]);
        if (![...results.values()].some((item) => item.billNumber === bill.billNumber)) results.set(bill.id, bill);
      }));
      const looksLikeName = /[a-z]/i.test(raw) && !/^(HOD|NC\d)/i.test(raw);
      const ncQuery = /^nc/i.test(raw);
      if (results.size === 0 && (looksLikeName || ncQuery)) {
        const recent = await db.collection("posKOTs").orderBy("createdAt", "desc").limit(500).get();
        const digits = raw.replace(/\D/g, "");
        recent.docs.forEach((doc) => {
          if (doc.data().kind !== "bill" || doc.data().tableId !== "NC") return;
          const bill = printedBillDto(doc.id, doc.data());
          const hay = `${bill.customerName} ${bill.approvedBy} ${bill.billNumber}`.toLowerCase();
          if (raw.toUpperCase() === "NC" || hay.includes(raw.toLowerCase())
              || (digits.length >= 3 && bill.billNumber.replace(/\D/g, "").includes(digits))) {
            results.set(bill.id, bill);
          }
        });
        if (ncQuery && results.size === 0) {
          recent.docs.forEach((doc) => {
            if (doc.data().kind === "bill" && doc.data().tableId === "NC") {
              results.set(doc.id, printedBillDto(doc.id, doc.data()));
            }
          });
        }
      }
    }
    const bills = Array.from(results.values())
      .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
      .slice(0, night ? 100 : 40);
    res.json({ ok: true, bills });
  } catch (error) {
    functionsV1.logger.error("searchPrintedBills failed", { code: "internal", error: String(error && error.message || error) });
    res.status(500).json({ ok: false, reason: "error" });
  }
});

module.exports = {
  bootstrapStaffAuth, staffLogin, setStaffPin, setManagerPin, redeemTableWallet, releaseUnusedAllocatedTable, manageStaffAccess, enforceStaffAuthVersion,
  migrateStaffPins, migrateStaffAuthVersions, searchPrintedBills,
};
