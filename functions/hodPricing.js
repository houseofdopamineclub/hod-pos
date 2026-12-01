// ════════════════════════════════════════════════════════════════════════
// HOD — SERVER-SIDE PRICE STACK  (Phase 3 — money writes move server-side)
// ────────────────────────────────────────────────────────────────────────
//
// This module is a BYTE-FOR-BYTE server mirror of the customer-site price
// stack in hodclub-patched/index.html. It exists so the Cloud Functions can
// recompute the TRUE price of every self-ordered item instead of trusting
// whatever price the browser POSTs — defeating a DevTools forgery that sets
// `p:0` (or a forged `alc:true` to dodge GST) before placing an order.
//
// THE CLIENT STACK WE MIRROR (do not "improve" — parity is the contract):
//   1. venueMenu/{tab}  (food / liquor / nab / smoke) holds the BASE price.
//      Per-tab t/alc defaults are applied when the item omits them:
//        food   → t:'food',  alc:false
//        liquor → t:'drink', alc:true
//        nab    → t:'drink', alc:false
//        smoke  → t:'drink', alc:false
//      (TAB_DEFAULT_T / TAB_DEFAULT_ALC + tagItems() in index.html)
//      Items flagged oos:true are skipped (visibleOnly()).
//   2. LIVE MENU CATEGORIES (menuCategories, isLive===true) — when 1+ are
//      live the menu shows ONLY items whose lowercased name appears in a
//      live category, with that category's MAX discount% applied:
//        p = round(base * (1 - d/100) * 100) / 100         (_hodApplyLiveCats)
//   3. POS OVERRIDES (posMenuOverrides, doc id = slug of name) — discount
//      percent THEN flat amount, applied on top of the live-cat price:
//        pct: max(0, round((base - base*pct/100)*100)/100)  (_effPrice)
//        amt: max(0, round((base - amt)*100)/100)
//   So the effective cart price = override( liveCat( base ) ), in that order.
//
//   4. hodComputeBreakdown — SC 10% on the discounted subtotal, GST 5% on
//      (food + non-alcoholic + SC) — ALCOHOL IS GST-EXEMPT — then a single
//      whole-rupee round of (discountedSub + SC + GST). A self-order round's
//      roundTotal == grandTotal of that round's cart at disc 0 / SC on.
//
// FAIL-OPEN PHILOSOPHY (Khushi's rule — never block the guest):
//   - Any per-collection read failure degrades to an empty map (no override
//     / no live-cat filter), never a hard error.
//   - When the server CAN price an item it uses the SERVER price (forgery
//     defeated). When it canNOT (item missing from the loaded menu, or live
//     categories are active and the item is not in one) it accepts the
//     client-claimed price but stamps priceUnverified:true for audit — so a
//     brand-new / edge-case item can still be ordered, it's just flagged.
// ════════════════════════════════════════════════════════════════════════

const GST_RATE = 0.05, SC_RATE = 0.10;
const TABS = ['food', 'liquor', 'nab', 'smoke'];
const TAB_DEFAULT_T   = { food: 'food',  liquor: 'drink', nab: 'drink', smoke: 'drink' };
const TAB_DEFAULT_ALC = { food: false,   liquor: true,    nab: false,   smoke: false };
const HOD_TOBACCO_RE = /\b(?:cigs?|cigars?|cigarettes?|tobacco|paan|hookahs?|hooka|sheesha|shisha|vapes?|smokes?)\b/i;

function isTobaccoItem(it, tab) {
  if (tab === 'smoke' || (it && it.cat && /smoke/i.test(String(it.cat)))) return true;
  if (it && it.tobacco === true) return true;
  const t = String((it && it.t) || 'drink').toLowerCase();
  if (t === 'food') return false;
  return HOD_TOBACCO_RE.test(String((it && it.n) || ''));
}

