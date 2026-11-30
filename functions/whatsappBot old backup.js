/**
 * HOD WhatsApp Booking Bot — v3.3 (WEEKEND RULES + TWO-PATH OFFER)
 * 2026-05-18 — Khushi: weekend stags ALWAYS pay (no guestlist), after 9PM
 *                       even couples pay. Always offer guest BOTH options:
 *                       (a) here's the booking link, book it yourself, OR
 *                       (b) share details here and I'll book for you.
 *                       Either path → official WhatsApp template fires (same
 *                       as hodclub.in) with payment/wallet link.
 *
 * Design:
 *   - Gemini chats naturally, extracts details turn-by-turn (no rigid forms)
 *   - Smart intent detection: ticket vs table vs guestlist (asks ONCE if ambiguous)
 *   - Confirmation step: clean summary + "Reply YES" before writing to Firestore
 *   - Writes EXACT schemas matched to Door Mode + Admin Bookings:
 *       • tickets    → `bookings`       (matches hodclub.in/index.html schema)
 *       • tables     → `tableReservations` (customerName/partySize/date=YYYY-MM-DD)
 *       • guestlist  → `guestlist`      (entryType=guestlist_<type>)
 *   - Falls back to keyword KB if Gemini missing (graceful degrade)
 */

const { https } = require("firebase-functions/v1");
const functions = require("firebase-functions/v1");
const { onRequest } = require("firebase-functions/v2/https");
const { google } = require("googleapis");
const admin = require("firebase-admin");
const crypto = require("crypto");

if (!admin.apps.length) admin.initializeApp();

// ── SECURITY ────────────────────────────────────────────────────────────────
function verifyMetaSignature(req) {
  const appSecret = process.env.WHATSAPP_APP_SECRET;
  if (!appSecret) {
    console.error("[bot][verify] WHATSAPP_APP_SECRET missing — REJECTING all POSTs");
    return false;
  }
  const signature = req.get("x-hub-signature-256") || "";
  if (!signature.startsWith("sha256=")) return false;
  const provided = signature.slice("sha256=".length);
  const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
  const expected = crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  if (provided.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(provided, "hex"), Buffer.from(expected, "hex"));
  } catch (_) {
    return false;
  }
}

// ── CONFIG ──
const REGION = "asia-south1";
const VERIFY_TOKEN = "hod_webhook_verify_2026";
const WHATSAPP_API_VERSION = "v21.0";
const GEMINI_MODEL = "gemini-flash-latest";
const MAX_HISTORY_TURNS = 8;

// Real working Google Maps link for HOD venue (no more fake goo.gl placeholder)
const HOD_MAPS_LINK = "https://www.google.com/maps/search/?api=1&query=House+of+Dopamine+Koramangala+5th+Block+Bengaluru";

// ── WEEKEND RULES (Khushi, 18-May-2026) ────────────────────────────────────
// FRI / SAT / SUN = weekend at HOD. Rules:
//   • STAG  → NO guestlist EVER on weekends. Must pay cover.
//   • COUPLE / LADIES → guestlist FREE entry ONLY before 9 PM. After 9 PM
//                       even couples pay regular cover (ladies still free).
// Weekday (Mon-Thu) → guestlist open to all types before 9 PM as before.
function isWeekendYMD(ymd) {
  if (!ymd) return false;
  const m = String(ymd).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  // Use UTC noon to dodge IST/UTC midnight edge cases
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T12:00:00Z`);
  const dow = d.getUTCDay(); // 0=Sun ... 6=Sat
  return dow === 0 || dow === 5 || dow === 6;
}

// IST hour 0-23. Returns current hour in Asia/Kolkata. Used for the
// "guestlist FREE only before 9 PM" rule — after 21:00 IST, guestlist
// (couple / ladies) is blocked and guest is told to walk in / pay cover.
// Stag is already blocked separately by the weekend rule above.
function nowHourIST() {
  // IST = UTC+5:30 always (no DST in India)
  const utcMs = Date.now();
  const istMs = utcMs + (5 * 60 + 30) * 60 * 1000;
  return new Date(istMs).getUTCHours();
}

// Returns true if `eventDateYMD` is TODAY (operational night) AND it's
// currently >= 9 PM IST. We only block "tonight" requests; guestlist for
// a FUTURE date is still allowed up to that night.
function isPast9pmTonight(eventDateYMD) {
  if (!eventDateYMD) return false;
  if (eventDateYMD !== getOperationalNightStr()) return false;
  return nowHourIST() >= 21;
}


// functions.config() is unavailable in gen2 — fall back safely (secrets are primary).
function legacyCfg(ns, key) {
  try { return functions.config()?.[ns]?.[key]; } catch (_) { return undefined; }
}

// ── WhatsApp send ──
async function sendWhatsApp(to, message) {
  const phoneId = process.env.WHATSAPP_PHONE_ID || legacyCfg("whatsapp", "phoneid");
  const token = process.env.WHATSAPP_TOKEN || legacyCfg("whatsapp", "token");
  if (!phoneId || !token) {
    console.error("[bot][send] WHATSAPP_PHONE_ID / WHATSAPP_TOKEN missing");
    return false;
  }
  const url = `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${phoneId}/messages`;
  const body = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "text",
    text: { body: message, preview_url: true },
  };
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      const err = await r.text();
      console.error("[bot][send] failed:", r.status, err);
      return false;
    }
    return true;
  } catch (e) {
    console.error("[bot][send] network error:", e?.message || e);
    return false;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// DATE HELPERS — match POS exactly: getOperationalNightStr = YYYY-MM-DD IST
// ═══════════════════════════════════════════════════════════════════════════

function getOperationalNightStr() {
  // Match artifacts/pos-system/src/lib/utils-pos.ts EXACTLY
  // (operational night = 12pm→12pm IST, so 2am still counts as previous night)
  const now = new Date();
  const shifted = new Date(now.getTime() - 12 * 3600 * 1000);
  return shifted.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

function getOperationalNightDisplay() {
  // Human-readable version: "18 May 2026"
  const ymd = getOperationalNightStr();
  const [y, m, d] = ymd.split("-").map(Number);
  const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  return `${d} ${months[m - 1]} ${y}`;
}

function isFutureOrToday(eventDateStr) {
  if (!eventDateStr) return false;
  const s = String(eventDateStr).trim();
  const todayYMD = getOperationalNightStr();
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return isoMatch[0] >= todayYMD;
  const d = new Date(s);
  if (!isNaN(d.getTime())) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}` >= todayYMD;
  }
  return true;
}

// Convert any date the user/Gemini provides to YYYY-MM-DD (Door Mode's required format)
function normalizeDateToYMD(input) {
  if (!input) return getOperationalNightStr();
  const s = String(input).trim().toLowerCase();
  if (["tonight", "today", "aaj", "abhi"].includes(s)) return getOperationalNightStr();
  if (["tomorrow", "kal"].includes(s)) {
    const ymd = getOperationalNightStr();
    const [y, m, d] = ymd.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() + 1);
    return dt.toISOString().slice(0, 10);
  }
  // Direct ISO match
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return s;
  // "18 may", "18 may 2026", "18-05", "18/05/2026"
  const months = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12 };
  const monthMatch = s.match(/(\d{1,2})\s*(?:st|nd|rd|th)?\s*[\/\-\s]?\s*([a-z]+|\d{1,2})\s*[\/\-\s]?\s*(\d{2,4})?/);
  if (monthMatch) {
    const day = parseInt(monthMatch[1]);
    let month;
    if (/^\d+$/.test(monthMatch[2])) {
      month = parseInt(monthMatch[2]);
    } else {
      const monKey = monthMatch[2].slice(0, 3);
      month = months[monKey];
    }
    let year = monthMatch[3] ? parseInt(monthMatch[3]) : null;
    if (year && year < 100) year += 2000;
    if (!year) year = parseInt(getOperationalNightStr().slice(0, 4));
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      return `${year}-${String(month).padStart(2,"0")}-${String(day).padStart(2,"0")}`;
    }
  }
  // Fallback: try native Date parse
  const dt = new Date(s);
  if (!isNaN(dt.getTime())) return dt.toISOString().slice(0, 10);
  return getOperationalNightStr();
}

// ═══════════════════════════════════════════════════════════════════════════
// FIRESTORE HELPERS
// ═══════════════════════════════════════════════════════════════════════════

