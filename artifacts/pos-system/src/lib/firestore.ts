import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  addDoc,
  deleteDoc,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
  runTransaction,
  serverTimestamp,
  Timestamp,
  type Unsubscribe,
} from "firebase/firestore";

function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    out[k] = v;
  }
  return out as T;
}

import { db, authReady } from "./firebase";
import type {
  POSOrder, POSBill, KOTTicket, TableReservation, OrderItem,
  POSShift, PaymentMethod, StaffMember, AuditLogEntry, CompRecord,
  WastageRecord, HappyHourConfig, AggregatorSettings, AggregatorOrder,
  MenuOverride,
} from "./types";
import { VENUE_MENU_TAB_ORDER, type VenueMenuTab, type VenueMenuTabId } from "./venue-menu";
import { buildEffectiveMenu } from "./effective-menu";
import type { HodMenuItem } from "./hod-menu";
import { HOD_MENU_ITEMS } from "./hod-menu";
import { nanoid } from "./utils-pos";
import { sanitizePeakConfig, validPeakPct, peakPrice, type PeakPricingConfig } from "./peak-pricing";

const ORDERS_COL = "posOrders";
const BILLS_COL = "posBills";
const KOT_COL = "posKOTs";
const TABLE_RES_COL = "tableReservations";
const BILL_COUNTER_COL = "posConfig";
const SHIFTS_COL = "posShifts";
const STAFF_COL = "posStaff";
const AUDIT_COL = "posAuditLog";
const COMP_COL = "posComps";
const WASTAGE_COL = "posWastage";
const HAPPY_HOUR_COL = "posHappyHour";
const AGG_SETTINGS_COL = "posAggregatorSettings";
const AGG_ORDERS_COL = "posAggregatorOrders";
const MENU_OVERRIDES_COL = "posMenuOverrides";
const VENUE_SETTINGS_COL = "venueSettings";
const VENUE_MENU_COL = "venueMenu";

// 🔴 2026-05-24 — REVERTED Kimi's "date filter" patch. `tableReservations` is
// keyed by tableId (T1, T2, ...) — one doc per PHYSICAL table, ~30 docs total.
// Docs do NOT carry a `date` field, so the filter returned 0 rows and the
// floor went empty. This collection is tiny and is NOT a read leak.
// `dateFilter` is kept in the signature for backwards-compat with FloorView,
// but is intentionally ignored.
export function subscribeToTableReservations(
  cb: (data: Record<string, TableReservation>) => void,
  _dateFilter?: string,
): Unsubscribe {
  return onSnapshot(collection(db, TABLE_RES_COL), (snap) => {
    const result: Record<string, TableReservation> = {};
    snap.forEach((d) => {
      result[d.id] = { tableId: d.id, ...d.data() } as TableReservation;
    });
    cb(result);
  }, () => { cb({}); });
}

export async function createOrder(order: Omit<POSOrder, "id">): Promise<string> {
  const cleanOrder = stripUndefined({ ...order });
  if (cleanOrder.items) cleanOrder.items = cleanItems(cleanOrder.items);
  const ref = await addDoc(collection(db, ORDERS_COL), {
    ...cleanOrder,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await setDoc(
    doc(db, TABLE_RES_COL, order.tableId),
    { status: "occupied", orderId: ref.id, updatedAt: serverTimestamp() },
    { merge: true }
  );
  return ref.id;
}

export async function getOrder(orderId: string): Promise<POSOrder | null> {
  const snap = await getDoc(doc(db, ORDERS_COL, orderId));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() } as POSOrder;
}

export function subscribeToOrder(
  orderId: string,
  cb: (order: POSOrder | null) => void
): Unsubscribe {
  return onSnapshot(doc(db, ORDERS_COL, orderId), (snap) => {
    if (!snap.exists()) { cb(null); return; }
    cb({ id: snap.id, ...snap.data() } as POSOrder);
  }, () => { cb(null); });
}

export function subscribeToTableOrder(
  tableId: string,
  cb: (order: POSOrder | null) => void
): Unsubscribe {
  const q = query(
    collection(db, ORDERS_COL),
    where("tableId", "==", tableId),
    where("status", "==", "open"),
    orderBy("createdAt", "desc"),
    limit(1)
  );
  return onSnapshot(q, (snap) => {
    if (snap.empty) { cb(null); return; }
    const d = snap.docs[0];
    cb({ id: d.id, ...d.data() } as POSOrder);
  }, () => { cb(null); });
}

export function subscribeToActiveOrders(
  cb: (orders: POSOrder[]) => void
): Unsubscribe {
  const q = query(
    collection(db, ORDERS_COL),
    where("status", "==", "open"),
    orderBy("createdAt", "desc")
  );
  return onSnapshot(q, (snap) => {
    cb(snap.docs.map((d) => ({ id: d.id, ...d.data() } as POSOrder)));
  }, () => { cb([]); });
}

export async function addItemsToOrder(
  orderId: string,
  newItems: OrderItem[]
): Promise<void> {
  const snap = await getDoc(doc(db, ORDERS_COL, orderId));
  if (!snap.exists()) throw new Error("Order not found");
  const order = snap.data() as POSOrder;
  const merged = [...(order.items || []), ...cleanItems(newItems)];
  await updateDoc(doc(db, ORDERS_COL, orderId), {
    items: merged,
    updatedAt: serverTimestamp(),
  });
}

export async function updateOrderItems(
  orderId: string,
  items: OrderItem[]
): Promise<void> {
  await updateDoc(doc(db, ORDERS_COL, orderId), {
    items: cleanItems(items),
    updatedAt: serverTimestamp(),
  });
}

export async function updateOrderStatus(
  orderId: string,
  status: POSOrder["status"]
): Promise<void> {
  await updateDoc(doc(db, ORDERS_COL, orderId), {
    status,
    updatedAt: serverTimestamp(),
  });
}

export async function voidOrderItem(
  orderId: string,
  itemId: string,
  reason: string,
  staffName: string
): Promise<void> {
  const snap = await getDoc(doc(db, ORDERS_COL, orderId));
  if (!snap.exists()) throw new Error("Order not found");
  const order = snap.data() as POSOrder;
  const items = order.items.map((item: OrderItem) => {
    if (item.id === itemId) {
      return { ...item, status: "void" as const, voidReason: reason, voidBy: staffName, voidAt: Timestamp.now() };
    }
    return item;
  });
  await updateDoc(doc(db, ORDERS_COL, orderId), { items, updatedAt: serverTimestamp() });
}

export async function sendKOT(kot: Omit<KOTTicket, "id">): Promise<string> {
  const ref = await addDoc(collection(db, KOT_COL), {
    ...kot,
    sentAt: serverTimestamp(),
    printCount: 1,
  });
  const snap = await getDoc(doc(db, ORDERS_COL, kot.orderId));
  if (snap.exists()) {
    const order = snap.data() as POSOrder;
    const kotItemNames = new Set(kot.items.map((ki) => ki.name));
    const updatedItems = order.items.map((item: OrderItem) => {
      if (kotItemNames.has(item.name) && item.status === "pending") {
        return { ...item, status: "sent" as const, sentAt: Timestamp.now() };
      }
      return item;
    });
    const kotNumbers = [...(order.kotNumbers || []), kot.kotNumber];
    await updateDoc(doc(db, ORDERS_COL, kot.orderId), {
      items: updatedItems,
      kotNumbers,
      updatedAt: serverTimestamp(),
    });
  }
  return ref.id;
}

export function subscribeToKOTs(
  cb: (kots: KOTTicket[]) => void
): Unsubscribe {
  const q = query(
    collection(db, KOT_COL),
    where("status", "in", ["pending", "in-progress"]),
    orderBy("sentAt", "asc")
  );
  return onSnapshot(q, (snap) => {
    cb(snap.docs.map((d) => ({ id: d.id, ...d.data() } as KOTTicket)));
  }, () => { cb([]); });
}

export async function updateKOTStatus(
  kotId: string,
  status: KOTTicket["status"]
): Promise<void> {
  await updateDoc(doc(db, KOT_COL, kotId), { status });
}

async function getNextBillNumber(): Promise<string> {
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const configRef = doc(db, BILL_COUNTER_COL, "billCounter");
  const key = `count_${today}`;
  const count = await runTransaction(db, async (tx) => {
    const snap = await tx.get(configRef);
    const data = snap.exists() ? snap.data() : {};
    const next = ((data[key] as number) || 0) + 1;
    tx.set(configRef, { [key]: next }, { merge: true });
    return next;
  });
  return `HOD-${today}-${String(count).padStart(4, "0")}`;
}

export async function createBill(bill: Omit<POSBill, "id" | "billNumber">): Promise<string> {
  const billNumber = await getNextBillNumber();
  const activeShift = await getCurrentOpenShift().catch(() => null);
  const ref = await addDoc(collection(db, BILLS_COL), stripUndefined({
    ...bill,
    billNumber,
    shiftId: activeShift?.id ?? null,
    printCount: 1,
    createdAt: serverTimestamp(),
  }));
  return ref.id;
}

export async function getBill(billId: string): Promise<POSBill | null> {
  const snap = await getDoc(doc(db, BILLS_COL, billId));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() } as POSBill;
}