// Slug used as the posMenuOverrides doc id — identical to _ovKey in index.html.
function ovKey(name) {
  return String(name == null ? '' : name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// ── hodComputeBreakdown — byte-for-byte mirror of the client function.
//    Only the fields the server needs are returned (grandTotal is the one
//    that matters for round/bill totals). Math is identical so the customer
//    "VIEW BILL" total and the captain's printed bill stay rupee-exact.
function computeBreakdown(items, discPct, scOn) {
  let foodSub = 0, alcSub = 0, nonAlcSub = 0, tobaccoSub = 0;
  (items || []).forEach(function (it) {
    const line = (it.p || 0) * (it.qty || 0);
    const t = it.t || 'drink';
    if (isTobaccoItem(it)) tobaccoSub += line;
    else if (t === 'food') foodSub += line;
    else if (it.alc === false) nonAlcSub += line;
    else alcSub += line;
  });
  const subtotal = foodSub + alcSub + nonAlcSub + tobaccoSub;
  const pct = Math.min(100, Math.max(0, discPct || 0));
  const factor = (100 - pct) / 100;
  const dFood = foodSub * factor, dAlc = alcSub * factor, dNonAlc = nonAlcSub * factor, dTobacco = tobaccoSub * factor;
  const discountedSub = dFood + dAlc + dNonAlc + dTobacco;
  const discount = Math.round((subtotal - discountedSub) * 100) / 100;
  const scApplied = (scOn === false) ? false : true;
  const scBase = dFood + dAlc + dNonAlc; // tobacco excluded from SC & GST (matches POS computeHodBreakdownAdjusted)
  const sc = scApplied ? Math.round(scBase * SC_RATE * 100) / 100 : 0;
  const gstBase = dFood + dNonAlc + sc; // alcohol & tobacco exempt from GST
  const gst = Math.round(gstBase * GST_RATE * 100) / 100;
  const raw = discountedSub + sc + gst;
  const grandTotal = Math.round(raw);
  return { subtotal: subtotal, serviceCharge: sc, gst: gst, grandTotal: grandTotal, discount: discount, discountPct: pct };
}

// ── Load the effective base menu: slug -> { name, base, t, alc, cat }.
//    Reads all four venueMenu tab docs; fail-open per tab. First writer wins
//    per slug (the customer wallet would show every tab, but for PRICING we
//    only need one authoritative base per slug).
async function loadMenu(db) {
  const map = {};
  for (const tab of TABS) {
    let cats = null;
    try {
      const snap = await db.collection('venueMenu').doc(tab).get();
      if (snap.exists) {
        const d = snap.data() || {};
        if (Array.isArray(d.categories)) cats = d.categories;
      }
    } catch (e) {
      console.warn('[hodPricing] venueMenu/' + tab + ' read failed:', e && e.message);
    }
    if (!Array.isArray(cats)) continue;
    const dt = TAB_DEFAULT_T[tab], da = TAB_DEFAULT_ALC[tab];
    cats.forEach(function (c) {
      (c.items || []).forEach(function (it) {
        if (!it || it.oos === true) return; // visibleOnly: skip out-of-stock
        const name = String(it.n || '');
        const slug = ovKey(name);
        if (!slug) return;
        if (slug in map) return; // first writer wins
        map[slug] = {
          name: name,
          base: Number(it.p) || 0,
          t: (it.t === undefined) ? dt : it.t,
          alc: (it.alc === undefined) ? da : it.alc,
          cat: c.cat || '',
          tobacco: tab === 'smoke' || isTobaccoItem({ n: name, t: (it.t === undefined) ? dt : it.t, cat: c.cat || '' }, tab),
        };
      });
    });
  }
  return map;
}

// ── Live-cat discount map: lowercased trimmed name -> max discount%.
async function loadLiveCatMap(db) {
  const m = {};
  try {
    const snap = await db.collection('menuCategories').get();
    snap.forEach(function (d) {
      const c = d.data() || {};
      if (!c || c.isLive !== true) return;
      (c.items || []).forEach(function (it) {
        const k = String((it && it.name) || '').toLowerCase().trim();
        if (!k) return;
        const dd = Number(c.discountPercent || 0);
        if (m[k] === undefined || dd > m[k]) m[k] = dd;
      });
    });
  } catch (e) {
    console.warn('[hodPricing] menuCategories read failed (fail-open → no live-cat filter):', e && e.message);
  }
  return m;
}

// ── POS overrides map: slug -> { discountPercent, discountAmount, ... }.
async function loadOverrides(db) {
  const m = {};
  try {
    const snap = await db.collection('posMenuOverrides').get();
    snap.forEach(function (d) {
      const data = d.data() || {};
      const slug = data.menuItemId || d.id; // d.id IS the slug for well-formed docs
      if (slug) m[slug] = data;
    });
  } catch (e) {
    console.warn('[hodPricing] posMenuOverrides read failed (fail-open → no overrides):', e && e.message);
  }
  return m;
}

function applyOverride(base, ov) {
  if (!ov) return base;
  if (ov.discountPercent) return Math.max(0, Math.round((base - base * ov.discountPercent / 100) * 100) / 100);
  if (ov.discountAmount)  return Math.max(0, Math.round((base - ov.discountAmount) * 100) / 100);
  return base;
}

// ── Load the tab to bill, robust to the cover-doc-id ambiguity in the
//    client (placeBtn writes rounds to covers/{slug(bookingId||ref)} while
//    checkout writes status to covers/{ref}). We read the cover first and,
//    if it has no rounds, fall back to the linked / bookingRef table doc —
//    which always carries the mirrored rounds. Bill prices are the STORED
//    round prices (already server-priced at placement time), recomputed only
//    for SC/GST/discount via computeBreakdown — so the figure equals what the
//    customer saw on screen.
//    opts: { coverDocId?, bookingRef?, linkedTableRef? }
//    → { items, discPct, scOn, total, rounds }
async function loadTabForBill(db, opts) {
  opts = opts || {};
  let rounds = null, discPct = 0, scOn = true;

  if (opts.coverDocId) {
    try {
      const snap = await db.collection('covers').doc(opts.coverDocId).get();
      if (snap.exists) {
        const d = snap.data() || {};
        if (Array.isArray(d.tabRounds) && d.tabRounds.length) {
          rounds = d.tabRounds; discPct = Number(d.billDiscountPct || 0); scOn = d.billScOn !== false;
        }
      }
    } catch (e) { console.warn('[hodPricing] bill cover read failed:', e && e.message); }
  }

  if (!rounds) {
    try {
      let tdoc = null;
      if (opts.linkedTableRef) {
        const s = await db.collection('tableReservations').doc(opts.linkedTableRef).get();
        if (s.exists) tdoc = s.data() || {};
      } else if (opts.bookingRef) {
        const qs = await db.collection('tableReservations').where('bookingRef', '==', opts.bookingRef).get();
        if (!qs.empty) tdoc = qs.docs[0].data() || {};
      }
      if (tdoc && Array.isArray(tdoc.tabRounds)) {
        rounds = tdoc.tabRounds; discPct = Number(tdoc.billDiscountPct || 0); scOn = tdoc.billScOn !== false;
      }
    } catch (e) { console.warn('[hodPricing] bill table read failed:', e && e.message); }
  }

  rounds = rounds || [];
  const items = [];
  rounds.forEach(function (r) { (r && r.items || []).forEach(function (i) { items.push(i); }); });
  const total = items.length ? computeBreakdown(items, discPct, scOn).grandTotal : 0;
  return { items: items, discPct: discPct, scOn: scOn, total: total, rounds: rounds };
}

// ── Load everything once per request.
async function loadPricingContext(db) {
  const [menu, liveCatMap, overrides] = await Promise.all([
    loadMenu(db), loadLiveCatMap(db), loadOverrides(db),
  ]);
  return { menu: menu, liveCatMap: liveCatMap, overrides: overrides };
}

// ── Price a single requested item. Returns the SERVER-trusted line:
//    { n, p, qty, cat, t, alc, priceCorrected?, priceUnverified? }.
//    `req` is the client-claimed { n, qty, cat?, t?, alc?, p? }.
function priceItem(ctx, req) {
  const name = String((req && req.n) || '');
  const qty = Math.max(0, Number((req && req.qty) || 0));
  const slug = ovKey(name);
  const entry = ctx.menu[slug];
  const liveKeys = Object.keys(ctx.liveCatMap);
  const liveActive = liveKeys.length > 0;
  const lk = name.toLowerCase().trim();
  const inLive = liveActive ? (lk in ctx.liveCatMap) : true;

  // Can the server authoritatively price this item?
  //   - must exist in the loaded menu, AND
  //   - if live categories are active, the item must be in a live category
  //     (otherwise the client would have HIDDEN it — it's not orderable).
  if (entry && inLive) {
    let p = entry.base;
    if (liveActive) {
      const d = ctx.liveCatMap[lk];
      if (d > 0) p = Math.round(entry.base * (1 - d / 100) * 100) / 100;
    }
    p = applyOverride(p, ctx.overrides[slug]);
    const out = {
      n: entry.name,
      p: p,
      qty: qty,
      cat: (req && req.cat) || entry.cat || '',
      // t/alc ALWAYS from the server menu entry (defeats GST-exemption forgery)
      t: entry.t,
      alc: entry.alc,
      ...(entry.tobacco ? { tobacco: true } : {}),
    };
    const claimed = Number((req && req.p));
    if (Number.isFinite(claimed) && Math.abs(claimed - p) > 0.01) out.priceCorrected = true;
    return out;
  }

  // FAIL-OPEN: server can't price it → accept the client price but flag it.
  const claimedP = Number((req && req.p));
  return {
    n: name,
    p: Number.isFinite(claimedP) ? Math.max(0, claimedP) : 0,
    qty: qty,
    cat: (req && req.cat) || '',
    t: (req && req.t) || 'drink',
    alc: (req && req.alc) === false ? false : ((req && req.t) === 'food' ? false : true),
    priceUnverified: true,
  };
}

// ── Price a whole cart of requested items (drops zero-qty lines).
function priceItems(ctx, items) {
  return (items || [])
    .map(function (it) { return priceItem(ctx, it); })
    .filter(function (it) { return it.qty > 0; });
}

module.exports = {
  GST_RATE: GST_RATE, SC_RATE: SC_RATE, TABS: TABS,
  ovKey: ovKey,
  computeBreakdown: computeBreakdown,
  loadTabForBill: loadTabForBill,
  loadPricingContext: loadPricingContext,
  priceItem: priceItem,
  priceItems: priceItems,
};