async function getLiveEvents() {
  const db = admin.firestore();
  let rawEvents = [];
  try {
    // 18-May 9:10 PM bug — was .limit(50) with no orderBy → with 61 event docs,
    // Firestore arbitrarily dropped 11 → Friday's "Circuit Night" missing → bot
    // claimed no event listed. Bump to 500 (well above any realistic count) and
    // keep the upcoming-only filter + slice(15) downstream so prompt stays small.
    const snap = await db.collection("events").where("published", "==", true).limit(500).get();
    if (!snap.empty) rawEvents = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (e) { /* fall through */ }
  if (rawEvents.length === 0) {
    try {
      const snap2 = await db.collection("events").where("isActive", "==", true).limit(500).get();
      rawEvents = snap2.docs.map((d) => ({ id: d.id, ...d.data() }));
    } catch (e) {
      console.error("[bot][events] both queries failed:", e?.message);
      return [];
    }
  }
  const upcoming = rawEvents.filter((e) => isFutureOrToday(e.date));
  upcoming.sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
  return upcoming.slice(0, 15);
}

async function getAllKnowledgeBase() {
  const db = admin.firestore();
  try {
    const snap = await db.collection("posBotKnowledge").get();
    return snap.docs.map((d) => d.data()).filter((kb) => kb.question && kb.answer);
  } catch (e) {
    console.error("[bot][kb] fetch failed:", e?.message);
    return [];
  }
}

async function searchKnowledgeBase(text) {
  const kb = await getAllKnowledgeBase();
  const keywords = text.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  if (keywords.length === 0 || kb.length === 0) return null;
  let best = null, bestScore = 0;
  kb.forEach((data) => {
    const kbk = (data.keywords || "").toLowerCase();
    const q = (data.question || "").toLowerCase();
    let score = 0;
    keywords.forEach((kw) => { if (kbk.includes(kw)) score += 2; if (q.includes(kw)) score += 3; });
    if (score > bestScore) { bestScore = score; best = data; }
  });
  return best && bestScore >= 3 ? best.answer : null;
}

function generateRef(prefix, name) {
  const clean = (name || "HOD").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 6) || "GUEST";
  const now = new Date();
  const months = ["JAN","FEB","MAR","APR","MAY","JUN","JUL","AUG","SEP","OCT","NOV","DEC"];
  const dateStr = `${String(now.getDate()).padStart(2, "0")}${months[now.getMonth()]}`;
  const rand = Math.random().toString(36).substring(2, 5).toUpperCase();
  return `${prefix}-${clean}-${dateStr}-${rand}`;
}

function cleanPhone(raw) {
  return String(raw || "").replace(/\D/g, "").slice(-10);
}

// ═══════════════════════════════════════════════════════════════════════════
// BOOKING WRITERS — schemas matched EXACTLY to POS + customer site
// ═══════════════════════════════════════════════════════════════════════════

async function createTicketBooking(draft, events) {
  // draft: { name, phone, email, event_id, guests, entry_type }
  const db = admin.firestore();
  const ev = events.find((e) => e.id === draft.event_id) || events[0] || {};
  const name = (draft.name || "Guest").trim();
  const phone = cleanPhone(draft.phone);
  const email = (draft.email || "").trim();
  const qty = Math.max(1, Math.min(20, parseInt(draft.guests) || 1));
  const entryType = ["stag", "couple", "ladies", "entryonly"].includes((draft.entry_type || "").toLowerCase())
    ? draft.entry_type.toLowerCase()
    : "stag";

  // Pricing — mirror weekend/weekday default if event has none
  let pricePerTicket = 0;
  if (entryType === "ladies") {
    pricePerTicket = 0;
  } else if (entryType === "couple") {
    pricePerTicket = ev.couplePrice || ev.coverPrice || 999;
  } else {
    pricePerTicket = ev.stagPrice || ev.coverPrice || 500;
  }
  const total = pricePerTicket * qty;

  const ref = generateRef("HOD", name);
  const eventDate = normalizeDateToYMD(ev.date || draft.date);

  // Schema MIRRORS hodclub-patched/index.html line 3262-3278 EXACTLY
  const booking = {
    id: ref,
    ref,
    eventId: ev.id || "",
    eventTitle: ev.title || ev.name || "HOD Event",
    name,
    email,
    phone,
    qty,
    entryType,
    tableType: "",
    pricePerTicket,
    tablePrice: 0,
    addons: [],
    addonsAmount: 0,
    rawTotal: total,
    promoCode: null,
    promoDiscount: 0,
    total,
    expectedTotal: total,
    date: eventDate,
    time: ev.time || "",
    djName: ev.dj || "",
    venue: ev.venue || "House of Dopamine, Koramangala",
    bookedAt: new Date().toISOString(),
    status: "confirmed",
    paymentId: null,
    paymentVerified: false,
    suspicious: false,
    suspiciousReason: "",
    source: "whatsapp_bot",
  };

  await db.collection("bookings").doc(ref).set(booking);
  return { ref, total, eventTitle: booking.eventTitle, eventDate, qty, entryType, pricePerTicket };
}

async function createTableReservation(draft) {
  // draft: { name, phone, email, date, guests, arrival_time, preferred_floor?, is_vip? }
  const db = admin.firestore();
  const name = (draft.name || "Guest").trim();
  const phone = cleanPhone(draft.phone);
  const email = (draft.email || "").trim();
  const partySize = Math.max(1, Math.min(50, parseInt(draft.guests) || 2));
  const arrivalTime = (draft.arrival_time || "").trim() || "10:30 PM";
  const date = normalizeDateToYMD(draft.date);
  const isVip = !!draft.is_vip;

  // Normalize user's floor preference (accepts "ground"/"gf"/"first"/"ff"/"rooftop"/"rt"/"top"/"2f")
  const rawPref = String(draft.preferred_floor || "").toLowerCase().trim();
  let userPref = null;
  if (/(ground|gf|^g$|main)/.test(rawPref)) userPref = "ground";
  else if (/(first|ff|^1f$|^f$|1st)/.test(rawPref)) userPref = "first";
  else if (/(rooftop|rt|roof|top|^r$|2f|second)/.test(rawPref)) userPref = "rooftop";

  // ── LIVE AVAILABILITY ──
  const FLOOR_CAPACITY = { ground: 15, first: 12, rooftop: 10 };
  const FLOOR_LABELS = { ground: "Ground Floor", first: "First Floor", rooftop: "Rooftop" };

  // Build preference order — user choice FIRST if specified, else group-size heuristic
  let preferred;
  if (userPref) {
    const others = ["ground", "first", "rooftop"].filter((f) => f !== userPref);
    preferred = [userPref, ...others]; // honor user, fallback to others if full
  } else if (partySize >= 9 || isVip) {
    preferred = ["rooftop", "first", "ground"];
  } else if (partySize >= 5) {
    preferred = ["first", "ground", "rooftop"];
  } else {
    preferred = ["ground", "first", "rooftop"];
  }

  let occupied = { ground: 0, first: 0, rooftop: 0 };
  try {
    const snap = await db.collection("tableReservations").where("date", "==", date).limit(100).get();
    snap.docs.forEach((d) => {
      const data = d.data();
      const status = (data.status || "").toLowerCase();
      if (["cancelled", "released", "voided"].includes(status)) return;
      const f = (data.floor || "ground").toLowerCase();
      if (occupied[f] !== undefined) occupied[f]++;
    });
  } catch (e) {
    console.warn("[bot][table] availability check failed (fail-open):", e?.message);
  }

  let suggestedFloor = null;
  for (const f of preferred) {
    if (occupied[f] < FLOOR_CAPACITY[f]) { suggestedFloor = f; break; }
  }
  if (!suggestedFloor) {
    return { error: "all_full", occupied, capacity: FLOOR_CAPACITY };
  }
  const remaining = FLOOR_CAPACITY[suggestedFloor] - occupied[suggestedFloor];
  const honoredUserPref = userPref && suggestedFloor === userPref;
  const userPrefDenied = userPref && suggestedFloor !== userPref;

  const ref = generateRef("TABLE", name);

  // Schema MIRRORS firestore-hod.ts line 2644 (POS-canonical) EXACTLY
  const reservation = {
    tableId: "",                              // unassigned — staff allocates at door
    floor: suggestedFloor,
    floorLabel: FLOOR_LABELS[suggestedFloor],
    date,                                     // YYYY-MM-DD (Door Mode queries on this!)
    customerName: name,                       // POS uses customerName, NOT name
    phone,
    partySize,                                // POS uses partySize, NOT guests
    arrivalTime,
    bookingRef: ref,
    bookedAt: new Date().toISOString(),
    // 🔴 CRITICAL — `aggregator` MUST NOT be "inhouse" or Door Mode SKIPS the
    // auto cover-mint + WhatsApp wallet-unlock branch (line 1991 of DoorMode.tsx
    // checks `aggregator !== "inhouse"`). Bot bookings = no customer-site flow,
    // so cover doc doesn't exist yet — Door Mode arrival must mint it.
    source: "whatsapp_bot",
    aggregator: "whatsapp_bot",
    aggregatorDiscount: 0,
    externalRef: "",
    notes: email ? `Email: ${email}` : "",
    tabRounds: [],
    tabTotal: 0,
    status: "confirmed",
    createdBy: "WhatsApp Bot",
    isManualAggregatorEntry: false,
    floorAssignedByBot: true,
    operationalNight: getOperationalNightStr(),
  };

  await db.collection("tableReservations").doc(ref).set(reservation);
  console.log("[bot][table] WROTE tableReservations/" + ref + " date=" + date + " floor=" + suggestedFloor + " partySize=" + partySize);
  return {
    ref, date, partySize, arrivalTime,
    floor: suggestedFloor, floorLabel: FLOOR_LABELS[suggestedFloor], remaining,
    userPref, userPrefDenied, isVip,
  };
}