export async function incrementBillPrintCount(billId: string): Promise<void> {
  const snap = await getDoc(doc(db, BILLS_COL, billId));
  if (!snap.exists()) return;
  const current = (snap.data().printCount as number) || 1;
  await updateDoc(doc(db, BILLS_COL, billId), { printCount: current + 1 });
}

export async function markBillPaid(
  billId: string,
  orderId: string,
  tableId: string
): Promise<void> {
  await updateDoc(doc(db, BILLS_COL, billId), {
    status: "paid",
    paidAt: serverTimestamp(),
  });
  await updateDoc(doc(db, ORDERS_COL, orderId), {
    status: "paid",
    updatedAt: serverTimestamp(),
  });
  await setDoc(
    doc(db, TABLE_RES_COL, tableId),
    { status: "available", orderId: null, guestName: null, partySize: null, seatedAt: null, updatedAt: serverTimestamp() },
    { merge: true }
  );
}

// 🩹 2026-07-13 GHOST-STAFF FIX — the old query used orderBy("name"), and
// Firestore SILENTLY EXCLUDES docs that lack the ordered field. Any posStaff
// doc missing `name` (e.g. a partial write or a migration leftover) was
// invisible to Boss Mode → Staff while remaining fully loggable server-side
// (staffLogin only checks the roster doc + posStaffSecrets hash). We now
// fetch the WHOLE collection unordered and sort client-side, nameless docs
// first so ghosts surface at the top of the list instead of hiding.
export function subscribeToStaff(cb: (staff: StaffMember[]) => void, onError?: (err: Error) => void): Unsubscribe {
  const q = query(collection(db, STAFF_COL));
  return onSnapshot(q, (snap) => {
    const rows = snap.docs
      .filter((d) => d.id !== "managerPinConfig") // legacy venue-PIN doc, not a staffer
      .map((d) => {
        const data = d.data();
        // Record which auth-relevant fields the RAW doc is missing. We do NOT
        // inject defaults here — the staff-context seed merge must keep working
        // (partial docs are normal for seeded staffers). staff-context strips
        // this marker for seeded IDs and normalizes true ghosts to match the
        // server's semantics (missing `active` ⇒ ACTIVE, per staffLogin CF).
        const missing: string[] = [];
        if (!(typeof data.name === "string" && data.name.trim())) missing.push("name");
        if (typeof data.role !== "string") missing.push("role");
        if (typeof data.active !== "boolean") missing.push("active");
        const row = { id: d.id, ...data } as StaffMember;
        if (missing.length > 0) row.incompleteFields = missing;
        return row;
      });
    rows.sort((a, b) => {
      const an = (a.name || "").trim();
      const bn = (b.name || "").trim();
      if (!an && bn) return -1;   // ghosts (no name) first — must be visible
      if (an && !bn) return 1;
      if (!an && !bn) return (a.id || "").localeCompare(b.id || "");
      return an.localeCompare(bn);
    });
    cb(rows);
  }, (err) => {
    cb([]);
    onError?.(err);
  });
}

