// ════════════════════════════════════════════════════════════════════════
// HOD — Rotating Manager PIN (2026-07-03, Khushi request)
//
// The Manager PIN used to be a hard-coded sha256("8888") constant duplicated
// across 8 pages. Khushi (owner) wants to be able to CHANGE it herself —
// owner-only, WhatsApp-OTP-verified (AdminPage → Staff tab card).
//
// Storage: posStaff/managerPinConfig  { pinHash, pinUpdatedAt, pinUpdatedBy }
//  • posStaff client writes are PROVEN under the live Firestore rules
//    (staff edits work in prod) — no rules change needed.
//  • The doc has NO `name` field, so subscribeToStaff's orderBy("name")
//    NEVER surfaces it in any staff list (Firestore drops docs missing the
//    orderBy field). It has no `pin` field either, so staff-PIN login and
//    verifyManagerPin (staff-roster path) can never match it.
//
// Fail-open contract (venue floor must never be blocked):
//  • Doc unset / unreadable and no cache → DEFAULT 8888 still works.
//  • Once a rotated hash has been seen, it's cached in localStorage so a
//    reload on bad wifi keeps enforcing the ROTATED pin (default stops
//    working the moment any tablet has seen the rotation).
//  • On a mismatch we force ONE fresh re-fetch (bounded, 1 read) in case the
//    pin was rotated seconds ago on another device.
// ════════════════════════════════════════════════════════════════════════

import { doc, getDoc, setDoc, serverTimestamp, Timestamp } from "firebase/firestore";
import { db } from "./firebase";
import { sha256 } from "./firestore-hod";
// 🆕 2026-07-07 Path A — under VITE_STAFF_AUTH=1 every manager-PIN check is
// verified SERVER-SIDE (staffLogin cloud function, requireManager mode) and
// the check becomes FAIL-CLOSED: no server confirmation → no approval. The
// server accepts the venue-wide Manager PIN *or* any active manager/admin
// staffer's personal PIN (superset of the legacy behaviour).
import { STAFF_AUTH_ENABLED, serverVerifyManagerPin } from "./staff-auth";

// sha256("8888") — the historical hard-coded Manager PIN.
export const DEFAULT_MANAGER_PIN_HASH =
  "2926a2731f4b312c08982cacf8061eb14bf65c1a87cc5d70e864e079c6220731";

const PIN_DOC_PATH = ["posStaff", "managerPinConfig"] as const;
const LS_KEY = "hod_mgr_pin_hash_v1";
const TTL_MS = 5 * 60 * 1000; // re-read at most every 5 min per tablet

let cachedHash: string | null = null; // null = never loaded this session
let fetchedAt = 0;
let inflight: Promise<string> | null = null;

function lsGet(): string | null {
  try {
    const v = localStorage.getItem(LS_KEY);
    return v && /^[0-9a-f]{64}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}
function lsSet(h: string): void {
  try { localStorage.setItem(LS_KEY, h); } catch {}
}

/** Best-known active hash WITHOUT any network read (session cache →
 *  localStorage → default). */
function bestKnownHash(): string {
  return cachedHash || lsGet() || DEFAULT_MANAGER_PIN_HASH;
}

/** Fetch the active hash (one-shot getDoc, TTL-cached, single-flight).
 *  Fail-open: any error returns the best-known cached value. */
async function loadActiveHash(force = false): Promise<string> {
  const now = Date.now();
  if (!force && cachedHash && now - fetchedAt < TTL_MS) return cachedHash;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const snap = await getDoc(doc(db, PIN_DOC_PATH[0], PIN_DOC_PATH[1]));
      const raw = snap.exists() ? (snap.data() as Record<string, unknown>).pinHash : null;
      const h = typeof raw === "string" && /^[0-9a-f]{64}$/.test(raw) ? raw : DEFAULT_MANAGER_PIN_HASH;
      cachedHash = h;
      fetchedAt = Date.now();
      lsSet(h);
      return h;
    } catch {
      // Fail-open: keep enforcing whatever we last knew (or the default).
      return bestKnownHash();
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** Verify an ALREADY-HASHED candidate against the active Manager PIN hash.
 *  For call sites that pre-compute `h = await sha256(pin)`. Never throws. */
export async function checkManagerPinHash(h: string): Promise<boolean> {
  if (!h) return false;
  const active = await loadActiveHash();
  if (h === active) return true;
  // Maybe rotated moments ago on another tablet — one forced refresh.
  if (Date.now() - fetchedAt > 5000) {
    const fresh = await loadActiveHash(true);
    return h === fresh;
  }
  return false;
}

/** Verify a raw typed PIN against the active Manager PIN. Never throws.
 *  Path A (VITE_STAFF_AUTH=1): server-verified + fail-closed. */
export async function checkManagerPin(pin: string): Promise<boolean> {
  const v = (pin || "").trim();
  if (!v) return false;
  if (STAFF_AUTH_ENABLED) {
    try {
      const res = await serverVerifyManagerPin(v);
      return res.ok;
    } catch {
      return false; // fail-closed under server auth
    }
  }
  try {
    return await checkManagerPinHash(await sha256(v));
  } catch {
    return false;
  }
}

export interface ManagerPinInfo {
  custom: boolean;            // false = still the default 8888
  updatedAtMs: number | null;
  updatedBy: string | null;
}

/** Fresh read for the owner card (1 read, on-demand only). Fail-open →
 *  reports best-known state. */
export async function getManagerPinInfo(): Promise<ManagerPinInfo> {
  try {
    const snap = await getDoc(doc(db, PIN_DOC_PATH[0], PIN_DOC_PATH[1]));
    if (!snap.exists()) return { custom: false, updatedAtMs: null, updatedBy: null };
    const d = snap.data() as Record<string, unknown>;
    const raw = typeof d.pinHash === "string" ? d.pinHash : null;
    const ts = d.pinUpdatedAt instanceof Timestamp ? d.pinUpdatedAt.toMillis() : null;
    const custom = !!raw && /^[0-9a-f]{64}$/.test(raw) && raw !== DEFAULT_MANAGER_PIN_HASH;
    if (raw) { cachedHash = /^[0-9a-f]{64}$/.test(raw) ? raw : cachedHash; fetchedAt = Date.now(); if (cachedHash) lsSet(cachedHash); }
    return { custom, updatedAtMs: ts, updatedBy: typeof d.pinUpdatedBy === "string" ? d.pinUpdatedBy : null };
  } catch {
    const known = bestKnownHash();
    return { custom: known !== DEFAULT_MANAGER_PIN_HASH, updatedAtMs: null, updatedBy: null };
  }
}

/** OWNER-ONLY (UI-gated + OTP-gated at the call site): rotate the Manager
 *  PIN venue-wide. Throws on write failure so the card can show the error. */
export async function setManagerPin(newPin: string, updatedBy: string): Promise<void> {
  const v = (newPin || "").trim();
  if (!/^\d{4}$/.test(v)) throw new Error("PIN must be exactly 4 digits.");
  const h = await sha256(v);
  await setDoc(
    doc(db, PIN_DOC_PATH[0], PIN_DOC_PATH[1]),
    { pinHash: h, pinUpdatedAt: serverTimestamp(), pinUpdatedBy: updatedBy || "owner" },
    { merge: true },
  );
  cachedHash = h;
  fetchedAt = Date.now();
  lsSet(h);
}