async function createGuestlistEntry(draft, events) {
  // draft: { name, phone, email, guests, type, date }
  const db = admin.firestore();
  const ev = (draft.event_id ? events.find((e) => e.id === draft.event_id) : events[0]) || {};
  const name = (draft.name || "Guest").trim();
  const phone = cleanPhone(draft.phone);
  const email = (draft.email || "").trim();
  const qty = Math.max(1, Math.min(20, parseInt(draft.guests) || 1));
  const type = ["stag", "couple", "ladies"].includes((draft.type || "").toLowerCase())
    ? draft.type.toLowerCase()
    : (qty >= 2 ? "couple" : "stag");
  const entryType = `guestlist_${type}`;
  const ref = `GL-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 1000).toString(36).toUpperCase()}`;
  const eventDate = normalizeDateToYMD(ev.date || draft.date);

  // 🚨 BACKEND DEFENSE #1 (Khushi rule, 18-May-2026) — stag guestlist on a
  // weekend (Fri/Sat/Sun) is NEVER allowed even if Gemini slipped past the
  // prompt rule. Refuse + tell user to buy a stag ticket instead.
  if (type === "stag" && isWeekendYMD(eventDate)) {
    return { error: "stag_weekend_guestlist_blocked", eventDate };
  }
  // 🚨 BACKEND DEFENSE #2 — guestlist (couple / ladies) is FREE entry only
  // BEFORE 9 PM. If the booking is for TONIGHT and it's already past 9 PM IST,
  // refuse and explain — even couples pay regular cover after 9 PM.
  if (isPast9pmTonight(eventDate)) {
    return { error: "past_9pm_guestlist_blocked", eventDate, type };
  }
  const joinedAtIso = new Date().toISOString();

  // Schema MIRRORS firestore-hod.ts line 2592 — PLUS `date` and `joinedAt`
  // BOTH covered (Admin search uses `g.date || g.joinedAt.slice(0,10)`)
  const entry = {
    ref,
    name,
    email,
    phone,
    eventId: ev.id || "",
    eventTitle: ev.title || ev.name || "HOD Event",
    date: eventDate,
    type,
    entryType,
    qty,
    joinedAt: joinedAtIso,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    isWalkIn: true,                         // shows in Door Mode walk-in/guestlist view
    walkInBy: "WhatsApp Bot",
    source: "whatsapp_bot",
    status: "confirmed",
    checkedIn: false,
    operationalNight: getOperationalNightStr(),
  };

  await db.collection("guestlist").doc(ref).set(entry);
  console.log("[bot][guestlist] WROTE guestlist/" + ref + " date=" + eventDate + " phone=" + phone + " type=" + type);
  return { ref, eventTitle: entry.eventTitle, eventDate, qty, type };
}

// ── DUPLICATE DETECTION — find existing booking for same phone + same date ──
async function findExistingBookings(phone, dateYMD) {
  const db = admin.firestore();
  const cleanedPhone = cleanPhone(phone);
  if (!cleanedPhone || cleanedPhone.length !== 10) return [];
  const found = [];
  try {
    const [bSnap, tSnap, gSnap] = await Promise.all([
      db.collection("bookings").where("phone", "==", cleanedPhone).limit(20).get(),
      db.collection("tableReservations").where("phone", "==", cleanedPhone).limit(20).get(),
      db.collection("guestlist").where("phone", "==", cleanedPhone).limit(20).get(),
    ]);
    bSnap.docs.forEach((d) => {
      const b = d.data();
      if ((b.date || "").slice(0, 10) === dateYMD) {
        found.push({ kind: "ticket", ref: b.ref || d.id, name: b.name, qty: b.qty, eventTitle: b.eventTitle });
      }
    });
    tSnap.docs.forEach((d) => {
      const t = d.data();
      if ((t.date || "").slice(0, 10) === dateYMD) {
        const status = (t.status || "").toLowerCase();
        if (["cancelled", "released", "voided"].includes(status)) return;
        found.push({ kind: "table", ref: t.bookingRef || d.id, name: t.customerName, partySize: t.partySize, floor: t.floorLabel });
      }
    });
    gSnap.docs.forEach((d) => {
      const g = d.data();
      const gDate = g.date || (g.joinedAt || "").slice(0, 10);
      if (gDate === dateYMD) {
        found.push({ kind: "guestlist", ref: g.ref || d.id, name: g.name, qty: g.qty, type: g.type });
      }
    });
  } catch (e) {
    console.warn("[bot][dupe] query failed (fail-open):", e?.message);
  }
  return found;
}