export async function addStaffMember(staff: Omit<StaffMember, "id">): Promise<string> {
  const ref = await addDoc(collection(db, STAFF_COL), {
    ...staff,
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

/** 🆕 2026-05-23 — Idempotent upsert by stable doc id (e.g. Emp ID "hod-001").
 * Used by the "Seed Door Staff" button so re-clicks don't duplicate rows.
 * Returns `"created"` on first write, `"existed"` if the doc already exists
 * (and merge happens — but PIN/role/active are NOT overwritten so an admin's
 * later edits stay intact). */
export async function upsertStaffMember(
  id: string,
  staff: Omit<StaffMember, "id">
): Promise<"created" | "existed"> {
  const ref = doc(db, STAFF_COL, id);
  const snap = await getDoc(ref);
  if (snap.exists()) return "existed";
  await setDoc(ref, { ...staff, createdAt: serverTimestamp() });
  return "created";
}

// 🆕 2026-06-05 v3.228 — UPSERT, not update. Seed/fallback staff (e.g. HOD129)
// live only in the in-app FALLBACK_STAFF roster — they have NO posStaff doc until
// someone edits them. `updateDoc` throws "No document to update" on those rows, so
// editing a never-saved staffer's PIN/role/access failed. `setDoc(..., {merge:true})`
// creates the doc on first edit and merges on subsequent edits.
// 🆕 2026-07-04 (Boss PIN live bug) — raw single-doc read of a posStaff row.
// subscribeToStaff orderBy("name") SILENTLY EXCLUDES docs that lack a `name`
// field, so a partial setDoc (e.g. {pin} only) creates a doc the roster
// listener never sees. This getter lets callers detect + heal such orphans.
export async function getStaffDocRaw(id: string): Promise<Record<string, unknown> | null> {
  await authReady; // reads before anonymous sign-in completes get permission-denied
  const snap = await getDoc(doc(db, STAFF_COL, id));
  return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
}

// 🩹 One-shot heal for the OWNER row: if a previous Boss-PIN rotation left a
// {pin}-only doc (invisible to the orderBy("name") roster query), patch in
// name/role/active so every tablet's listener picks the rotated PIN up.
// Returns a status so UIs can surface the truth. Fail-open on error.
export type OwnerHealStatus = "ok" | "healed" | "missing" | "error";
export async function healOwnerStaffDoc(ownerId: string): Promise<OwnerHealStatus> {
  try {
    const raw = await getStaffDocRaw(ownerId);
    if (!raw || typeof raw.pin !== "string" || !raw.pin) return "missing";
    if ("name" in raw) return "ok";
    await updateStaffMember(ownerId, { name: "Owner", role: "admin", active: true });
    return "healed";
  } catch {
    return "error";
  }
}

export async function updateStaffMember(id: string, data: Partial<StaffMember>): Promise<void> {
  await setDoc(
    doc(db, STAFF_COL, id),
    { ...stripUndefined(data as Record<string, unknown>), updatedAt: serverTimestamp() },
    { merge: true },
  );
}

export async function deleteStaffMember(id: string): Promise<void> {
  await deleteDoc(doc(db, STAFF_COL, id));
}

export async function logAudit(entry: Omit<AuditLogEntry, "id">): Promise<void> {
  await addDoc(collection(db, AUDIT_COL), {
    ...entry,
    timestamp: serverTimestamp(),
  });
}

export async function addCompRecord(record: Omit<CompRecord, "id">): Promise<string> {
  const ref = await addDoc(collection(db, COMP_COL), {
    ...record,
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

export async function getTodayComps(captainId: string): Promise<CompRecord[]> {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const q = query(
    collection(db, COMP_COL),
    where("captainId", "==", captainId),
    where("createdAt", ">=", Timestamp.fromDate(startOfDay))
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as CompRecord));
}

export async function addWastage(record: Omit<WastageRecord, "id">): Promise<string> {
  const ref = await addDoc(collection(db, WASTAGE_COL), {
    ...record,
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

export function subscribeToHappyHour(cb: (config: HappyHourConfig | null) => void): Unsubscribe {
  return onSnapshot(doc(db, HAPPY_HOUR_COL, "current"), (snap) => {
    if (!snap.exists()) { cb(null); return; }
    cb({ id: snap.id, ...snap.data() } as HappyHourConfig);
  }, () => { cb(null); });
}

export async function updateHappyHour(config: Partial<HappyHourConfig>): Promise<void> {
  await setDoc(doc(db, HAPPY_HOUR_COL, "current"), {
    ...config,
    updatedAt: serverTimestamp(),
  }, { merge: true });
}

// ── Venue-wide EDC default vendor ────────────────────────────────────────
// Owner-managed default card-machine vendor. Stored at
// `venueSettings/edc.defaultVendor`. Door Mode reads this on load and uses
// it as the default before the per-device localStorage override applies.
// Switching here takes effect on the next bouncer who opens Door Mode —
// no rebuild/redeploy needed.
export type EdcDefaultVendor = "razorpay" | "pinelabs";

export function subscribeToEdcDefaultVendor(
  cb: (vendor: EdcDefaultVendor | null) => void,
): Unsubscribe {
  return onSnapshot(doc(db, VENUE_SETTINGS_COL, "edc"), (snap) => {
    if (!snap.exists()) { cb(null); return; }
    const v = (snap.data() as { defaultVendor?: string }).defaultVendor;
    cb(v === "pinelabs" || v === "razorpay" ? v : null);
  }, () => { cb(null); });
}

export async function setEdcDefaultVendor(vendor: EdcDefaultVendor, updatedBy?: string): Promise<void> {
  await setDoc(doc(db, VENUE_SETTINGS_COL, "edc"), {
    defaultVendor: vendor,
    updatedBy: updatedBy || "",
    updatedAt: serverTimestamp(),
  }, { merge: true });
}

// ── Editable customer menu (per-tab) ─────────────────────────────────────
// Backs the "📋 Menu Editor" admin tab and the hodclub.in customer wallet.
// One Firestore doc per tab at `venueMenu/{tabId}` keeps reads cheap and
// avoids a collection query on the wallet's hot path.
export function subscribeToVenueMenuTab(
  tabId: VenueMenuTabId,
  cb: (tab: VenueMenuTab | null) => void,
): Unsubscribe {
  return onSnapshot(doc(db, VENUE_MENU_COL, tabId), (snap) => {
    if (!snap.exists()) { cb(null); return; }
    cb({ tabId, ...(snap.data() as Omit<VenueMenuTab, "tabId">) });
  }, () => { cb(null); });
}

export async function getVenueMenuTab(tabId: VenueMenuTabId): Promise<VenueMenuTab | null> {
  const snap = await getDoc(doc(db, VENUE_MENU_COL, tabId));
  if (!snap.exists()) return null;
  return { tabId, ...(snap.data() as Omit<VenueMenuTab, "tabId">) };
}

import { sameJson } from "./menu-photo-model.ts";
export async function saveVenueMenuTab(
  tabId: VenueMenuTabId,
  categories: VenueMenuTab["categories"],
  updatedBy?: string,
  // 🆕 Optional optimistic-concurrency guard (Menu Editor). `expectedCategories`
  // is the server version the draft was based on; `null` = doc must not exist
  // yet. Mismatch throws code "menu-conflict" and writes nothing. Omitted →
  // legacy unconditional write (other callers unchanged).
  guard?: { expectedCategories: VenueMenuTab["categories"] | null },
): Promise<void> {
  // Full replace (not merge) — the editor sends the entire categories array
  // every save, so a stale `categories` field on the doc would shadow deletes.
  const ref = doc(db, VENUE_MENU_COL, tabId);
  const payload = {
    tabId,
    categories,
    updatedBy: updatedBy || "",
    updatedAt: serverTimestamp(),
  };
  if (!guard) { await setDoc(ref, payload); return; }
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const current = snap.exists() ? ((snap.data() as VenueMenuTab).categories || []) : null;
    const expected = guard.expectedCategories;
    const match = expected === null
      ? current === null
      : current !== null && sameJson(current, expected);
    if (!match) {
      const err = new Error("This menu tab was published from another device after you started editing.") as Error & { code?: string };
      err.code = "menu-conflict";
      throw err;
    }
    tx.set(ref, payload);
  });
}

// ── Effective ordering menu (venueMenu merged over static) ────────────────
// One shared, ref-counted subscription to all 4 venueMenu tab docs. Multiple
// callers (Bar, Captain, Menu CRM) share ONE set of 4 listeners, so the read
// cost is 4 tiny docs total regardless of how many screens are mounted, and
// they only fire when a manager edits the menu (rare). Fail-open: a tab read
// error leaves that tab null → buildEffectiveMenu falls back to the static
// list for it, so the ordering menu never goes empty.
let _emItems: HodMenuItem[] = HOD_MENU_ITEMS;
const _emTabs: Partial<Record<VenueMenuTabId, VenueMenuTab | null>> = {};
let _emSubs: Array<(items: HodMenuItem[]) => void> = [];
let _emUnsubs: Unsubscribe[] | null = null;

// Unfiltered published rows retain stock and photo metadata for fixed event menus.
export function publishedMenuLines() {
  return VENUE_MENU_TAB_ORDER.flatMap(id => (_emTabs[id]?.categories || []).flatMap(c => (c.items || []).map(it=>({...it,menuTab:id,menuSection:c.cat}))));
}
function _emRecompute() {
  try {
    _emItems = buildEffectiveMenu(_emTabs);
  } catch {
    _emItems = HOD_MENU_ITEMS; // fail-open
  }
  _vegBySlug = null; // 🆕 2026-07-02 — veg lookup rebuilds lazily off the new menu
  _baseBySlug = null; // 🆕 2026-12-09 — peak base-price lookup too
  for (const cb of _emSubs) { try { cb(_emItems); } catch { /* ignore */ } }
}

// 🆕 2026-07-02 (Khushi — kitchen chit printed [NV] for VEG items) — SYNCHRONOUS
// name→isVeg lookup for KOT-time backfill. Some order sources (customer wallet
// self-orders, bar cover activation, legacy rounds) historically stored round
// items WITHOUT the `v` flag, so the print-server defaulted every food item to
// [NV]. printKOT now backfills a missing flag from the SAME effective menu the
// pickers render (module cache `_emItems` — live venueMenu when subscribed,
// static HOD_MENU_ITEMS otherwise). ZERO extra reads; rebuilt lazily only when
// the menu itself changes. Returns undefined when the item is unknown (custom /
// off-menu names) — callers must then leave `v` absent, NEVER guess.
let _vegBySlug: Map<string, boolean> | null = null;
export function vegForMenuItem(itemName: string): boolean | undefined {
  try {
    if (!_vegBySlug) {
      _vegBySlug = new Map();
      for (const m of _emItems) {
        if (typeof m.isVeg === "boolean") _vegBySlug.set(menuOverrideKey(m.name), m.isVeg);
      }
    }
    return _vegBySlug.get(menuOverrideKey(itemName));
  } catch {
    return undefined; // fail-open — chit prints without a veg tag change
  }
}

// 🆕 2026-12-09 (owner — PEAK PRICE) — name → set of BASE menu prices from the
// same effective menu the pickers render. A picker line is only hiked when its
// price is still exactly a base price (i.e. no live-category / override
// discount touched it), so peak never stacks with a discount. Also used by the
// print markers to recognise hiked lines. Rebuilt lazily when the menu changes.
let _baseBySlug: Map<string, number[]> | null = null;
export function baseMenuPricesFor(itemName: string): number[] {
  try {
    if (!_baseBySlug) {
      const m = new Map<string, number[]>();
      for (const it of _emItems) {
        const k = menuOverrideKey(it.name);
        const p = Number(it.price);
        if (!Number.isFinite(p)) continue;
        const arr = m.get(k) || [];
        if (!arr.includes(p)) arr.push(p);
        m.set(k, arr);
      }
      _baseBySlug = m;
    }
    return _baseBySlug.get(menuOverrideKey(itemName)) || [];
  } catch {
    return [];
  }
}

// ── Peak pricing config: venueMenu/peakPricing ───────────────────────────
// Same collection as the menu tabs, so it inherits the existing rule (public
// read for the customer wallet, write = menu managers). Nothing iterates the
// venueMenu collection — every reader fetches tab docs by id — so this extra
// doc is invisible to the menu itself. ONE shared listener for all screens.
const PEAK_DOC_ID = "peakPricing";
let _peakCfg: PeakPricingConfig | null = null;
let _peakSubs: Array<(cfg: PeakPricingConfig | null) => void> = [];
let _peakUnsub: Unsubscribe | null = null;
export function getCachedPeakPricing(): PeakPricingConfig | null { return _peakCfg; }
function _ensurePeakListener(): void {
  if (_peakUnsub) return;
  _peakUnsub = onSnapshot(doc(db, VENUE_MENU_COL, PEAK_DOC_ID), (snap) => {
    _peakCfg = snap.exists() ? sanitizePeakConfig(snap.data()) : null;
    for (const f of _peakSubs) { try { f(_peakCfg); } catch { /* ignore */ } }
  }, () => {
    // Read failure → treat as OFF (fail-safe: base prices). The dead
    // listener is dropped; the next subscribe/warm call starts a new one.
    _peakCfg = null;
    _peakUnsub = null;
    for (const f of _peakSubs) { try { f(null); } catch { /* ignore */ } }
  });
}
export function subscribeToPeakPricing(cb: (cfg: PeakPricingConfig | null) => void): Unsubscribe {
  _peakSubs.push(cb);
  try { cb(_peakCfg); } catch { /* ignore */ }
  _ensurePeakListener();
  return () => {
    _peakSubs = _peakSubs.filter((f) => f !== cb);
    if (_peakSubs.length === 0 && _peakUnsub) {
      try { _peakUnsub(); } catch { /* ignore */ }
      _peakUnsub = null;
    }
  };
}
// Keeps ONE peak-config listener + the effective-menu listeners alive for the
// whole session, so the KOT/Bill "PEAK PRICE" marker can recognise hiked
// lines on any screen. Subscribes once; a listener that died on a read error
// is restarted on the next call.
let _peakWarm = false;
export function ensurePeakPricingWarm(): void {
  try {
    if (!_peakWarm) {
      _peakWarm = true;
      subscribeToPeakPricing(() => { /* keep config current */ });
      subscribeToEffectiveMenu(() => { /* keep base prices current */ });
    } else {
      _ensurePeakListener();
    }
  } catch { /* fail-safe: no peak markers */ }
}

/** "PEAK PRICE +X%" when any line was charged the hiked price, else "". */
export function peakPrintNote(items: Array<{ n?: string; p?: number }> | undefined | null): string {
  try {
    ensurePeakPricingWarm();
    const cfg = _peakCfg;
    if (!cfg || cfg.enabled !== true || !validPeakPct(cfg.pct)) return "";
    for (const it of items || []) {
      const p = Number(it?.p);
      if (!it?.n || !Number.isFinite(p) || p <= 0) continue;
      const bases = baseMenuPricesFor(String(it.n));
      if (bases.some((b) => Math.abs(b - p) < 0.005)) continue; // a normal menu price
      if (bases.some((b) => p > b && Math.abs(peakPrice(b, cfg.pct) - p) < 0.005)) return `PEAK PRICE +${cfg.pct}%`;
    }
    return "";
  } catch {
    return "";
  }
}

export async function savePeakPricing(cfg: PeakPricingConfig, updatedBy: string): Promise<void> {
  const clean = sanitizePeakConfig(cfg);
  if (!clean) throw new Error("Invalid peak price settings");
  await setDoc(doc(db, VENUE_MENU_COL, PEAK_DOC_ID), {
    enabled: clean.enabled,
    days: clean.days,
    dates: clean.dates,
    pct: clean.pct,
    from: clean.from,
    till: clean.till,
    updatedBy: updatedBy || "",
    updatedAt: new Date().toISOString(),
  });
}

export function subscribeToEffectiveMenu(cb: (items: HodMenuItem[]) => void): Unsubscribe {
  _emSubs.push(cb);
  try { cb(_emItems); } catch { /* ignore */ } // emit current immediately
  if (!_emUnsubs) {
    _emUnsubs = VENUE_MENU_TAB_ORDER.map((tabId) =>
      subscribeToVenueMenuTab(tabId, (tab) => { _emTabs[tabId] = tab; _emRecompute(); }),
    );
  }
  return () => {
    _emSubs = _emSubs.filter((f) => f !== cb);
    if (_emSubs.length === 0 && _emUnsubs) {
      _emUnsubs.forEach((u) => { try { u(); } catch { /* ignore */ } });
      _emUnsubs = null;
    }
  };
}

export function subscribeToAggregatorSettings(
  cb: (settings: AggregatorSettings[]) => void
): Unsubscribe {
  return onSnapshot(collection(db, AGG_SETTINGS_COL), (snap) => {
    cb(snap.docs.map((d) => ({ id: d.id, ...d.data() } as AggregatorSettings)));
  }, () => { cb([]); });
}

export async function updateAggregatorSettings(
  name: string,
  data: Partial<AggregatorSettings>
): Promise<void> {
  await setDoc(doc(db, AGG_SETTINGS_COL, name), {
    ...data,
    updatedAt: serverTimestamp(),
  }, { merge: true });
}

export async function addAggregatorOrder(order: Omit<AggregatorOrder, "id">): Promise<string> {
  const activeShift = await getCurrentOpenShift().catch(() => null);
  const ref = await addDoc(collection(db, AGG_ORDERS_COL), {
    ...order,
    shiftId: activeShift?.id ?? null,
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

export function subscribeToAggregatorOrders(
  cb: (orders: AggregatorOrder[]) => void
): Unsubscribe {
  const q = query(
    collection(db, AGG_ORDERS_COL),
    orderBy("createdAt", "desc"),
    limit(50)
  );
  return onSnapshot(q, (snap) => {
    cb(snap.docs.map((d) => ({ id: d.id, ...d.data() } as AggregatorOrder)));
  }, () => { cb([]); });
}

// 🆕 2026-07-02 (Khushi — 2nd kitchen on ROOFTOP) — module-level cache of the
// name-slugs whose KOTs route to the rooftop kitchen (MenuOverride.rtKitchen).
// Kept warm as a SIDE EFFECT of subscribeToMenuOverrides (Captain + Bar tablets
// — the only surfaces that punch food KOTs — already live-subscribe for
// OOS/discounts, so there are ZERO extra reads). Consumed synchronously by
// deriveItemDestination in firestore-hod.ts at KOT-tag time.
// FAIL-OPEN: cache cold/unavailable → item routes to the MAIN kitchen exactly
// as before this feature (paper is never lost, worst case a runner walks it up).
const _rtKitchenSlugs = new Set<string>();
const _rtBarSlugs = new Set<string>();
// 🆕 2026-07-26 (owner: "rooftop KOT goes to main kitchen unless KDS is on") —
// the fail-open above was firing in real service: any KOT punched before the
// menu-overrides snapshot delivered (fresh app open, WiFi blip, backgrounded
// tab) routed rooftop items to the MAIN kitchen. Two hardening layers:
//  1. localStorage mirror — the slug set is persisted on every snapshot and
//     seeded back at module load, so an app restart starts WARM, not cold.
//  2. ensureRtKitchenRouting() — printKOT awaits this (2.5s cap) before
//     tagging; if the cache has NEVER been filled it does a one-time direct
//     fetch. Fail-open stays: fetch fails → main kitchen, paper never lost.
const RT_SLUGS_LS_KEY = "hod_rt_kitchen_slugs_v1";
const RT_BAR_SLUGS_LS_KEY = "hod_rt_bar_slugs_v1";
let _rtSlugsLoaded = false; // true once snapshot OR direct fetch has filled it
try {
  const raw = localStorage.getItem(RT_SLUGS_LS_KEY);
  if (raw) {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const s of parsed) if (typeof s === "string" && s) _rtKitchenSlugs.add(s);
    }
  }
} catch { /* fail-open */ }
try {
  const raw = localStorage.getItem(RT_BAR_SLUGS_LS_KEY);
  if (raw) {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const s of parsed) if (typeof s === "string" && s) _rtBarSlugs.add(s);
    }
  }
} catch { /* fail-open */ }
function _persistRtSlugs(): void {
  try { localStorage.setItem(RT_SLUGS_LS_KEY, JSON.stringify(Array.from(_rtKitchenSlugs))); } catch { /* fail-open */ }
  try { localStorage.setItem(RT_BAR_SLUGS_LS_KEY, JSON.stringify(Array.from(_rtBarSlugs))); } catch { /* fail-open */ }
}
let _rtEnsureInflight: Promise<void> | null = null;
export function ensureRtKitchenRouting(): Promise<void> {
  if (_rtSlugsLoaded) return Promise.resolve();
  if (_rtEnsureInflight) return _rtEnsureInflight;
  _rtEnsureInflight = (async () => {
    try {
      const snap = await getDocs(collection(db, MENU_OVERRIDES_COL));
      _rtKitchenSlugs.clear();
      _rtBarSlugs.clear();
      snap.docs.forEach((d) => {
        const data = d.data() as MenuOverride;
        if (data.rtKitchen) _rtKitchenSlugs.add(data.menuItemId || d.id);
        if (data.rtBar) _rtBarSlugs.add(data.menuItemId || d.id);
      });
      _rtSlugsLoaded = true;
      _persistRtSlugs();
    } catch { /* fail-open: localStorage seed (if any) still applies */ }
    finally { _rtEnsureInflight = null; }
  })();
  return _rtEnsureInflight;
}
export function isRtKitchenItem(itemName: string): boolean {
  return _rtKitchenSlugs.has(menuOverrideKey(itemName));
}
export function isRtBarItem(itemName: string): boolean {
  return _rtBarSlugs.has(menuOverrideKey(itemName));
}

// 🆕 2026-08-01 (owner: "1.2M reads on Friday") — SHARED overrides listener.
// Query Insights showed /posMenuOverrides as the #1 read hog (117k/day):
// this subscription was mounted inside the order popups (AddOrderModal /
// EditOrderModal / Bar cart), so EVERY popup open re-opened a listener on the
// WHOLE collection and re-billed every doc. Now: ONE collection listener per
// tablet, started on first use and kept warm for the whole session (deltas
// are ~free); later subscribers get the cached result instantly. API is
// unchanged — the returned unsubscribe only detaches the callback. The
// underlying listener deliberately stays alive: tearing it down on zero subs
// would re-bill the full collection on the next popup open, which is exactly
// the bug this fixes.
// On listener ERROR: keep the last known cache for everyone (fail-open, same
// philosophy as rtKitchen routing) and re-establish the listener after a 15s
// backoff so a terminal error (auth/rules edge) doesn't leave the session
// stale until reload.
let _ovCache: Record<string, MenuOverride> | null = null;
let _ovSubs: Array<(o: Record<string, MenuOverride>) => void> = [];
let _ovStarted = false;
function _startOvListener(): void {
  _subscribeToMenuOverridesRaw((result) => {
    _ovCache = result;
    for (const f of _ovSubs) { try { f(result); } catch { /* ignore */ } }
  }, () => {
    // error — keep cache, retry with backoff (only while someone still cares)
    window.setTimeout(() => { if (_ovSubs.length > 0) _startOvListener(); else _ovStarted = false; }, 15000);
  });
}
export function subscribeToMenuOverrides(
  cb: (overrides: Record<string, MenuOverride>) => void
): Unsubscribe {
  _ovSubs.push(cb);
  if (_ovCache) { try { cb(_ovCache); } catch { /* ignore */ } }
  if (!_ovStarted) {
    _ovStarted = true;
    _startOvListener();
  }
  return () => { _ovSubs = _ovSubs.filter((f) => f !== cb); };
}

function _subscribeToMenuOverridesRaw(
  cb: (overrides: Record<string, MenuOverride>) => void,
  onError?: () => void,
): Unsubscribe {
  return onSnapshot(collection(db, MENU_OVERRIDES_COL), (snap) => {
    const result: Record<string, MenuOverride> = {};
    const rtSlugs: string[] = [];
    const rtBarSlugs: string[] = [];
    snap.docs.forEach((d) => {
      const data = d.data() as MenuOverride;
      // d.id IS the canonical name-slug (setMenuOverride writes the doc at that
      // id and mirrors it into menuItemId). Fall back to d.id so a legacy doc
      // missing menuItemId still indexes correctly instead of under `undefined`.
      result[data.menuItemId || d.id] = { id: d.id, ...data };
      if (data.rtKitchen) rtSlugs.push(data.menuItemId || d.id);
      if (data.rtBar) rtBarSlugs.push(data.menuItemId || d.id);
    });
    // Rebuild the rooftop-kitchen routing cache (clear+refill so un-toggling
    // an item takes effect live). On listener ERROR we deliberately KEEP the
    // last known set (fail-open; a blip shouldn't flip routing mid-service).
    _rtKitchenSlugs.clear();
    for (const s of rtSlugs) _rtKitchenSlugs.add(s);
    _rtBarSlugs.clear();
    for (const s of rtBarSlugs) _rtBarSlugs.add(s);
    _rtSlugsLoaded = true;
    _persistRtSlugs();
    cb(result);
  }, () => { if (onError) onError(); else cb({}); });
}

/**
 * 🔴 2026-05-09 — CANONICAL OVERRIDE KEY HELPER.
 *
 * Slugifies an item name into a stable Firestore doc id used for
 * `posMenuOverrides`. We key by NAME (not by m1 / hod1) because the menu data
 * exists in 3 separate places — menu-data.ts (admin + captain, prefix `m`),
 * hod-menu.ts (bar, prefix `hod`), and hodclub-patched/index.html (customer
 * wallet, NO ids at all). Names are the only common denominator.
 *
 * E.g. "Mushroom Cappuccino Soup" → "mushroom-cappuccino-soup"
 */
export function menuOverrideKey(itemName: string): string {
  return itemName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

export async function setMenuOverride(
  itemName: string,
  override: Partial<MenuOverride>
): Promise<void> {
  const key = menuOverrideKey(itemName);
  await setDoc(doc(db, MENU_OVERRIDES_COL, key), stripUndefined({
    menuItemId: key,
    name: itemName,
    ...override,
    updatedAt: serverTimestamp(),
  }), { merge: true });
}

export async function getCurrentOpenShift(): Promise<POSShift | null> {
  const q = query(
    collection(db, SHIFTS_COL),
    where("status", "==", "open"),
    orderBy("openedAt", "desc"),
    limit(1)
  );
  const snap = await getDocs(q);
  if (snap.empty) return null;
  const d = snap.docs[0];
  return { id: d.id, ...d.data() } as POSShift;
}

export function subscribeToCurrentShift(
  cb: (shift: POSShift | null, error?: Error) => void
): Unsubscribe {
  const q = query(
    collection(db, SHIFTS_COL),
    where("status", "==", "open"),
    orderBy("openedAt", "desc"),
    limit(1)
  );
  return onSnapshot(
    q,
    (snap) => {
      if (snap.empty) { cb(null); return; }
      const d = snap.docs[0];
      cb({ id: d.id, ...d.data() } as POSShift);
    },
    (err) => { cb(null, err); }
  );
}

const ACTIVE_SHIFT_PTR = "activeShiftPointer";

export async function openShift(shift: {
  shiftType: POSShift["shiftType"];
  cashierName: string;
  cashierId?: string;
  managerName?: string;
  openingCash: number;
  openingNote?: string;
}): Promise<string> {
  const ptrRef = doc(db, BILL_COUNTER_COL, ACTIVE_SHIFT_PTR);
  return await runTransaction(db, async (tx) => {
    const ptrSnap = await tx.get(ptrRef);
    const currentId = ptrSnap.exists() ? (ptrSnap.data().shiftId as string | undefined) : undefined;
    if (currentId) {
      const activeRef = doc(db, SHIFTS_COL, currentId);
      const activeSnap = await tx.get(activeRef);
      if (activeSnap.exists() && (activeSnap.data() as POSShift).status === "open") {
        const a = activeSnap.data() as POSShift;
        throw new Error(`A shift is already open (${a.shiftType}, ${a.cashierName})`);
      }
    }
    const newRef = doc(collection(db, SHIFTS_COL));
    tx.set(newRef, stripUndefined({
      ...shift,
      status: "open",
      openedAt: serverTimestamp(),
    }));
    tx.set(ptrRef, { shiftId: newRef.id });
    return newRef.id;
  });
}

export async function getShiftBills(shiftId: string): Promise<POSBill[]> {
  const q = query(
    collection(db, BILLS_COL),
    where("shiftId", "==", shiftId),
    where("status", "==", "paid")
  );
  const billsSnap = await getDocs(q);
  return billsSnap.docs
    .map((d) => ({ id: d.id, ...d.data() } as POSBill))
    .sort((a, b) => (a.paidAt?.toMillis?.() ?? 0) - (b.paidAt?.toMillis?.() ?? 0));
}

export function subscribeToShiftBills(
  shiftId: string,
  cb: (bills: POSBill[]) => void
): Unsubscribe {
  const q = query(
    collection(db, BILLS_COL),
    where("shiftId", "==", shiftId),
    where("status", "==", "paid")
  );
  return onSnapshot(
    q,
    (snap) => {
      const bills = snap.docs
        .map((d) => ({ id: d.id, ...d.data() } as POSBill))
        .sort((a, b) => (a.paidAt?.toMillis?.() ?? 0) - (b.paidAt?.toMillis?.() ?? 0));
      cb(bills);
    },
    () => { cb([]); }
  );
}

export async function closeShift(
  shiftId: string,
  closing: {
    closingCashCounted: number;
    closingDenominations?: import("./types").ShiftCashDenomination;
    closingNote?: string;
  }
): Promise<{ shift: POSShift; bills: POSBill[] }> {
  const bills = await getShiftBills(shiftId);
  const snap = await getDoc(doc(db, SHIFTS_COL, shiftId));
  if (!snap.exists()) throw new Error("Shift not found");
  const shift = snap.data() as POSShift;

  const paymentBreakdown: Record<PaymentMethod, number> = {
    cash: 0, card: 0, upi: 0, cover_wallet: 0, complimentary: 0,
  };
  const categoryBreakdown: Record<string, number> = {
    food: 0, liquor: 0, nab: 0, smoke: 0,
  };
  let totalRevenue = 0;
  let totalCovers = 0;
  let voidCount = 0;
  let discountTotal = 0;
  let compTotal = 0;

  for (const b of bills) {
    if (b.status !== "paid") continue;
    totalRevenue += b.total || 0;
    totalCovers += b.partySize || 0;
    discountTotal += b.discount || 0;
    categoryBreakdown.food += b.foodSubtotal || 0;
    categoryBreakdown.liquor += b.alcSubtotal || 0;
    categoryBreakdown.nab += b.nabSubtotal || 0;
    voidCount += (b.items || []).filter((i) => i.status === "void").length;
    for (const p of b.payments || []) {
      paymentBreakdown[p.method] = (paymentBreakdown[p.method] || 0) + (p.amount || 0);
    }
    if (b.payments?.some(p => p.method === "complimentary")) {
      compTotal += b.total || 0;
    }
  }

  const expectedCash = (shift.openingCash || 0) + (paymentBreakdown.cash || 0);
  const cashVariance = closing.closingCashCounted - expectedCash;

  const closedShift: Partial<POSShift> = {
    status: "closed",
    closedAt: Timestamp.now(),
    closingCashCounted: closing.closingCashCounted,
    closingDenominations: closing.closingDenominations,
    closingNote: closing.closingNote,
    expectedCash,
    cashVariance,
    totalBills: bills.length,
    totalCovers,
    totalRevenue,
    paymentBreakdown,
    categoryBreakdown,
    voidCount,
    discountTotal,
    compTotal,
  };
  await updateDoc(doc(db, SHIFTS_COL, shiftId), stripUndefined(closedShift as Record<string, unknown>));
  await setDoc(doc(db, BILL_COUNTER_COL, ACTIVE_SHIFT_PTR), { shiftId: null }, { merge: true });

  return {
    shift: { ...shift, ...closedShift, id: shiftId } as POSShift,
    bills,
  };
}

export async function getRecentShifts(limitCount: number = 10): Promise<POSShift[]> {
  const q = query(
    collection(db, SHIFTS_COL),
    where("status", "==", "closed"),
    orderBy("closedAt", "desc"),
    limit(limitCount)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as POSShift));
}

export async function getDailyBills(dateStr: string): Promise<POSBill[]> {
  const startOfDay = new Date(dateStr + "T00:00:00");
  const endOfDay = new Date(dateStr + "T23:59:59");
  const q = query(
    collection(db, BILLS_COL),
    where("status", "==", "paid"),
    where("paidAt", ">=", Timestamp.fromDate(startOfDay)),
    where("paidAt", "<=", Timestamp.fromDate(endOfDay)),
    orderBy("paidAt", "asc")
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as POSBill));
}

export async function getDailyAggregatorOrders(dateStr: string): Promise<AggregatorOrder[]> {
  const startOfDay = new Date(dateStr + "T00:00:00");
  const endOfDay = new Date(dateStr + "T23:59:59");
  const q = query(
    collection(db, AGG_ORDERS_COL),
    where("createdAt", ">=", Timestamp.fromDate(startOfDay)),
    where("createdAt", "<=", Timestamp.fromDate(endOfDay)),
    orderBy("createdAt", "asc")
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as AggregatorOrder));
}

function cleanItems(items: OrderItem[]): OrderItem[] {
  return items.map((i) => {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(i)) {
      if (v !== undefined) clean[k] = v;
    }
    return clean as unknown as OrderItem;
  });
}

export function makeOrderItem(
  menuItem: {
    id: string; name: string;
    category: import("./types").MenuCategory;
    group: import("./types").MenuCategoryGroup;
    price: number; isAlcohol: boolean;
  },
  qty: number = 1,
  notes?: string,
  servingSize?: string
): OrderItem {
  const item: OrderItem = {
    id: nanoid(),
    menuItemId: menuItem.id,
    name: menuItem.name,
    category: menuItem.category,
    group: menuItem.group,
    price: menuItem.price,
    qty,
    isAlcohol: menuItem.isAlcohol,
    status: "pending",
  };
  if (notes) item.notes = notes;
  if (servingSize) item.servingSize = servingSize as import("./types").ServingSize;
  return item;
}

export async function seedDefaultAggregatorSettings(): Promise<void> {
  const defaults: Array<Omit<AggregatorSettings, "id">> = [
    { name: "zomato", displayName: "Zomato Dining", commissionPercent: 0, commissionGstPercent: 18, currentDiscountTier: 30, discountFundedBy: "restaurant", monthlyAdBudget: 242143, tdsPercent: 0, active: true },
    { name: "swiggy-dineout", displayName: "Swiggy Dineout", commissionPercent: 5, commissionGstPercent: 18, currentDiscountTier: 30, discountFundedBy: "restaurant", monthlyAdBudget: 90000, tdsPercent: 0, active: true },
    { name: "swiggy-scenes", displayName: "Swiggy Scenes", commissionPercent: 5, commissionGstPercent: 18, currentDiscountTier: 0, discountFundedBy: "restaurant", monthlyAdBudget: 0, tdsPercent: 0, active: true },
    { name: "eazydiner", displayName: "EazyDiner", commissionPercent: 5, commissionGstPercent: 18, currentDiscountTier: 0, discountFundedBy: "restaurant", monthlyAdBudget: 15000, tdsPercent: 0, active: true },
  ];
  for (const s of defaults) {
    const ref = doc(db, AGG_SETTINGS_COL, s.name);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, { ...s, updatedAt: serverTimestamp() });
    }
  }
}

export async function seedDefaultStaff(): Promise<void> {
  if (!import.meta.env.DEV) {
    throw new Error("Staff seeding is disabled outside development");
  }
  const devPin = import.meta.env.VITE_DEV_STAFF_PIN;
  if (!/^\d{4,6}$/.test(devPin || "")) {
    throw new Error("Set VITE_DEV_STAFF_PIN to seed synthetic development staff");
  }
  const q = query(collection(db, STAFF_COL), limit(1));
  const snap = await getDocs(q);
  if (!snap.empty) return;

  const defaultStaff: Array<Omit<StaffMember, "id">> = [
    { name: "Development Admin", pin: devPin, role: "admin", active: true },
  ];

  for (const s of defaultStaff) {
    await addDoc(collection(db, STAFF_COL), { ...s, createdAt: serverTimestamp() });
  }
}
