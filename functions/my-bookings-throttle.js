// ═══════════════════════════════════════════════════════════════════════════
// HOD — My Bookings lookup rate limiter (VAPT finding #2 fix)
// Copy into: hod-tickets functions folder (next to index.js) as
//            my-bookings-throttle.js
// Then wire it into the EXISTING myBookingsLookup handler — see README.md
// in this folder for the exact 10 lines to add. Do NOT rewrite the lookup
// itself; it works. This module only adds abuse throttling around it.
//
// What it stops: unlimited phone-number enumeration. Before this, anyone
// could script thousands of lookups and harvest guest names/booking details.
// After this, a device is limited to 30 lookups/hour and any single phone
// number can be queried at most 12 times/hour across ALL devices. A real
// guest re-checking their own booking never comes close to these limits
// (the site also caches results for 5 minutes client-side).
//
// Storage: Firestore collection `myBookingsThrottle` (auto-created).
// Doc IDs are sha256 hashes — no raw IPs or phone numbers are stored.
// ═══════════════════════════════════════════════════════════════════════════

const crypto = require("crypto");

const THROTTLE_COLLECTION = "myBookingsThrottle";
const WINDOW_MS = 60 * 60 * 1000; // 1 hour rolling window
const MAX_PER_IP = 30;            // lookups per IP per window
const MAX_PER_PHONE = 12;         // lookups per phone per window (all IPs)

function _hash(s) {
  return crypto.createHash("sha256").update(String(s)).digest("hex").slice(0, 40);
}

function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"] || "";
  return (fwd.split(",")[0] || req.ip || "unknown").trim().slice(0, 64);
}

async function _bump(db, key, max) {
  const ref = db.collection(THROTTLE_COLLECTION).doc(key);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const now = Date.now();
    let firstAt = now;
    let count = 0;
    if (snap.exists) {
      const d = snap.data() || {};
      if (now - (d.firstAt || 0) <= WINDOW_MS) {
        firstAt = d.firstAt || now;
        count = d.count || 0;
      }
    }
    if (count >= max) {
      return { blocked: true, retryAfterSec: Math.ceil((firstAt + WINDOW_MS - now) / 1000) };
    }
    tx.set(ref, { firstAt, count: count + 1, updatedAt: now }, { merge: false });
    return { blocked: false, retryAfterSec: 0 };
  });
}

/**
 * Call at the TOP of the myBookingsLookup handler, after parsing `phone`.
 * @param db     admin.firestore()
 * @param req    the Express request (for the caller's IP)
 * @param phone10  the normalized 10-digit phone being looked up
 * @returns {Promise<{blocked: boolean, retryAfterSec: number}>}
 */
async function lookupThrottle(db, req, phone10) {
  const ipKey = "ip_" + _hash(clientIp(req));
  const phKey = "ph_" + _hash(String(phone10 || ""));
  const ip = await _bump(db, ipKey, MAX_PER_IP);
  if (ip.blocked) return ip;
  return _bump(db, phKey, MAX_PER_PHONE);
}

module.exports = { lookupThrottle };