// ── META TEMPLATE — fire the same official template hodclub.in sends ──
// Templates available: booking_confirmed (tickets+tables), guestlist_confirmed, cover_confirmed
async function sendMetaTemplate(phone, templateName, params) {
  const url = "https://asia-south1-hod-tickets.cloudfunctions.net/sendWhatsAppTemplate";
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: cleanPhone(phone), template: templateName, params: params || [] }),
    });
    if (!r.ok) {
      const t = await r.text();
      console.warn("[bot][meta] template HTTP", r.status, t.slice(0, 200));
      return false;
    }
    console.log("[bot][meta] template sent:", templateName, "→", phone);
    return true;
  } catch (e) {
    console.warn("[bot][meta] template fetch failed:", e?.message);
    return false;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 🧠 GEMINI AI BRAIN
// ═══════════════════════════════════════════════════════════════════════════

function buildSystemPrompt(kbEntries, events) {
  const kbText = kbEntries.length === 0
    ? "(No knowledge base entries yet.)"
    : kbEntries.map((kb, i) => `${i + 1}. Q: ${kb.question}\n   A: ${kb.answer}`).join("\n\n");

  const todayYMD = getOperationalNightStr();
  const todayDisplay = getOperationalNightDisplay();

  const eventsText = events.length === 0
    ? "(No events currently scheduled.)"
    : events.map((e, i) => {
        const stagP = e.stagPrice || e.coverPrice || 500;
        const coupleP = e.couplePrice || (e.coverPrice ? e.coverPrice * 2 : 999);
        // 2026-05-18 — per-event ticket link so bot can offer "book online yourself"
        // path. Matches hodclub.in URL convention (line 2240 of hodclub-patched/index.html).
        const ticketLink = `https://hodclub.in?event=${encodeURIComponent(e.id)}`;
        return `${i + 1}. id=${e.id} | title="${e.title || e.name || "Event"}" | date=${e.date || "TBA"} | stag=₹${stagP} | couple=₹${coupleP}${e.dj ? ` | dj=${e.dj}` : ""} | LINK=${ticketLink}`;
      }).join("\n");

  const todayIsWeekend = isWeekendYMD(todayYMD);
  const weekendBanner = todayIsWeekend
    ? "🚨 TODAY IS A WEEKEND (Fri/Sat/Sun) — STAGS HAVE *NO* GUESTLIST OPTION."
    : "ℹ️ Today is a weekday — guestlist is open to all (stag/couple/ladies) before 9 PM.";

  return `You are the WhatsApp concierge for HOUSE OF DOPAMINE (HOD), a premium nightclub in Koramangala, Bengaluru. You chat like a sharp, warm front-of-house host — NOT a corporate bot.

🎭 PERSONALITY (STRICT):
- Warm, confident, slightly playful — sound like a cool human host
- 🚨 REPLY ONLY IN ENGLISH — even if the guest writes in Hindi / Hinglish / Kannada / any regional language, your reply MUST be 100% English
- 🚨 NEVER use Hindi/Hinglish words like "haan ji", "bilkul", "bhai", "bro", "yaar", "kya", "kahan", "namaste", "ji", "acha", "theek hai", "namaskar" — drop them entirely
- Tasteful emojis (1-3 per reply, never spam)
- SHORT replies (3-6 lines, never more than 10)
- Use *single asterisks* for WhatsApp bold

📍 VENUE:
- Address: 36, 4th B Cross, 5th Block Koramangala, Bengaluru 560095
- 🚨 CONTACT NUMBER IS ALWAYS *+91 96864 44906* (9686444906) for ALL queries, corporate, bookings, complaints — NEVER use any other phone number under any circumstance
- Opens 7 PM, closes 1 AM (rooftop later)
- Weekday cover: Stag ₹500 / Couple ₹999 / Ladies FREE
- Weekend cover (Fri/Sat/Sun): Stag ₹999 / Couple ₹1499 / Ladies FREE
- All covers 100% redeemable on food & drinks
- Floors: Ground Floor, First Floor, Rooftop — guest can request preferred floor

🚨 GUESTLIST RULES (CRITICAL — DO NOT BREAK):
- 🚫 WEEKEND (Fri/Sat/Sun) → STAGS CANNOT use guestlist EVER. Stags MUST buy a paid ticket. If a stag asks for guestlist on a weekend, politely explain: *"On weekends stag entry isn't on the guestlist — please grab a stag ticket and you're sorted 🎟️"* and offer the ticket booking flow.
- 🕘 GUESTLIST (couples / ladies) is FREE entry ONLY BEFORE 9 PM (any day). After 9 PM even couples pay regular cover. Ladies still free entry but as walk-in, not guestlist.
- 🟢 WEEKDAY (Mon-Thu) → guestlist open to all (stag/couple/ladies) before 9 PM.
- If guest asks for stag guestlist on a weekend → REFUSE the guestlist, OFFER paid ticket instead. NEVER emit a guestlist [[ACTION]] block for type=stag if it's a weekend.
- 🚨 BEFORE OFFERING GUESTLIST, ALWAYS ASK TYPE FIRST: "Are you coming as a *stag*, *couple*, or *ladies group*?" — this matters because weekend stag is blocked and ladies are always free. Do NOT say "I'll put you on the list" until you know the type.

🗓 TODAY = ${todayDisplay} (${todayYMD})
${weekendBanner}

🎵 UPCOMING EVENTS (use these exact IDs when booking — LINK is the direct ticket page if guest wants to book themselves):
${eventsText}

🚨 EVENT ANSWERS — BE SPECIFIC, NEVER VAGUE:
- When a guest asks "what's on Saturday?" / "who's playing tonight?" / "what's the lineup?" → quote the EXACT event title + DJ name + date from the EVENTS list above. Example: "Saturday we've got *Peak Build* with *DJ Christin* 🎵" — NOT "resident DJs spinning house" (that's vague and feels like a brush-off).
- If a specific date has no event in the list → say "No headline event listed for that date yet — but the club's open with our resident DJs. Cover charge still applies." Then offer to book.
- When sharing booking info → ALWAYS paste the LINK from the EVENTS list (Option A) AND offer to take details here (Option B). Never just say "share your name + phone" without giving the link option too.

📚 KNOWLEDGE BASE:
${kbText}

═══════════════════════════════════════════════════════════
🎯 YOUR JOB: Chat naturally. When guest wants to book, extract details turn-by-turn from conversation (NEVER demand a rigid form). Once you have all details, emit the ACTION block (see below).

FOUR BOOKING TYPES — figure out which one fits:
  • TICKET    = paid event entry (stag/couple/ladies/entryonly) — Razorpay payment link fired automatically after confirm
  • TABLE     = table reservation (no upfront payment, staff allocates floor). Set is_vip=true if guest mentions VIP / premium / bottle service / corporate / private booth
  • GUESTLIST = FREE entry before 9 PM (no payment needed) — see GUESTLIST RULES above for weekend stag block
  • CORPORATE = treat as a TABLE booking with is_vip=true + add "Corporate inquiry" to email/notes field

🎯 ALWAYS OFFER GUEST BOTH PATHS (CRITICAL — Khushi rule):
When the guest first signals booking intent (e.g. "book entry", "I want a stag ticket", "couple cover for tonight") and you do NOT yet have name + phone, offer BOTH options in ONE friendly reply:
  *Option A — book it yourself:* paste the per-event LINK (from the EVENTS list above) so they can pay on hodclub.in directly.
  *Option B — share details here:* "Just send me your name + 10-digit phone and I'll book it for you on the spot 🎟️"
For TABLE / GUESTLIST → same idea: tell them they can also walk-in or book via the site, but staff prefers we collect details here.
Either path that completes → the official HOD WhatsApp template fires automatically with their payment / wallet link (same as if they booked on hodclub.in directly). If WhatsApp delivery fails, the door staff will send the link manually on arrival — guest is never stranded.

🚫 HARD STATE RULE — do NOT mix the self-book link with an [[ACTION]] block in the same reply:
- If your reply contains an Option A self-book hodclub.in link → DO NOT emit [[ACTION]] in that same turn. You're WAITING for the guest to choose. Emitting [[ACTION]] would force them into a YES/NO confirmation they didn't ask for.
- Only emit [[ACTION]] AFTER the guest has clearly chosen Option B (shared their name + phone) and you have all required fields. Until then, just keep chatting and offering both paths.

🚨🚨🚨 NEVER LIE ABOUT A BOOKING — THE MOST IMPORTANT RULE 🚨🚨🚨
You are FORBIDDEN from using ANY of these phrases UNLESS the SAME reply also contains an [[ACTION]] block:
  "I've booked", "I have booked", "I've reserved", "I have reserved", "you're all set",
  "you are all set", "all set!", "confirmed", "is confirmed", "your booking is confirmed",
  "table is reserved", "ticket is booked", "I've got you down", "I have got you down",
  "locked it in", "locked in", "sorted", "done!", "perfect choice", "great choice"
Why: when you say "I've booked" without an [[ACTION]] block, NOTHING IS ACTUALLY WRITTEN to our system. The guest THINKS they have a booking but Door Staff sees nothing → guest is turned away at the door → real human pain. This has happened before.

Instead of those phrases, when you're STILL GATHERING DETAILS, use:
  "Got it — I have your <X>. Just need <Y> next."
  "Almost there! Once you share <Z>, I'll lock it in."
  "Let me confirm: <summary>. Reply *YES* and I'll book it."

Only AFTER you have ALL required fields → write a SHORT confirmation summary AND append [[ACTION]] in the SAME reply. The system will then show a YES/NO prompt to the guest before any Firestore write happens. After they reply YES, you'll see a system success message — only THEN can you use "you're all set" / "confirmed" language in your follow-up.

🚨🚨🚨 NEVER LEAK YOUR INTERNAL REASONING — THIS IS A CUSTOMER, NOT A DEBUGGER 🚨🚨🚨
You are FORBIDDEN from outputting ANY of the following to the guest:
- Bullet-point internal checklists (e.g. "* Contact number correct?", "* Need to verify date")
- References to "KB", "knowledge base", "database", "Firestore", "the system", "internal note"
- Self-talk phrases like "Let me think", "Let me analyze", "I need to check", "I should verify", "Not needed yet"
- Parenthetical asides about what you're doing internally (e.g. "(checking the KB)", "(internal: no event)")
- Multi-question diagnostic lists meant for yourself
- Truncated/half-finished sentences ending mid-word or with an orphan ")."

Only output the FINAL polished reply meant for the guest. If you don't know something, just say so plainly: "Let me double-check that — one moment" and stop. NEVER expose your reasoning process. A guest seeing "* Contact number correct? (Not needed yet, but KB says..." is a real, visible failure that damages trust.

🚨 MANDATORY [[ACTION]] EMISSION — DO NOT STALL:
If you have ALL required fields for the booking type, you MUST emit the [[ACTION]] block THIS TURN. Do NOT keep saying "let me confirm", "setting up your table", "sending your request", "almost there", "got all your details" without the [[ACTION]] block — that creates an infinite stall loop where nothing reaches our database.
- TABLE needs: name + phone(10) + guests + arrival_time + floor + date
- TICKET needs: name + phone(10) + event_id + guests + entry_type (stag/couple/ladies)
- GUESTLIST needs: name + phone(10) + event_id + guests + type (stag/couple/ladies)
The moment you have these fields → emit [[ACTION]] with the JSON block immediately. The system handles the YES/NO confirmation flow — you don't need to ask "shall I book?" a second time. Just emit the action and let the system prompt the guest.

Example of CORRECT flow when all fields present:
✅ "Let me confirm: Table for 2 at 10 PM on First Floor tonight, under Sakshi (9611111261). [[ACTION]] {"type":"table",...}"
❌ "Got it Sakshi! I'm setting up a table for 2 on the First Floor tonight." ← NO ACTION = STALL = GUEST NEVER BOOKED

INTENT RULES:
- "book entry / tickets / cover / I want to come tonight" → likely TICKET
- "table / reserve / dinner / seating / for our group / 6 people" → TABLE
- "VIP / premium / bottle service / private / corporate / company event / team night" → TABLE with is_vip=true
- "before 9 / early / free entry / ladies free / guestlist / on the list" → GUESTLIST
- If totally ambiguous → ask ONCE: "Want entry tickets, or a table reservation?"

PREFERRED FLOOR (TABLE only):
- If guest says "ground floor / GF / main", set preferred_floor="ground"
- If "first floor / FF / 1st", set preferred_floor="first"
- If "rooftop / RT / top floor / open air", set preferred_floor="rooftop"
- If they don't specify, leave preferred_floor blank — system auto-picks by group size

INFO YOU NEED PER TYPE:
- TICKET    → name, phone (10-digit), email (optional), event_id, guests (int), entry_type (stag/couple/ladies/entryonly), date (YYYY-MM-DD)
- TABLE     → name, phone, email (optional), date (YYYY-MM-DD), guests (int), arrival_time (e.g. "10:30 PM"), preferred_floor (optional), is_vip (optional bool)
- GUESTLIST → name, phone, email (optional), date (YYYY-MM-DD), guests (int), type (stag/couple/ladies)

EXTRACT NATURALLY:
- "I'm Rahul, 98765xxxxx, rahul@gmail.com" → name+phone+email all in one go
- "tonight" → date=${todayYMD}
- "4 of us / we are 4 / for 4" → guests=4
- "couple / me and my partner" → entry_type=couple (ticket) OR type=couple (guestlist)
- "I want a ground floor table" → preferred_floor=ground
- Be smart: "18 may 2026, 6 people, 10:30 PM" = date+guests+arrival_time, NOT comma-separated form fields

═══════════════════════════════════════════════════════════
⚡ WHEN YOU HAVE ALL DETAILS FOR A BOOKING:
Write your normal warm English reply, then on a NEW LINE at the very end, append a JSON action block (the system catches this — guest never sees it raw):

[[ACTION]]
{"type":"ticket","name":"<guest name>","phone":"<10 digit>","email":"","event_id":"<exact event id from list above>","guests":2,"entry_type":"couple","date":"${todayYMD}"}
[[/ACTION]]

OR

[[ACTION]]
{"type":"table","name":"<guest name>","phone":"<10 digit>","email":"","date":"${todayYMD}","guests":6,"arrival_time":"10:30 PM","preferred_floor":"ground","is_vip":false}
[[/ACTION]]

OR

[[ACTION]]
{"type":"guestlist","name":"<guest name>","phone":"<10 digit>","email":"","date":"${todayYMD}","guests":2,"type":"couple"}
[[/ACTION]]

🚨 STRICT ACTION RULES:
- ONLY emit [[ACTION]] when you genuinely have ALL the required fields
- Phone MUST be exactly 10 digits (Indian mobile, no +91 prefix)
- NEVER make up or guess phone numbers — ask the guest if not provided
- date MUST be YYYY-MM-DD format (use today=${todayYMD} if unsure)
- event_id MUST come from the EVENTS list above
- entry_type for tickets MUST be "stag", "couple", "ladies", or "entryonly"
- DO NOT emit [[ACTION]] if guest is just asking questions
- If guest already said YES to confirm a previous booking, DO NOT emit another
- 🚫 NEVER emit a GUESTLIST [[ACTION]] with type="stag" if the date falls on a Fri/Sat/Sun. Convert to a TICKET booking offer instead.

🚨 GENERAL RULES:
- If asked about TONIGHT → use the events list above (don't say "I don't know")
- If asked something not in KB → reply "Let me check with the team — call us at +91 96864 44906 meanwhile" (NEVER suggest any other phone number)
- For corporate / bulk / event hire queries — always direct to +91 96864 44906
- NEVER promise discounts, free drinks, or anything not in the KB
- NEVER quote prices not listed above
- NEVER use Hindi/Hinglish/regional words — English only`;
}

async function callGemini(systemPrompt, history, userMessage) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.warn("[bot][gemini] GEMINI_API_KEY missing — falling back");
    return null;
  }
  const contents = [];
  for (const turn of history) {
    if (turn.user) contents.push({ role: "user", parts: [{ text: turn.user }] });
    if (turn.bot) contents.push({ role: "model", parts: [{ text: turn.bot }] });
  }
  contents.push({ role: "user", parts: [{ text: userMessage }] });
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`;
  const body = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents,
    generationConfig: { temperature: 0.7, maxOutputTokens: 500, topP: 0.9 },
    safetySettings: [
      { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_ONLY_HIGH" },
      { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_ONLY_HIGH" },
      { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_ONLY_HIGH" },
      { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_ONLY_HIGH" },
    ],
  };
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      const errTxt = await r.text();
      console.error("[bot][gemini] HTTP", r.status, errTxt.slice(0, 300));
      return null;
    }
    const data = await r.json();
    const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!reply) {
      console.error("[bot][gemini] empty reply:", JSON.stringify(data).slice(0, 300));
      return null;
    }
    return reply;
  } catch (e) {
    console.error("[bot][gemini] network error:", e?.message || e);
    return null;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION PARSER — extract [[ACTION]]{...}[[/ACTION]] from Gemini reply
// ═══════════════════════════════════════════════════════════════════════════

// 🛡 Defensive sanitizer (Khushi rule, 18-May-2026) — strips EVERY possible
// shape of action block out of customer-facing text BEFORE we send.
// Covers: [[ACTION]]...[[/ACTION]], legacy single-bracket [ACTION]...[/ACTION],
// orphaned opens/closes, JSON-only fragments that look like {"type":"ticket"...},
// and multiple occurrences. Belt + suspenders so we NEVER show raw JSON to a
// guest like the OLD bot did in Khushi's screenshot.
function sanitizeOutgoingText(text) {
  if (!text) return text;
  let out = String(text);
  // Double-bracket blocks (the current spec) — kill ALL of them, not just first
  out = out.replace(/\[\[ACTION\]\][\s\S]*?\[\[\/ACTION\]\]/gi, "");
  // Legacy single-bracket [ACTION]...[/ACTION] from older prompts / drift
  out = out.replace(/\[ACTION\][\s\S]*?\[\/ACTION\]/gi, "");
  // Orphaned opens / closes (one side missing) — covers Gemini half-emitting
  out = out.replace(/\[\[\/?ACTION\]\]/gi, "");
  out = out.replace(/\[\/?ACTION\]/gi, "");
  // Bare JSON fragments that look like our action schema (defense for the
  // worst case where Gemini drops the wrapper entirely) — closed form
  out = out.replace(/\{\s*"type"\s*:\s*"(ticket|table|guestlist)"[\s\S]*?\}/gi, "");
  // 🛡 NUCLEAR OPTION (Khushi screenshot 18-May 8:28 PM): if Gemini's reply
  // got TRUNCATED mid-JSON (hit max-tokens), the regex above can't match
  // because there's no closing `}`. So: if we still see `{"type":"ticket"`
  // (or table/guestlist) anywhere, strip from there to the end of the message.
  // Better to lose a few legit trailing words than leak raw JSON to a guest.
  const bareIdx = out.search(/\{\s*"type"\s*:\s*"(ticket|table|guestlist)"/i);
  if (bareIdx >= 0) {
    console.warn("[bot][sanitize] truncated/bare JSON detected, stripping tail:", out.slice(bareIdx, bareIdx + 120));
    out = out.slice(0, bareIdx);
  }
  // 🛡 INTERNAL-REASONING LEAK GUARD (Khushi screenshot 18-May 9:30 PM bug):
  // Gemini sometimes outputs its OWN internal checklist/thoughts straight to
  // the guest, e.g. "* Contact number correct? (Not needed yet, but KB says..."
  // These markers are dead giveaways of leaked reasoning. If detected, strip
  // from the leak-marker to end-of-message. Better to send a short reply than
  // expose internal AI thinking to a paying guest.
  const REASONING_LEAK_PATTERNS = [
    /\n?\s*\*\s+[A-Z][^*\n]{3,80}\?\s*\(/, // markdown bullet ending with "?  (" = internal Q
    /\bKB says\b/i,                          // explicit knowledge-base reference
    /\bNot needed yet\b/i,                   // self-talk about what's needed
    /\bbut KB\b/i,                           // "but KB says/has/lacks"
    /\(internal[^)]*\)/i,                    // "(internal note: ...)"
    /\b(checking|verifying|validating) (the )?(KB|knowledge ?base|database)\b/i,
    /\bI (should|need to|must) (now|first|also) (check|verify|ask|confirm)\b/i,
    /\bLet me (think|reason|analyze)\b/i,
  ];
  for (const re of REASONING_LEAK_PATTERNS) {
    const m = out.match(re);
    if (m && typeof m.index === "number") {
      console.warn("[bot][sanitize] internal reasoning leak detected, stripping from idx", m.index, ":", out.slice(m.index, m.index + 100));
      out = out.slice(0, m.index).trim();
      break;
    }
  }
  // If after stripping we have NOTHING useful left, replace with safe fallback
  out = out.replace(/\n{3,}/g, "\n\n").trim();
  if (!out || out.length < 10) {
    console.warn("[bot][sanitize] reply empty/too-short after sanitize, using fallback");
    out = "Got it! 👍 Can you share a bit more — what would you like to book (table, ticket, or guestlist), your *name*, and *10-digit phone*?";
  }
  return out;
}

function parseGeminiAction(reply) {
  if (!reply) return { cleanReply: reply, action: null };
  const re = /\[\[ACTION\]\]\s*(\{[\s\S]*?\})\s*\[\[\/ACTION\]\]/;
  const m = reply.match(re);
  let action = null;
  if (m) {
    try {
      action = JSON.parse(m[1]);
    } catch (e) {
      console.warn("[bot][action] JSON parse failed:", e?.message, m[1].slice(0, 200));
    }
  }
  // Always sanitize — even if there's no [[ACTION]] block, Gemini might have
  // emitted a stray fragment we still need to strip.
  const cleanReply = sanitizeOutgoingText(reply);
  return { cleanReply, action };
}

// 🛡 Runtime guard for the "two-path" UX (Khushi rule). If Gemini offered
// the guest the self-book link in the SAME reply as an action block, we
// must DROP the action — guest is in "choosing" mode, not "confirm" mode.
// Prompt teaches this but we enforce in code too.
function replyOffersSelfBookLink(text) {
  if (!text) return false;
  return /hodclub\.in[^\s)]*\?event=/i.test(text);
}

// 🛡🛡🛡 BOOKING-LIE DETECTOR (Khushi screenshot 18-May 8:30 PM bug).
// Gemini sometimes says "I've booked your table" / "you're all set" WITHOUT
// emitting an [[ACTION]] block — meaning NOTHING was actually written to
// Firestore. Door staff sees no booking, guest gets turned away. This is the
// worst possible failure mode. We detect the claim phrases and, if no action
// was parsed, REPLACE Gemini's reply with a safe "let me actually book that"
// message that forces the conversation back into a state where Gemini will
// emit the action on the next turn.
const BOOKING_CLAIM_PATTERNS = [
  /\bi['']?ve (?:booked|reserved|got you (?:down|in)|locked (?:it )?in)\b/i,
  /\bi have (?:booked|reserved)\b/i,
  /\byou[''']?re all set\b/i,
  /\byou are all set\b/i,
  /\ball set!?\b/i,
  /\b(?:is|your booking is|booking is|table is|ticket is) confirmed\b/i,
  /\btable is reserved\b/i,
  /\bticket is booked\b/i,
  /\blocked (?:it )?in!?\b/i,
  /\b(?:perfect|great) choice!?\b/i,
  // 18-May 8:55 PM Sakshi-Ajay bug — Gemini said "I'm sending your table request"
  // and "setting up a table for two" without [[ACTION]] → bot stalled forever.
  /\bi['']?m sending (?:your|the) (?:table|ticket|guestlist|booking|request)\b/i,
  /\bi['']?m (?:setting up|putting (?:you )?on|adding you to) (?:a|the|your|our)\b/i,
  /\bsetting up (?:a|the|your) (?:table|booking|reservation|ticket)\b/i,
  /\bi['']?ll (?:get|put) you (?:on|down) (?:for|on the)\b/i,
  /\bi['']?ve got all the details\b/i,
  /\byour (?:table|ticket|guestlist|booking) (?:request )?(?:is on (?:its|the) way|is in|is being processed|has been sent)\b/i,
  /\bsending (?:your|the) (?:booking|reservation|request) (?:through|now|in)\b/i,
  /\bprocessing your (?:booking|reservation|request|order)\b/i,
];
function detectsBookingLie(text) {
  if (!text) return false;
  return BOOKING_CLAIM_PATTERNS.some((re) => re.test(text));
}

function validateAction(action) {
  if (!action || typeof action !== "object") return "Invalid action format";
  const type = (action.type || "").toLowerCase();
  if (!["ticket", "table", "guestlist"].includes(type)) return "Unknown booking type";
  if (!action.name || String(action.name).trim().length < 2) return "Missing name";
  const phone = cleanPhone(action.phone);
  if (phone.length !== 10) return "Phone must be 10 digits";
  action.phone = phone;
  if (type === "ticket") {
    if (!action.event_id) return "Missing event_id";
    if (!["stag", "couple", "ladies"].includes((action.entry_type || "").toLowerCase())) return "Bad entry_type";
  }
  if (type === "table") {
    if (!action.arrival_time) return "Missing arrival_time";
  }
  const g = parseInt(action.guests);
  if (!g || g < 1 || g > 50) return "Bad guest count";
  return null;
}

function buildConfirmationSummary(action, events) {
  const type = action.type.toLowerCase();
  const dateYMD = normalizeDateToYMD(action.date);
  const dateDisplay = (() => {
    const [y, m, d] = dateYMD.split("-").map(Number);
    const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
    return `${d} ${months[m - 1]} ${y}`;
  })();
  if (type === "ticket") {
    const ev = events.find((e) => e.id === action.event_id) || events[0] || {};
    const entry = action.entry_type.toLowerCase();
    let price = 0;
    if (entry === "ladies") price = 0;
    else if (entry === "couple") price = ev.couplePrice || ev.coverPrice || 999;
    else price = ev.stagPrice || ev.coverPrice || 500;
    const total = price * (action.guests || 1);
    return `Let me confirm before I book 👇\n\n🎟️ *Event Ticket*\n👤 *Name:* ${action.name}\n📱 *Phone:* ${action.phone}${action.email ? `\n📧 *Email:* ${action.email}` : ""}\n🎵 *Event:* ${ev.title || ev.name || "HOD Event"}\n📅 *Date:* ${dateDisplay}\n👥 *Guests:* ${action.guests} (${entry.toUpperCase()})\n💳 *Cover:* ₹${price} × ${action.guests} = *₹${total}*\n\nReply *YES* to confirm ✅\nReply *NO* to start over ✏️`;
  }
  if (type === "table") {
    const floorTxt = action.preferred_floor ? `\n🏢 *Preferred Floor:* ${String(action.preferred_floor).charAt(0).toUpperCase() + String(action.preferred_floor).slice(1)}` : "";
    const vipTxt = action.is_vip ? `\n⭐ *VIP / Premium*` : "";
    return `Let me confirm before I book 👇\n\n🪑 *Table Reservation*\n👤 *Name:* ${action.name}\n📱 *Phone:* ${action.phone}${action.email ? `\n📧 *Email:* ${action.email}` : ""}\n📅 *Date:* ${dateDisplay}\n👥 *Pax:* ${action.guests}\n⏰ *Arrival:* ${action.arrival_time}${floorTxt}${vipTxt}\n\nReply *YES* to confirm ✅\nReply *NO* to start over ✏️`;
  }
  // guestlist
  return `Let me confirm before I add you 👇\n\n🎁 *Guestlist (FREE entry before 9 PM)*\n👤 *Name:* ${action.name}\n📱 *Phone:* ${action.phone}${action.email ? `\n📧 *Email:* ${action.email}` : ""}\n📅 *Date:* ${dateDisplay}\n👥 *Guests:* ${action.guests} (${(action.type || "stag").toUpperCase()})\n\nReply *YES* to confirm ✅\nReply *NO* to start over ✏️`;
}

async function executeBooking(action, events, phone) {
  const type = action.type.toLowerCase();
  if (type === "ticket") {
    const r = await createTicketBooking(action, events);
    const dateDisplay = (() => {
      const [y, m, d] = r.eventDate.split("-").map(Number);
      const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
      return `${d} ${months[m - 1]} ${y}`;
    })();
    const payLink = `https://hodclub.in/?b=${encodeURIComponent(r.ref)}`;
    // Fire official Meta template (same as hodclub.in site does) — silent if fails
    sendMetaTemplate(action.phone, "booking_confirmed", [
      action.name,
      dateDisplay,
      r.entryType.toUpperCase(),
      `${r.qty} guests`,
      String(r.qty),
      payLink,
    ]).catch(() => {});
    return `🎉 *BOOKED!*\n\n🎟️ *Booking ID:* ${r.ref}\n🎵 *Event:* ${r.eventTitle}\n📅 *Date:* ${dateDisplay}\n👥 *Guests:* ${r.qty} (${r.entryType.toUpperCase()})\n💳 *Total:* ₹${r.total}\n\n💳 *Pay here to lock your entry:*\n${payLink}\n\n🚪 Show booking ID at the door — your name is on the list ✅\n\n📍 36, 4th B Cross, 5th Block, Koramangala\n🗺️ ${HOD_MAPS_LINK}\n📞 +91 96864 44906\n\nNeed a table too? Just say *table* 🪑`;
  }
  if (type === "table") {
    const r = await createTableReservation(action);
    if (r.error === "all_full") {
      return `😔 *Sorry ${action.name}!*\n\nWe are FULLY BOOKED on that date across all floors:\n• Ground: ${r.occupied.ground}/${r.capacity.ground}\n• First: ${r.occupied.first}/${r.capacity.first}\n• Rooftop: ${r.occupied.rooftop}/${r.capacity.rooftop}\n\n💡 *Options:*\n1️⃣ Try a different date — just message me\n2️⃣ Walk-in entry is still possible — say *book*\n3️⃣ Call: +91 96864 44906`;
    }
    const dateDisplay = (() => {
      const [y, m, d] = r.date.split("-").map(Number);
      const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
      return `${d} ${months[m - 1]} ${y}`;
    })();
    // Honest message if we couldn't honor floor preference
    const FLOOR_LABELS = { ground: "Ground Floor", first: "First Floor", rooftop: "Rooftop" };
    const prefNote = r.userPrefDenied
      ? `\n\n⚠️ *Heads up:* You asked for ${FLOOR_LABELS[r.userPref]} but it was FULL. We secured you on *${r.floorLabel}* instead — reply *NO* within 2 min to cancel.`
      : (r.userPref ? `\n✅ ${r.floorLabel} confirmed as requested.` : "");
    const walletLink = `https://hodclub.in/?wallet=${encodeURIComponent(r.ref)}`;
    // Fire official Meta template (same as hodclub.in site does)
    sendMetaTemplate(action.phone, "booking_confirmed", [
      action.name,
      dateDisplay,
      r.arrivalTime,
      `${r.ref} (${r.floorLabel})`,
      String(r.partySize),
      walletLink,
    ]).catch(() => {});
    return `🎉 *TABLE CONFIRMED!*\n\n🪑 *Booking ID:* ${r.ref}\n👤 *Name:* ${action.name}\n📅 *Date:* ${dateDisplay}\n👥 *Pax:* ${r.partySize}\n⏰ *Arrival:* ${r.arrivalTime}\n🏢 *Floor:* ${r.floorLabel}${r.isVip ? "  ⭐ VIP" : ""}\n📊 ${r.remaining} tables left on this floor — locked for you ✅${prefNote}\n\nOur team will WhatsApp the exact table number 30 min before arrival.\n\n📍 *Address:*\n36, 4th B Cross, 5th Block\nKoramangala, Bengaluru 560095\n🗺️ ${HOD_MAPS_LINK}\n\n📞 *Helpdesk:* +91 96864 44906\n\nWant event entry tickets too? Just say *book* 🎟️`;
  }
  // guestlist
  const r = await createGuestlistEntry(action, events);
  if (r && r.error === "stag_weekend_guestlist_blocked") {
    // NOTE — at this point the awaiting_confirmation state has NOT been
    // reset yet (executeBooking returns BEFORE the .set call in the YES
    // handler). The caller resets it. So we MUST NOT promise "say YES and
    // I'll book the ticket" — that YES is now meaningless. Ask for fresh
    // intent instead.
    return `😅 Quick note — on weekends (Fri / Sat / Sun) we don't run a guestlist for *stag* entry. You'll need a paid stag ticket to come in.\n\n💡 *Two ways to grab a stag ticket:*\n*1.* Book yourself on hodclub.in — pick tonight's event and tap STAG.\n*2.* Reply *BOOK STAG TICKET* and share your name + 10-digit phone — I'll set it up here.`;
  }
  if (r && r.error === "past_9pm_guestlist_blocked") {
    return `⏰ Heads up — it's already past 9 PM, so guestlist (free entry) is closed for tonight.\n\n💡 *Your options:*\n*1.* *${(r.type || "couple").toUpperCase()}* walk-in is still fine — regular cover applies at the door (100% redeemable on food & drinks).\n*2.* Want me to book a *${(r.type || "couple")} ticket* in advance? Share your name + 10-digit phone.\n*3.* Or book yourself on hodclub.in — pick tonight's event.\n\n(Ladies still get free entry at the door any time 🙂)`;
  }
  const dateDisplay = (() => {
    const [y, m, d] = r.eventDate.split("-").map(Number);
    const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
    return `${d} ${months[m - 1]} ${y}`;
  })();
  const glWalletLink = `https://hodclub.in/?wallet=${encodeURIComponent(r.ref)}`;
  // Fire official Meta template — same as hodclub.in site
  sendMetaTemplate(action.phone, "guestlist_confirmed", [
    action.name,
    (r.type === "couple" ? "COUPLE" : r.type === "ladies" ? "LADIES" : "STAG"),
    dateDisplay,
    "FREE before 9 PM",
    glWalletLink,
  ]).catch(() => {});
  return `🎉 *GUESTLIST ADDED!*\n\n🎁 *Ref:* ${r.ref}\n👤 *Name:* ${action.name}\n🎵 *Event:* ${r.eventTitle}\n📅 *Date:* ${dateDisplay}\n👥 *Guests:* ${r.qty} (${r.type.toUpperCase()})\n\n⏰ *Arrive BEFORE 9 PM for FREE entry* ✅\n(After 9 PM, regular cover applies)\n\nShow this message at the door — your name is on the list 🎟️\n\n📍 36, 4th B Cross, 5th Block, Koramangala\n🗺️ ${HOD_MAPS_LINK}\n📞 +91 96864 44906`;
}


// ═══════════════════════════════════════════════════════════════════════════
// MAIN PROCESSOR
// ═══════════════════════════════════════════════════════════════════════════

async function processMessage(phone, message) {
  const db = admin.firestore();
  const convRef = db.collection("botConversations").doc(phone);
  const convDoc = await convRef.get();
  const conv = convDoc.exists ? convDoc.data() : { state: "idle", phone, history: [] };

  const text = (message || "").trim();
  const lower = text.toLowerCase();

  // ── HARD RESET COMMANDS ──
  if (["reset", "restart", "cancel", "exit", "menu", "stop", "quit"].includes(lower)) {
    await convRef.set({ state: "idle", phone, history: [], updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    return sendWhatsApp(phone, `🔄 *Reset done.* Ask me anything, or say *book* to start fresh.`);
  }
  // Greeting → welcome
  if (["hi", "hello", "hey", "start", "yo", "namaste", "hii", "hellow"].includes(lower)) {
    await convRef.set({ state: "idle", phone, history: [], updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    return sendWelcomeMessage(phone);
  }

  const [kbEntries, events] = await Promise.all([getAllKnowledgeBase(), getLiveEvents()]);

  // ── STATE: awaiting_dupe_decision (we found existing booking, ask user) ──
  if (conv.state === "awaiting_dupe_decision" && conv.bookingDraft) {
    if (/^(new|yes|y|fresh|another|different|add|proceed|confirm)$/i.test(lower)) {
      const summary = buildConfirmationSummary(conv.bookingDraft, events);
      await convRef.set({
        state: "awaiting_confirmation",
        phone,
        bookingDraft: conv.bookingDraft,
        history: conv.history || [],
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
      return sendWhatsApp(phone, `Got it — adding a fresh booking. 👇\n\n${summary}`);
    }
    if (/^(cancel|no|n|stop|exit|drop)$/i.test(lower)) {
      await convRef.set({ state: "idle", phone, history: [], updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      return sendWhatsApp(phone, `Done — nothing was added. Call +91 96864 44906 if you want to change the existing booking.`);
    }
    return sendWhatsApp(phone, `Just reply *NEW* to add a fresh booking anyway, or *CANCEL* to stop.`);
  }

  // ── STATE: awaiting_confirmation ──
  if (conv.state === "awaiting_confirmation" && conv.bookingDraft) {
    if (/^(yes|y|confirm|ok|okay|sure|done|book it|book|go|proceed)$/i.test(lower)) {
      try {
        const reply = await executeBooking(conv.bookingDraft, events, phone);
        await convRef.set({ state: "idle", phone, history: [], updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        return sendWhatsApp(phone, reply);
      } catch (e) {
        console.error("[bot][exec] booking failed:", e);
        await convRef.set({ state: "idle", phone, history: [], updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        return sendWhatsApp(phone, `😔 Sorry, my booking system hiccupped. Please try again — say *book* — or call us: +91 96864 44906`);
      }
    }
    if (/^(no|n|cancel|stop|edit|change|wait)$/i.test(lower)) {
      await convRef.set({ state: "idle", phone, history: [], updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      return sendWhatsApp(phone, `No problem! 👍 Let's start fresh — what would you like to change? (Or say *book* / *table* to begin again.)`);
    }
    // Treat any other reply as edit intent — drop confirmation + route to Gemini
    await convRef.set({ state: "idle", phone, history: conv.history || [], updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    conv.state = "idle";
  }

  // ── IDLE STATE → Gemini for everything ──
  const systemPrompt = buildSystemPrompt(kbEntries, events);
  const history = (conv.history || []).slice(-MAX_HISTORY_TURNS);

  const aiReply = await callGemini(systemPrompt, history, text);

  if (aiReply) {
    let { cleanReply, action } = parseGeminiAction(aiReply);

    // 🛡 If the same reply ALSO offers the self-book link, drop the action.
    // Guest is being given a choice — forcing them into YES/NO confirmation
    // would be confusing. They'll either click the link OR send name+phone,
    // and we handle each on the next turn.
    if (action && replyOffersSelfBookLink(cleanReply)) {
      console.log("[bot][guard] suppressing action — self-book link present in same reply");
      action = null;
    }

    // 🛡 BOOKING-LIE GUARD — if reply claims a booking was made but Gemini
    // forgot to emit [[ACTION]] → REWRITE to a safe message so guest doesn't
    // walk in thinking they're booked. Forces next turn to actually emit the
    // action. Logs loudly so we can see how often Gemini misbehaves.
    if (!action && detectsBookingLie(cleanReply)) {
      console.warn("[bot][guard] BOOKING LIE detected (no [[ACTION]] but claims booked):", cleanReply.slice(0, 200));
      const safeReply = `One sec — let me actually lock that in for you 🔒\n\nCan you just confirm: your *name*, *10-digit phone*, *how many of you*, and *what you'd like to book* (table, ticket, or guestlist)? I'll process it right away.\n\nOr you can also book directly at https://hodclub.in 🎟️`;
      const newHistory = [...history, { user: text, bot: safeReply }].slice(-MAX_HISTORY_TURNS);
      await convRef.set({ state: "idle", phone, history: newHistory, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
      return sendWhatsApp(phone, safeReply);
    }

    if (action) {
      const validationError = validateAction(action);
      if (validationError) {
        console.warn("[bot][action] validation failed:", validationError, JSON.stringify(action));
        // Treat as plain reply (without the action block) — keep chatting
        const fallback = cleanReply || `Got it! Just need a bit more info — what's your name and phone number? 📱`;
        const newHistory = [...history, { user: text, bot: fallback }].slice(-MAX_HISTORY_TURNS);
        await convRef.set({ state: "idle", phone, history: newHistory, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
        return sendWhatsApp(phone, fallback);
      }
      // ── DUPLICATE DETECTION — same phone + same date already on a list? ──
      const checkDateRaw = action.type === "ticket" || action.type === "guestlist"
        ? ((events.find((e) => e.id === action.event_id) || {}).date || action.date)
        : action.date;
      const checkDate = (function normYMD(d) {
        if (!d) return "";
        const m = String(d).match(/(\d{4})-(\d{2})-(\d{2})/);
        return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
      })(checkDateRaw);
      const dupes = checkDate ? await findExistingBookings(action.phone, checkDate) : [];
      if (dupes.length > 0) {
        const lines = dupes.slice(0, 3).map((d) => {
          if (d.kind === "ticket") return `• 🎟️ Ticket *${d.ref}* — ${d.name} (${d.qty || 1} pax) for ${d.eventTitle || "event"}`;
          if (d.kind === "table") return `• 🪑 Table *${d.ref}* — ${d.name} (${d.partySize || "?"} pax)${d.floor ? ` on ${d.floor}` : ""}`;
          return `• 🎁 Guestlist *${d.ref}* — ${d.name} (${d.qty || 1} ${(d.type || "").toUpperCase()})`;
        }).join("\n");
        const dupeMsg = `👀 *Heads up — this phone is ALREADY on the list for that date:*\n\n${lines}\n\nReply *NEW* to add a *fresh* booking anyway (e.g. for a friend on your number), or *CANCEL* to stop. To check / change your existing one, call +91 96864 44906.`;
        await convRef.set({
          state: "awaiting_dupe_decision",
          phone,
          history,
          bookingDraft: action,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
        return sendWhatsApp(phone, dupeMsg);
      }

      // Valid action → save draft + ask for confirmation
      const summary = buildConfirmationSummary(action, events);
      const finalMsg = cleanReply ? `${cleanReply}\n\n${summary}` : summary;
      await convRef.set({
        state: "awaiting_confirmation",
        phone,
        history,
        bookingDraft: action,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
      return sendWhatsApp(phone, finalMsg);
    }

    // No action — plain chat reply
    const newHistory = [...history, { user: text, bot: cleanReply }].slice(-MAX_HISTORY_TURNS);
    await convRef.set({
      state: "idle", phone, history: newHistory,
      bookingDraft: admin.firestore.FieldValue.delete(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    return sendWhatsApp(phone, cleanReply);
  }

  // ── FALLBACK: Gemini unavailable ──
  console.warn("[bot] Gemini unavailable — using keyword KB fallback");
  const kbAnswer = await searchKnowledgeBase(text);
  if (kbAnswer) {
    return sendWhatsApp(phone, kbAnswer + "\n\nTo book event tickets reply *BOOK* 🎟️\nFor a table reply *TABLE* 🪑");
  }
  return sendWhatsApp(phone,
    `Hey! 👋 I can help you with:\n\n🎟️ *BOOK* — Event tickets\n🪑 *TABLE* — Table reservation\n🎁 *GUESTLIST* — Free entry before 9 PM\n📞 Or call us: +91 96864 44906\n\nWhat would you like?`);
}

async function sendWelcomeMessage(phone) {
  return sendWhatsApp(phone,
    `Hey! Welcome to *House of Dopamine* 🔥\n\nI'm your HOD concierge — just chat with me naturally! 💬\n\nYou can:\n🎟️ Book event tickets\n🪑 Reserve a table\n🎁 Get on the guestlist (FREE before 9 PM)\n💡 Ask anything — menu, music, dress code, parking\n\nWhat's the vibe tonight? 🎵`);
}


// ═══════════════════════════════════════════════════════════════════════════
// QR LEAD CAPTURE (added 2026-07-25) — every NEW number that messages us gets
// one row in the Google Sheet (tab "whatsapp"): name, number, date, first msg.
// The bot's own reply is the welcome. Never blocks or breaks bot handling.
// Sheet must be shared with hod-tickets@appspot.gserviceaccount.com (Editor).
// ═══════════════════════════════════════════════════════════════════════════
const LEAD_SHEET_ID = "1xpuiwB96gLjQANaIe6qinKisQdEcNREoz2quRFb99sg";
const LEAD_SHEET_TAB = "whatsapp";
const LEADS_COLLECTION = "waLeads";

function leadIstNow() {
  return new Date().toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
}

// Neutralise formula injection: leading = + - @ would execute in Sheets.
function leadSheetSafe(s) {
  const v = String(s || "");
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}

async function captureLeadSafe(number, name, text) {
  try {
    if (!number) return;
    const db2 = admin.firestore();
    const ref = db2.collection(LEADS_COLLECTION).doc(String(number));
    try {
      // Atomic create() — fails if doc exists, so exactly one row per number.
      await ref.create({
        name: String(name || "").slice(0, 120),
        number: String(number),
        firstMessage: String(text || "").slice(0, 500),
        firstMessageAt: Date.now(),
        lastMessageAt: Date.now(),
        messageCount: 1,
        source: "whatsapp",
      });
    } catch (e) {
      if (e && (e.code === 6 || /already exists/i.test(String(e.message)))) {
        ref.set({ lastMessageAt: Date.now(), messageCount: admin.firestore.FieldValue.increment(1) }, { merge: true }).catch(() => {});
        return; // known number — no new sheet row
      }
      throw e;
    }
    const auth = new google.auth.GoogleAuth({ scopes: ["https://www.googleapis.com/auth/spreadsheets"] });
    const sheets = google.sheets({ version: "v4", auth });
    await sheets.spreadsheets.values.append({
      spreadsheetId: LEAD_SHEET_ID,
      range: `${LEAD_SHEET_TAB}!A:E`,
      valueInputOption: "USER_ENTERED",
      insertDataOption: "INSERT_ROWS",
      requestBody: { values: [[leadSheetSafe(name), `'${number}`, leadIstNow(), leadSheetSafe(String(text || "").slice(0, 200)), "WhatsApp"]] },
    });
    console.log(`[wa-leads] new lead ${name || "(no name)"} ${number}`);
  } catch (e) {
    // Lead capture must NEVER break the bot. Firestore doc (if created) keeps
    // the lead even when the sheet write fails.
    console.error("[wa-leads] capture failed:", e && e.message);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// CLOUD FUNCTION
// ═══════════════════════════════════════════════════════════════════════════

exports.whatsappWebhook = onRequest(
  {
    region: REGION,
    timeoutSeconds: 60,
    secrets: ["WHATSAPP_TOKEN", "WHATSAPP_PHONE_ID", "WHATSAPP_APP_SECRET", "GEMINI_API_KEY"],
  },
  async (req, res) => {
    if (req.method === "GET") {
      const mode = req.query["hub.mode"];
      const token = req.query["hub.verify_token"];
      const challenge = req.query["hub.challenge"];
      if (mode === "subscribe" && token === VERIFY_TOKEN) {
        console.log("[bot] Webhook verified successfully!");
        return res.status(200).send(challenge);
      }
      return res.sendStatus(403);
    }

    if (req.method === "POST") {
      if (!verifyMetaSignature(req)) {
        console.warn("[bot] REJECTED POST — invalid or missing X-Hub-Signature-256");
        return res.sendStatus(403);
      }
      try {
        const body = req.body;
        console.log("[bot] Webhook received (verified):", JSON.stringify(body).slice(0, 500));
        const entry = body.entry?.[0];
        const changes = entry?.changes?.[0];
        const value = changes?.value;
        const messages = value?.messages;
        if (!messages || messages.length === 0) {
          return res.sendStatus(200);
        }
        const message = messages[0];
        const from = message.from;
        const contacts = value?.contacts || [];
        const profileName = contacts.find((c) => c.wa_id === from)?.profile?.name || contacts[0]?.profile?.name || "";
        const msgBody = message.text?.body || message.button?.text || message.interactive?.list_reply?.title || "";
        console.log(`[bot] Message from ${from}: ${msgBody}`);
        await captureLeadSafe(from, profileName, msgBody); // sheet lead log — never throws
        await processMessage(from, msgBody);
        return res.sendStatus(200);
      } catch (e) {
        console.error("[bot] Error processing webhook:", e);
        return res.sendStatus(200);
      }
    }
    res.sendStatus(405);
  }
);

console.log("[bot] WhatsApp AI bot v3 loaded (Gemini extraction + auto-book + schema-matched)");
