import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { ArrowLeft, RefreshCw, Download } from "lucide-react";
import {
  getRecentBillPrints, getRecentKotPrints, getBillKotPrintsByRange,
  isHodItemGstExempt, isHodItemTobacco, tableFloorForIdOrNull,
  type BillAuditRow, type HodOrderItem,
} from "@/lib/firestore-hod";
import { getOperationalNightStr } from "@/lib/utils-pos";
import { collection, query, where, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { fetchNcForRange, type BillDueDoc } from "@/lib/bill-due";
import {
  prettyPayMode, BILL_MODE_COLS, gstNightStartMsOf, gstBreakup,
  buildCoverPayMap, buildGstInvoices, makeFillModeAmts, summarizeGstInvoices,
  newPrepaidCapDiag, GST_NIGHT_SCHEMA,
  baseRef, opNight, regNight, isVoidedBill,
  buildSettledPayMap, applySettledPayFallback, dropVoidedBills, type SettledPayInfo, type SettledPayLookup,
} from "@/lib/gst-engine";
import { closeOnBackdrop, centeredConfirm, centeredAlert } from "@/lib/centered-ui";
import { loadAuditRounds } from "@/lib/audit-source-evidence";
import { matchingBillRound, evidencedWalletTender, roundPunchLabel, type AuditRound } from "@/lib/audit-round-evidence";

const GOLD = "#C9A84C";
const RED = "#EF4444";
const AMBER = "#F59E0B";
const BLUE = "#2563EB";
const PURPLE = "#A855F7";

/** Operational-night start (12:00 PM noon IST). A club night runs past midnight,
 *  so "today" = since NOON IST, NOT calendar midnight (a 1 AM bill still belongs
 *  to the night that opened the evening before). 2026-07-16 (owner): aligned from
 *  7 AM → NOON so the GST report night matches the Door reports night
 *  (getOperationalNightStr, noon-to-noon) EXACTLY — same window, same rupees.
 *  12:00 IST = 06:30 UTC. Computed via UTC fields so it is correct no matter
 *  what timezone the viewer's device is in. */
function operationalNightStartMs(): number {
  const istNow = new Date(Date.now() + 5.5 * 3600_000); // UTC fields now read as IST wall-clock
  let y = istNow.getUTCFullYear(), m = istNow.getUTCMonth(), d = istNow.getUTCDate();
  if (istNow.getUTCHours() < 12) {                       // before NOON IST → still the previous night
    const prev = new Date(Date.UTC(y, m, d) - 86400_000);
    y = prev.getUTCFullYear(); m = prev.getUTCMonth(); d = prev.getUTCDate();
  }
  return Date.UTC(y, m, d, 6, 30, 0, 0);                 // 12:00 IST == 06:30 UTC
}

type AuditEvent =
  | { kind: "bill"; at: string; row: BillAuditRow; tenders?: Array<{ method: string; amount: number }>;
      /** 🆕 2026-07-22 — floor label from the posKOTs bill doc (floor filter). */
      floorLabel?: string }
  | { kind: "kot"; at: string; id: string; tableId: string; staff: string;
      roundNum: number; itemCount: number; roundTotal: number; destinations: string[];
      isDuplicate: boolean; customerName?: string; items: HodOrderItem[]; punchedBy?: string;
      /** 🆕 2026-08-02 — PARTY (tableReservation doc id) stamped on the posKOTs
       *  KOT doc by printKOT. Used to infer which party a legacy bill (no
       *  reservationId) belongs to in the leakage tally. */
      reservationId?: string;
      /** 🆕 2026-07-22 — floor label from the posKOTs doc (floor filter). */
      floorLabel?: string;
      /** 🆕 2026-07-26 — per-destination print-claim status ("did the paper
       *  actually come out at that printer?") for KOT diagnostics. */
      prints?: Record<string, { status: string; claimedBy: string | null; printedBy: string | null; printedAt: string | null; attempts: number; lastError: string | null }> }
  | { kind: "void"; at: string; tableId: string; by: string; roundNum: number;
      voided: Array<{ n: string; qty: number; p: number }>; valueLost: number; reason?: string;
      voidKind?: "bill-void" | "items-void"; customerName?: string; customerPhone?: string;
      notes?: string; billPrintCount?: number }
  | { kind: "override"; at: string; tableId: string; by: string;
      overrideKind: string; valueBefore: number; valueAfter: number; reason: string;
      /** 🆕 2026-07-22 (owner: SC audit tab) — full context pulled from the
       *  reservation doc so the row shows bill no / customer / captain / puncher. */
      customerName?: string; billNumber?: string; tabTotal?: number;
      captainName?: string; punchedBy?: string }
  | { kind: "silent-edit"; at: string; tableId: string; by: string; roundNum: number;
      removed: Array<{ n: string; qty: number; p: number }>; valueRemoved: number;
      customerName?: string };

// 🆕 2026-07-22 (owner): Audit tab bar simplified to exactly five views —
// KOTs / Bills / Void Items / Void Bills / Duplicate Bills — each with its own
// summary box (count + ₹) and a shared date+time range picker.
type Filter = "kots" | "bills" | "void-items" | "void-bills" | "duplicates" | "sc" | "leakage";

/** 🚨 One unbilled-KOT row on the Leakage tab. */
interface LeakRow {
  at: string; tableId: string; night: string; floor: string;
  captain: string; punchedBy: string; customerName: string;
  roundNum: number; billNumber: string; leakAmount: number;
  /** Table doc still open & unpaid → amber "STILL RUNNING", not red leakage. */
  running: boolean;
  /** 🆕 2026-08-02 (owner) — plain-language DIAGNOSIS of the leak: was the
   *  round punched after the last bill, was there no bill at all, or does a
   *  bill exist but come up short (items dropped/edited after punching)? */
  reason: string;
}

/** Everything about one audit row that should be searchable: ref, table,
 *  customer, phone, staff, AND item names (so "sex on the beach" finds the
 *  exact KOT it was punched on — the FD5-leakage trace). */
function auditSearchText(ev: AuditEvent): string {
  const parts: Array<string | undefined> = [];
  if (ev.kind === "bill") {
    parts.push(ev.row.ref, ev.row.customerName, ev.row.billNumber, ev.row.invoiceNumber, ev.row.by);
  } else if (ev.kind === "kot") {
    parts.push(ev.tableId, ev.customerName, ev.staff, ev.punchedBy, ...(ev.items || []).map((it) => it.n));
  } else if (ev.kind === "void") {
    parts.push(ev.tableId, ev.customerName, ev.customerPhone, ev.by, ...(ev.voided || []).map((v) => v.n));
  } else if (ev.kind === "override") {
    parts.push(ev.tableId, ev.by, ev.overrideKind, ev.customerName, ev.billNumber, ev.captainName, ev.punchedBy, ev.reason);
  } else if (ev.kind === "silent-edit") {
    parts.push(ev.tableId, ev.customerName, ev.by, ...(ev.removed || []).map((v) => v.n));
  }
  return parts.filter(Boolean).join(" ").toLowerCase();
}

// prettyPayMode / BILL_MODE_COLS / singleModeCol now live in @/lib/gst-engine
// (extracted 2026-07-16 so Venue Sales shows the same numbers — same behaviour).

export default function AuditPage({ embedded = false }: { embedded?: boolean } = {}) {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>("kots");
  const [error, setError] = useState("");
  const [detail, setDetail] = useState<AuditEvent | null>(null);
  const [search, setSearch] = useState("");
  // 📅 Download date range — defaults to tonight's operational night. Picking
  // wider dates pulls that exact range from the permanent cloud log.
  const todayNight = useMemo(() => getOperationalNightStr(), []);
  const [dlFrom, setDlFrom] = useState(todayNight);
  const [dlTo, setDlTo] = useState(todayNight);
  const [downloading, setDownloading] = useState(false);
  // Past-bill loader — fills extraEvents (shown when search is active, no time gate).
  // 🆕 2026-07-22 (owner): the two separate date-range boxes are merged into ONE —
  // dlFrom/dlTo now drive BOTH Download CSV and Load Bills.
  const [extraEvents, setExtraEvents] = useState<AuditEvent[]>([]);
  const [pastLoading, setPastLoading] = useState(false);
  // 📊 Summary (all five tabs) — category pill (KOTs/Bills) + custom date+time
  // window (IST) with SEPARATE date and time inputs (owner: time range too).
  const [kotCat, setKotCat] = useState<"all" | "food" | "liquor" | "nab">("all");
  // 🆕 2026-07-22 (owner) — floor filter (KOTs + Bills tabs) and bill-source
  // filter (Bills tab: BAR cash & carry round bills vs table bills).
  const [audFloor, setAudFloor] = useState<"all" | "ground" | "first" | "rooftop">("all");
  const [billSrc, setBillSrc] = useState<"all" | "bar" | "tables">("all");
  const [rngFromDate, setRngFromDate] = useState("");
  const [rngFromTime, setRngFromTime] = useState("");
  const [rngToDate, setRngToDate] = useState("");
  const [rngToTime, setRngToTime] = useState("");
  const [rangeEvents, setRangeEvents] = useState<AuditEvent[] | null>(null); // null = live tonight
  const [rangeLabel, setRangeLabel] = useState("");
  const [rangeLoading, setRangeLoading] = useState(false);
  // 🚨 Leakage tab — table docs still open & unpaid ("STILL RUNNING", amber)
  // vs released-with-no-bill (RED = real leakage). Key = `${tableId}|${night}`.
  const [openTableKeys, setOpenTableKeys] = useState<Set<string>>(new Set());
  // 🆕 2026-08-02 (owner: "NC comp / owners tab / bill due are LOGGED, not
  // leakage") — tables whose settle went to the NC LEDGER (comp / ladies /
  // owner / bill-due). Their exit is a billDue ledger row, not a bill print,
  // so the Leakage tally must treat them as fully covered. Key = tableId|night.
  const [ncSettledKeys, setNcSettledKeys] = useState<Set<string>>(new Set());
  // 🆕 2026-08-02 — PARTIAL item transfers split one printed KOT across two
  // tables (the chit is NOT restamped). Net them per `${tableId}|${night}`:
  // `out` = value sent away (source KOT has it, source bill doesn't — legit),
  // `in`  = value received (dest bill has it, KOT lives on the source table).
  const [transferAdj, setTransferAdj] = useState<Map<string, { out: number; in: number }>>(new Map());
  // Bar-counter NC tabs punch KOTs under the literal table id "NC" — cover
  // them with the ledger's per-night item value. Key = night → ₹ (item value).
  const [ncLedgerCover, setNcLedgerCover] = useState<Map<string, number>>(new Map());
  // 🆕 2026-08-02 (owner: "printed bills are OPTIONAL — the settle is the
  // record") — per `${tableId}|${night}`, SUM of the pre-discount ITEM value
  // (p×qty over tabRounds) of every SETTLED reservation doc (live + archived).
  // This is what the customer was actually charged against; a failed/skipped
  // settle-receipt print is NOT leakage. Summed (not max'd) because a reused
  // table has one settled doc per party.
  const [settleCoverage, setSettleCoverage] = useState<Map<string, number>>(new Map());

  const load = async () => {
    setLoading(true); setError("");
    try {
      const nightStartMs = operationalNightStartMs();
      const [bills, kots, reservationEvents, kotResult] = await Promise.all([
        getRecentBillPrints(500),
        getRecentKotPrints(300),
        fetchRecentReservationAuditEvents(),
        // posKOTs is the authoritative source for tenders/paymentMethod — it is written
        // at print time by printBill() with the exact cash/UPI/card/split breakdown.
        // Covers and tableReservations often only carry paymentMode (no tenders array).
        getBillKotPrintsByRange(nightStartMs, Date.now() + 86_400_000).catch(() => ({ bills: [] as Awaited<ReturnType<typeof getBillKotPrintsByRange>>["bills"] })),
      ]);

      // Index posKOTs bills by HOD invoice number for O(1) enrichment.
      const kotByInv = new Map<string, typeof kotResult.bills[0]>();
      for (const kb of kotResult.bills) {
        if (kb.billNumber) kotByInv.set(kb.billNumber, kb);
      }

      const out: AuditEvent[] = [];
      // Track which HOD invoice numbers are already represented (for posKOTs-only supplement below).
      const seenInv = new Set<string>();

      for (const b of bills) {
        const inv = b.invoiceNumber || b.billNumber || "";
        if (inv) seenInv.add(inv);

        // Enrich with posKOTs data when the cover/reservation doc didn't save tenders.
        // posKOTs always has tenders[] written at bill-print time (multi-tender splits included).
        const kb = inv ? kotByInv.get(inv) : undefined;
        const enrichedTenders =
          b.tenders && b.tenders.length > 0 ? b.tenders
          : kb?.tenders && kb.tenders.length > 0 ? kb.tenders
          : undefined;
        const enrichedRow: BillAuditRow = {
          ...b,
          // 🆕 2026-08-02 — stamp the PHYSICAL tableId from the posKOTs bill doc
          // (wallet/cover rows carry only the cover ref, which never matches the
          // KOT's tableId — the Leakage tally needs the real table).
          tableId: b.tableId || (kb?.tableId ? kb.tableId.toUpperCase() : undefined),
          // 🆕 2026-08-02 — party key for per-party leakage coverage (tables
          // are reused across a night; one max-bill per table under-covers).
          reservationId: b.reservationId || kb?.reservationId,
          paymentMethod: b.paymentMethod || kb?.paymentMethod || "",
          tenders: enrichedTenders,
          reprintReason: b.reprintReason || kb?.reprintReason,
          reprintApprovedBy: b.reprintApprovedBy || kb?.reprintApprovedBy,
          reprintedBy: b.reprintedBy || kb?.reprintedBy,
          reprintedAt: b.reprintedAt || kb?.reprintedAt,
          prePayment: b.prePayment || kb?.prePayment,
        };
        out.push({ kind: "bill", at: b.at, row: enrichedRow, tenders: enrichedTenders, floorLabel: kb?.floorLabel || "" });
      }

      // ── posKOTs supplement ──────────────────────────────────────────────────
      // Bills that exist in posKOTs but have no matching cover/reservation print log
      // (e.g. a bill printed against a proxy table or a fresh cover without a log entry).
      // Same filter logic as the Sales Report's posKOTs fallback so both show the same set.
      const isNcPm = (pm: string): boolean => {
        const t = (pm || "").toLowerCase().replace(/[\s_]/g, "");
        return t === "nccomp" || (t.startsWith("nc") && t.includes("comp")) ||
          t === "complimentary" || t.startsWith("complimentary") ||
          t.startsWith("ladiesfree") || t === "owner" || t.startsWith("owner") || t === "waived";
      };
      for (const kb of kotResult.bills) {
        if (kb.isDuplicate) continue;
        if (!kb.billNumber || !/^HOD\d+/.test(kb.billNumber)) continue;
        if (seenInv.has(kb.billNumber)) continue;
        if (isNcPm(kb.paymentMethod)) continue;
        if ((kb.total || 0) <= 0) continue;
        seenInv.add(kb.billNumber);
        const syntheticRow: BillAuditRow = {
          at: kb.at, source: "table", docId: kb.billNumber,
          ref: kb.tableId?.toUpperCase() || "", tableId: kb.tableId?.toUpperCase() || "",
          customerName: kb.customerName || "",
          by: kb.staff, total: kb.total, itemCount: (kb.items || []).length,
          isDuplicate: false, billNumber: kb.billNumber, invoiceNumber: kb.billNumber,
          // 🆕 2026-07-22 — carry the posKOTs roundBill flag so the Bills
          // source filter (BAR vs TABLES) classifies posKOTs-only bar rounds
          // correctly (source is "table" here only for display fallback).
          roundBill: !!kb.roundBill,
          reservationId: kb.reservationId,
          printIndex: 1,
          items: kb.items as HodOrderItem[],
          subtotal: kb.subtotal || 0, discount: kb.discount || 0,
          serviceCharge: kb.serviceCharge || 0,
          tax: (kb.cgst || 0) + (kb.sgst || 0),
          captain: kb.staff, paymentMethod: kb.paymentMethod,
          tenders: kb.tenders,
          reprintReason: kb.reprintReason, reprintApprovedBy: kb.reprintApprovedBy,
          reprintedBy: kb.reprintedBy, reprintedAt: kb.reprintedAt,
          prePayment: kb.prePayment,
        };
        out.push({ kind: "bill", at: kb.at, row: syntheticRow, tenders: kb.tenders, floorLabel: kb.floorLabel || "" });
      }
      // ── end posKOTs supplement ──────────────────────────────────────────────

      for (const k of kots) {
        out.push({
          kind: "kot",
          at: k.createdAt ? new Date(k.createdAt).toISOString() : new Date().toISOString(),
          id: k.id, tableId: k.tableId, staff: k.staff, roundNum: k.roundNum,
          itemCount: k.itemCount, roundTotal: k.roundTotal,
          destinations: k.destinations, isDuplicate: k.isDuplicate,
          customerName: k.customerName, items: k.items, punchedBy: k.punchedBy,
          reservationId: k.reservationId,
          floorLabel: k.floorLabel || "",
          prints: k.prints,
        });
      }
      out.push(...reservationEvents);
      out.sort((a, b) => (a.at < b.at ? 1 : -1));
      setEvents(out);
    } catch (e: any) { setError(e?.message || String(e)); }
    setLoading(false);
  };
  useEffect(() => { load(); }, []);

  const loadPast = async () => {
    if (!dlFrom) { await centeredAlert("PICK A DATE", "Pick a From date first.", "error", true); return; }
    setPastLoading(true);
    try {
      const start = nightStartMsOf(dlFrom);
      const end = nightStartMsOf(dlTo || dlFrom) + 86_400_000 - 1;
      // 🆕 2026-07-25 (owner: "voids show 0 for past nights") — Load Bills also
      // pulls the void events for the same window so the Void Items / Void
      // Bills tabs work for ANY loaded date, not just tonight.
      const [{ bills }, pastVoids] = await Promise.all([
        getBillKotPrintsByRange(start, end),
        fetchVoidEventsByRange(start, end).catch(() => [] as AuditEvent[]),
      ]);
      const money = (n: number) => Math.round(n * 100) / 100;
      // 🛡 2026-07-09 — posKOTs may contain TWO entries for the same bill when
      // the NC-comp settle fires a second printBill() call (initial print + the
      // ₹0 NC receipt). De-dup by base bill ref + tableId + operational night
      // (NOON IST boundary), keeping the LATEST entry and carrying over any
      // NC/comp paymentMethod so the Bill tab filter can exclude it correctly.
      const _brf = (bn: string) => bn.replace(/-\d+$/, "");
      const _opn = (at: string) =>
        new Date(new Date(at).getTime() - 12 * 3600_000)
          .toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
      type RBill = typeof bills[number];
      const _byRef = new Map<string, RBill>();
      for (const b of bills) {
        const key = b.billNumber
          ? `${_brf(b.billNumber)}|${b.tableId}|${_opn(b.at)}`
          : `__${b.tableId}__${b.at}`;
        const ex = _byRef.get(key);
        if (!ex) {
          _byRef.set(key, b);
        } else {
          // Keep the later print; inherit NC/comp paymentMethod whichever entry has it
          const pm = b.paymentMethod || ex.paymentMethod;
          const latest = b.at > ex.at ? b : ex;
          _byRef.set(key, { ...latest, paymentMethod: pm });
        }
      }
      const deduped = Array.from(_byRef.values());
      const loaded: AuditEvent[] = deduped.map((b) => ({
        kind: "bill" as const,
        at: b.at,
        tenders: b.tenders,
        floorLabel: b.floorLabel || "",
        row: {
          at: b.at, source: "table" as const, docId: b.billNumber,
          ref: b.tableId, tableId: b.tableId?.toUpperCase() || "", customerName: b.customerName,
          by: b.staff, total: money(b.total), itemCount: b.items.length,
          isDuplicate: b.isDuplicate, billNumber: b.billNumber,
          invoiceNumber: b.billNumber, printIndex: 1,
          roundBill: !!b.roundBill,
          items: b.items as import("@/lib/firestore-hod").HodOrderItem[],
          subtotal: money(b.subtotal), discount: money(b.discount),
          serviceCharge: money(b.serviceCharge),
          tax: money((b.cgst || 0) + (b.sgst || 0)),
          captain: b.staff, paymentMethod: b.paymentMethod,
          reprintReason: b.reprintReason, reprintApprovedBy: b.reprintApprovedBy,
          reprintedBy: b.reprintedBy, reprintedAt: b.reprintedAt,
          prePayment: b.prePayment,
        },
      }));
      const voidsInWindow = pastVoids.filter((v) => {
        if (v.kind !== "void") return false;
        const t = new Date(v.at).getTime();
        return t >= start && t <= end;
      });
      setExtraEvents([...loaded, ...voidsInWindow]);
      if (loaded.length === 0) await centeredAlert("NO BILLS", "No bills found in that date range.", "info", true);
    } catch (e: any) {
      await centeredAlert("LOAD FAILED", "Could not load past bills: " + (e?.message || String(e)), "error", true);
    }
    setPastLoading(false);
  };

  // 🌙 Tonight tab = events since NOON IST. Past-loaded bills (extraEvents) are
  // shown below tonight when a search term is active — no time gate so any bill
  // number from any date can be found here without downloading a CSV.
  const nightStart = operationalNightStartMs();
  // 🛡 2026-07-09 — NC/owner/comp bill prints are NOT real GST bills.
  // Exclude them from the Bills tab and count; they live in the NC Register.
  const isNcBillPm = (pm: string): boolean => {
    const t = (pm || "").toLowerCase().replace(/[\s_]/g, "");
    return (
      t === "nccomp" || (t.startsWith("nc") && t.includes("comp")) ||
      t === "complimentary" || t.startsWith("complimentary") ||
      t.startsWith("ladiesfree") || t === "ladiesfreedrinks" ||
      t === "owner" || t.startsWith("owner") ||
      t === "waived"
    );
  };
  const isRealBill = (ev: AuditEvent) =>
    ev.kind === "bill" && !isNcBillPm((ev.row as { paymentMethod?: string }).paymentMethod || "");

  const q = search.trim().toLowerCase();

  // ── 📊 Item category split (Food / Liquor / NAB) ───────────────────────────
  // Alcohol inference matches the GST CSV (gst-engine): drinks default to
  // alcoholic unless alc === false. NAB = non-alcoholic drinks AND smokes
  // (cigarettes/hookah — owner 2026-07-22: "smoke and non alcohol drinks goes
  // to NAB"). Smokes are stored t:"drink", alc:false, so they land in NAB via
  // the alc flag; the tobacco name check catches legacy rows missing the flag.
  const itemCatOf = (it: HodOrderItem): "food" | "liquor" | "nab" => {
    if (it.t === "food") return "food";
    if (it.alc === false || isHodItemTobacco(it)) return "nab";
    return "liquor"; // drinks default alcoholic (same as GST engine)
  };

  // ── Tab predicates (the five views) ────────────────────────────────────────
  const isVoidItems = (ev: AuditEvent) => ev.kind === "void" && ev.voidKind !== "bill-void";
  const isVoidBills = (ev: AuditEvent) => ev.kind === "void" && ev.voidKind === "bill-void";
  const isDupBill = (ev: AuditEvent) =>
    (ev.kind === "bill" && !isNcBillPm(ev.row.paymentMethod || "") && ev.row.isDuplicate) ||
    (ev.kind === "kot" && ev.isDuplicate);
  // 🆕 2026-07-22 (owner) — Service Charges audit tab: every SC toggle-off /
  // toggle-on / 10→5% switch / settle-time waiver row (all overrideKinds
  // starting with "sc"). high-discount / walkin-discount stay out.
  const isScEvent = (ev: AuditEvent) =>
    ev.kind === "override" && ev.overrideKind.startsWith("sc");
  const tabMatch = (ev: AuditEvent): boolean => {
    if (filter === "kots") return ev.kind === "kot";
    if (filter === "bills") return isRealBill(ev);
    if (filter === "void-items") return isVoidItems(ev);
    if (filter === "void-bills") return isVoidBills(ev);
    if (filter === "sc") return isScEvent(ev);
    if (filter === "leakage") return false; // leakage renders its own rows
    return isDupBill(ev); // duplicates
  };

  // Events feeding all tabs: live tonight by default, or the custom date+time
  // window pulled from the permanent cloud logs on Apply.
  const baseEvents = useMemo<AuditEvent[]>(
    () => rangeEvents ?? events.filter((e) => new Date(e.at).getTime() >= nightStart),
    [rangeEvents, events, nightStart],
  );

  // ── 🆕 2026-07-22 — floor + bill-source filters (KOTs/Bills tabs) ──────────
  // Floor: canonical table-id mapping first (ground/first/rooftop table lists),
  // then the printed floorLabel text as fallback ("Rooftop", "First Floor /
  // Dining" …). Rows whose floor can't be determined only show under
  // ALL FLOORS — honest, never guessed.
  const floorOfEv = (ev: AuditEvent): "ground" | "first" | "rooftop" | null => {
    const id = ev.kind === "kot" ? ev.tableId
      : ev.kind === "bill" ? (ev.row.tableId || ev.row.ref) : "";
    const byId = tableFloorForIdOrNull(id);
    if (byId) return byId;
    const lbl = ((ev.kind === "kot" || ev.kind === "bill") ? ev.floorLabel || "" : "").toLowerCase();
    if (/roof/.test(lbl)) return "rooftop";
    if (/first|din/.test(lbl)) return "first";   // "dining"/"dinning" both match
    if (/ground/.test(lbl)) return "ground";
    // 🆕 2026-08-02 (owner: "GROUND food ₹14k on a ₹10L night?!") — bar
    // walk-ins/covers carry NO floor-coded table id, so ~40% of KOT value fell
    // out of every floor pill. Fall back to the PRINTER STATION the docket was
    // sent to: gf_* → ground, rt_* → rooftop, ff_* → first. The shared main
    // kitchen ("kitchen") serves all floors → stays unmapped (honest).
    if (ev.kind === "kot") {
      const dests = ev.destinations || [];
      if (dests.some((d) => d.startsWith("gf"))) return "ground";
      if (dests.some((d) => d.startsWith("rt"))) return "rooftop";
      if (dests.some((d) => d.startsWith("ff"))) return "first";
    }
    return null;
  };
  const matchesFloor = (ev: AuditEvent) => {
    if (audFloor === "all" || (filter !== "kots" && filter !== "bills")) return true;
    return floorOfEv(ev) === audFloor;
  };
  // Bill source: BAR cash & carry = per-round bar bill OR wallet-cover bill;
  // TABLES = everything printed against a table reservation.
  const isBarBill = (ev: AuditEvent) =>
    ev.kind === "bill" && (!!ev.row.roundBill || ev.row.source === "wallet");
  const matchesBillSrc = (ev: AuditEvent) => {
    if (billSrc === "all" || filter !== "bills" || ev.kind !== "bill") return true;
    return billSrc === "bar" ? isBarBill(ev) : !isBarBill(ev);
  };

  // Per-tab summary — count + ₹ for the active window. Duplicates (reprints)
  // are excluded from KOT/Bill sums so nothing counts twice. For KOTs/Bills a
  // mixed docket's items are split per category, so the category pills show
  // ITEM counts (qty) + exact ₹ — Food + Liquor + NAB always add up to ALL.
  // (Owner 2026-07-22: "ALL says 21 but 16+1+6=23" — mixed KOTs were counted
  // once per category. Item counts partition exactly; docket counts cannot.)
  const summary = useMemo(() => {
    const s = {
      count: 0, amount: 0, items: 0,
      food: { count: 0, amount: 0, items: 0 }, liquor: { count: 0, amount: 0, items: 0 }, nab: { count: 0, amount: 0, items: 0 },
    };
    for (const ev of baseEvents) {
      // 🆕 2026-07-22 — the summary respects the floor + bill-source pills so
      // the counts/₹ always match the list below.
      if (!matchesFloor(ev) || !matchesBillSrc(ev)) continue;
      if (filter === "kots") {
        if (ev.kind !== "kot" || ev.isDuplicate) continue;
        s.count += 1;
        for (const it of ev.items || []) {
          const cat = itemCatOf(it);
          const val = (it.p || 0) * (it.qty || 0);
          const qty = it.qty || 0;
          s.amount += val; s.items += qty;
          s[cat].amount += val; s[cat].items += qty;
        }
      } else if (filter === "bills") {
        if (!isRealBill(ev) || ev.kind !== "bill" || ev.row.isDuplicate) continue;
        s.count += 1;
        s.amount += ev.row.total || 0;
        for (const it of ev.row.items || []) {
          const cat = itemCatOf(it);
          const val = (it.p || 0) * (it.qty || 0);
          const qty = it.qty || 0;
          s.items += qty;
          s[cat].amount += val; s[cat].items += qty;
        }
      } else if (filter === "void-items") {
        if (!isVoidItems(ev) || ev.kind !== "void") continue;
        s.count += 1; s.amount += ev.valueLost || 0;
      } else if (filter === "void-bills") {
        if (!isVoidBills(ev) || ev.kind !== "void") continue;
        s.count += 1; s.amount += ev.valueLost || 0;
      } else if (filter === "sc") {
        // Count every SC event; ₹ = SC actually given up on SETTLED bills only
        // (the "sc-waiver" rows written at Mark-Paid). Toggle rows are the live
        // trail — summing them too would double-count the same bill.
        if (!isScEvent(ev) || ev.kind !== "override") continue;
        s.count += 1;
        if (ev.overrideKind === "sc-waiver") {
          s.amount += Math.max(0, (ev.valueBefore || 0) - (ev.valueAfter || 0));
        }
      } else { // duplicates
        if (!isDupBill(ev)) continue;
        s.count += 1;
        s.amount += ev.kind === "bill" ? (ev.row.total || 0) : ev.kind === "kot" ? (ev.roundTotal || 0) : 0;
      }
    }
    return s;
  }, [baseEvents, filter, audFloor, billSrc]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── 🚨 LEAKAGE — every KOT must be tallied inside a bill ──────────────────
  // Per table + night: KOT item value − voided value − billed coverage.
  // Coverage = the LARGEST cumulative bill print (table bills repeat the whole
  // running tab each print, incl. NC comp / owner / BILL DUE receipts — those
  // are exits, not leakage) PLUS the sum of per-round bar bills (each its own
  // invoice). Anything left over is attributed to that table's newest KOTs.
  const nightKeyOf = (iso: string) =>
    new Date(new Date(iso).getTime() - 12 * 3600_000 + 5.5 * 3600_000).toISOString().slice(0, 10);
  const leakRows = useMemo<LeakRow[]>(() => {
    interface Grp {
      kotVal: number; voidVal: number; roundSum: number;
      // 🆕 2026-08-02 — tables are REUSED across a night (party leaves, new
      // party sits). Cumulative-bill coverage must be the SUM of each PARTY's
      // largest print, not one max per table — else the second party's whole
      // tab shows as fake leakage. Party key = the bill's reservationId
      // (stamped on posKOTs bill docs); legacy bills without one share the
      // "" bucket, which keeps the old max-only behavior (never over-credits).
      cumByParty: Map<string, number>;
      // 🆕 per-party bill facts for the DIAGNOSIS label: when did this party's
      // LAST cumulative bill print, and which invoice serial was it?
      partyBills: Map<string, { lastAt: string; billNo: string }>;
      billNo: string; kots: Array<Extract<AuditEvent, { kind: "kot" }>>;
      roundInvs: Set<string>;
    }
    const groups = new Map<string, Grp>();
    // One CANONICAL key for KOTs, bills and voids: uppercase table/cover ref +
    // night. Both posKOTs rows and bill print logs stamp the same tableId /
    // cover ref, but the live wallet bill feed upper-cases it — normalize.
    const keyOf = (idOrRef: string, atIso: string) =>
      `${(idOrRef || "").trim().toUpperCase()}|${nightKeyOf(atIso)}`;
    const grp = (key: string): Grp => {
      let g = groups.get(key);
      if (!g) { g = { kotVal: 0, voidVal: 0, cumByParty: new Map(), partyBills: new Map(), roundSum: 0, billNo: "", kots: [], roundInvs: new Set() }; groups.set(key, g); }
      return g;
    };
    const itemsVal = (items: HodOrderItem[] | undefined) =>
      (items || []).reduce((s2, it) => s2 + (it.p || 0) * (it.qty || 0), 0);
    // PASS 1 — KOTs & voids first: the KOT timeline (each KOT carries its
    // party's reservationId) is what lets PASS 2 attribute a legacy bill
    // (no reservationId on the doc) to the right party on a reused table.
    const billEvs: Array<Extract<AuditEvent, { kind: "bill" }>> = [];
    for (const ev of baseEvents) {
      if (ev.kind === "kot" && !ev.isDuplicate) {
        const g = grp(keyOf(ev.tableId, ev.at));
        g.kotVal += itemsVal(ev.items); g.kots.push(ev);
      } else if (ev.kind === "bill" && !ev.row.isDuplicate && !ev.row.prePayment) {
        billEvs.push(ev);
        continue;
      } else if (ev.kind === "void") {
        grp(keyOf(ev.tableId, ev.at)).voidVal += ev.valueLost || 0;
      }
    }
    // Sort each group's KOTs oldest-first for party lookup by bill time.
    groups.forEach((g) => g.kots.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)));
    // PASS 2 — bills.
    for (const ev of billEvs) {
      {
        // ALL bill prints count as coverage — including NC comp / owner /
        // BILL DUE receipts (excluded from the Bills tab, but they ARE a
        // legitimate exit for the items; leakage = NO paper at all).
        // 🆕 2026-07-25 — PRE-PAYMENT view copies are NOT coverage: a table
        // that printed the customer-view paper but never settled must still
        // show as leakage (that paper collects money without a settle).
        // 🆕 2026-08-02 — group by the PHYSICAL tableId when the bill doc has
        // one (wallet/cover bills carry the COVER ref, which never matches the
        // KOT's tableId — proxy-table bar rounds looked "unbilled" forever).
        const g = grp(keyOf(ev.row.tableId || ev.row.ref, ev.at));
        const v = itemsVal(ev.row.items);
        const inv = ev.row.invoiceNumber || ev.row.billNumber || "";
        if (ev.row.roundBill) {
          // Each per-round bar bill is a DISTINCT invoice — count each serial once.
          const invKey = inv || `noinv|${ev.at}`;
          if (!g.roundInvs.has(invKey)) { g.roundInvs.add(invKey); g.roundSum += v; }
        } else {
          // Table bills reprint the whole cumulative tab — take the LARGEST
          // per PARTY, then sum parties (table-reuse safe: two parties on the
          // same table each keep their own bill; the old single max flagged
          // the smaller party's whole tab as fake leakage).
          // Party key: the bill doc's reservationId (stamped from 2 Aug), else
          // INFER from the KOT timeline — the party whose KOT most recently
          // preceded this print (bills always print after the party's KOTs).
          let party = ev.row.reservationId || "";
          if (!party) {
            for (const k of g.kots) {
              if (k.at <= ev.at && k.reservationId) party = k.reservationId;
              if (k.at > ev.at) break;
            }
          }
          g.cumByParty.set(party, Math.max(g.cumByParty.get(party) || 0, v));
          const pb = g.partyBills.get(party) || { lastAt: "", billNo: "" };
          if (ev.at >= pb.lastAt) { pb.lastAt = ev.at; if (inv) pb.billNo = inv; }
          g.partyBills.set(party, pb);
        }
        if (inv) g.billNo = inv; // keep latest bill number seen
      }
    }
    const rows: LeakRow[] = [];
    // 🆕 2026-08-02 — NC ledger cover is per NIGHT (bar NC KOTs punch under the
    // literal "NC" table id); consume it once per night, newest groups first.
    const ncCoverLeft = new Map(ncLedgerCover);
    groups.forEach((g, key) => {
      const [tableId, night] = key.split("|");
      // NC-family settles (comp / ladies / owner / bill due) are LOGGED exits
      // on the NC ledger — never leakage.
      if (ncSettledKeys.has(key)) return;
      const adj = transferAdj.get(key);
      let cumSum = 0;
      g.cumByParty.forEach((v) => { cumSum += v; });
      // 🆕 2026-08-02 (owner) — the SETTLE is the authoritative record; printed
      // bills are optional (customer copies). Coverage = the BETTER of the two
      // proofs (max, not sum — both describe the same items): what was on the
      // settled reservation doc(s) vs the largest cumulative bill per party.
      // A settled table whose receipt print failed is now fully covered.
      const settleVal = settleCoverage.get(key) || 0;
      const covered = Math.max(cumSum, settleVal);
      const settleIsProof = settleVal >= cumSum && settleVal > 0;
      let remaining = g.kotVal + (adj?.in || 0) - g.voidVal - (adj?.out || 0) - covered - g.roundSum;
      if (tableId === "NC" && remaining > 1) {
        const avail = ncCoverLeft.get(night) || 0;
        const use = Math.min(avail, remaining);
        remaining -= use;
        ncCoverLeft.set(night, avail - use);
      }
      if (remaining <= 1) return; // fully tallied (±₹1 rounding)
      const running = openTableKeys.has(`${tableId}|${night}`);
      // Attribute the missing money to the NEWEST unbilled KOTs first — the
      // most likely rounds to have been left off the bill.
      const sorted = [...g.kots].sort((a, b) => (a.at < b.at ? 1 : -1));
      for (const k of sorted) {
        if (remaining <= 1) break;
        const kv = itemsVal(k.items);
        if (kv <= 0) continue;
        const take = Math.min(kv, remaining);
        remaining -= take;
        // ── DIAGNOSIS — why is this round's money missing? Compare the round
        // against ITS party's last cumulative bill print.
        const party = k.reservationId || "";
        const pb = g.partyBills.get(party) || g.partyBills.get("");
        const hasAnyBill = !!pb || g.roundInvs.size > 0;
        let reason: string;
        if (settleIsProof) {
          // The settle record itself is the coverage here, and it's SHORT:
          // items were punched + served but never made it into the charge.
          reason = "Table was settled and released, but this round's items are missing from what was charged — no matching void logged";
        } else if (!hasAnyBill) {
          reason = "No bill was printed for this table all night — orders served but never billed";
        } else if (!pb) {
          reason = "Only per-round bar bills printed here — this round has no bill of its own";
        } else if (k.at > pb.lastAt) {
          reason = `Punched AFTER the last bill print${pb.billNo ? ` (${pb.billNo})` : ""} — this round never made it onto a bill`;
        } else if (take < kv - 1) {
          reason = `Bill${pb.billNo ? ` ${pb.billNo}` : ""} covers part of this round — some items were dropped or edited off the bill`;
        } else {
          reason = `Bill${pb.billNo ? ` ${pb.billNo}` : ""} printed after this round but its total is short — items dropped/edited between punch and print`;
        }
        rows.push({
          at: k.at, tableId, night,
          floor: tableFloorForIdOrNull(tableId) || "",
          captain: k.staff || "", punchedBy: k.punchedBy || k.staff || "",
          customerName: k.customerName || "", roundNum: k.roundNum,
          billNumber: pb?.billNo || g.billNo || "NO BILL",
          leakAmount: Math.round(take), running, reason,
        });
      }
    });
    return rows.sort((a, b) => (a.at < b.at ? 1 : -1));
  }, [baseEvents, openTableKeys, ncSettledKeys, ncLedgerCover, transferAdj, settleCoverage]);
  const leakTotal = leakRows.reduce((s2, r) => s2 + r.leakAmount, 0);
  // 🆕 2026-08-02 (owner) — STILL-RUNNING tables are mid-service, not leakage:
  // keep them out of the LIST entirely (the amber counter box still shows the
  // total so nothing is hidden).
  const leakFiltered = useMemo(() =>
    leakRows.filter((r) => !r.running).filter((r) => !q ||
      `${r.tableId} ${r.captain} ${r.punchedBy} ${r.customerName} ${r.billNumber} ${r.floor} ${r.reason}`.toLowerCase().includes(q)),
    [leakRows, q]);

  // Fetch which table docs are still OPEN (unpaid) for the nights in the
  // active window — released/settled docs are deleted, so presence + !paid
  // means the table is genuinely still running (not leakage yet).
  useEffect(() => {
    if (filter !== "leakage") return;
    const nights = new Set<string>();
    for (const ev of baseEvents) if (ev.kind === "kot") nights.add(nightKeyOf(ev.at));
    if (nights.size === 0) { setOpenTableKeys(new Set()); return; }
    let cancelled = false;
    (async () => {
      try {
        const keys = new Set<string>();
        const ncKeys = new Set<string>();
        const settleCov = new Map<string, number>();
        // Release mirrors the live doc into tableHistory before deleting it —
        // a read racing that window could see the SAME settled doc in both
        // collections. Dedupe by doc id so its item value is credited once.
        const settleCovSeen = new Set<string>();
        // Partial-transfer netting — the same log entry lives on BOTH the
        // source and destination docs, so dedupe by a stable signature before
        // crediting either side.
        const seenTransfers = new Set<string>();
        const adj = new Map<string, { out: number; in: number }>();
        const bumpAdj = (key: string, field: "out" | "in", v: number) => {
          if (!key || v <= 0) return;
          const a = adj.get(key) || { out: 0, in: 0 };
          a[field] += v;
          adj.set(key, a);
        };
        const list = Array.from(nights);
        // Released/settled docs are ARCHIVED to tableHistory — read BOTH, else
        // an NC-settled table that was released still shows as red leakage.
        for (const colName of ["tableReservations", "tableHistory"]) {
          for (let i = 0; i < list.length; i += 10) {
            const snap = await getDocs(query(collection(db, colName), where("date", "in", list.slice(i, i + 10))));
            snap.forEach((d) => {
              const t = d.data() as Record<string, unknown>;
              const key = `${String(t.tableId || "").trim().toUpperCase()}|${String(t.date || "")}`;
              // 🆕 2026-08-02 — collect PARTIAL round-transfer entries (the
              // printed chit stays on the source table; net the moved value
              // out of the source and into the destination).
              const tLog = Array.isArray(t.transferLog) ? (t.transferLog as Array<Record<string, unknown>>) : [];
              for (const tr of tLog) {
                if (!tr || tr.kind !== "round-transfer" || tr.partial !== true) continue;
                const sig = `${tr.at}|${tr.fromDocId}|${tr.toDocId}|${tr.fromRoundNum}|${tr.toRoundNum}|${tr.value}`;
                if (seenTransfers.has(sig)) continue;
                seenTransfers.add(sig);
                const val = typeof tr.value === "number" ? tr.value : 0;
                // Night from the transfer's own timestamp — the same entry is
                // read from both docs, so a doc-date mismatch can't mis-key it.
                const night = tr.at ? nightKeyOf(String(tr.at)) : String(t.date || "");
                bumpAdj(`${String(tr.fromTableId || "").trim().toUpperCase()}|${night}`, "out", val);
                bumpAdj(`${String(tr.toTableId || "").trim().toUpperCase()}|${night}`, "in", val);
              }
              // 🆕 2026-08-02 — NC-family settle (comp / ladies / owner / bill
              // due) rides movedToBillDue. Its exit lives on the NC ledger —
              // logged, NOT leakage.
              if (t.movedToBillDue === true) { ncKeys.add(key); return; }
              const st = String(t.status || "");
              if (st === "voided" || st === "cancelled") return;
              if (t.isGroupHold === true) return;
              // 🆕 2026-08-02 (owner) — the SETTLE is the authoritative record
              // (printed bills are optional). Credit the doc's pre-discount
              // item value as coverage for every settled doc, live OR archived.
              // Discounts/waivers were manager-gated + logged at settle, so the
              // punched-vs-charged comparison stays at raw item value.
              if (t.paid === true && !settleCovSeen.has(d.id)) {
                settleCovSeen.add(d.id);
                const rounds = Array.isArray(t.tabRounds) ? (t.tabRounds as Array<Record<string, unknown>>) : [];
                let v = 0;
                for (const rd of rounds) {
                  const its = Array.isArray(rd?.items) ? (rd.items as Array<{ p?: number; qty?: number }>) : [];
                  for (const it of its) v += (it?.p || 0) * (it?.qty || 0);
                }
                if (v > 0) settleCov.set(key, (settleCov.get(key) || 0) + v);
              }
              if (colName === "tableHistory") return; // archived = released, judge it
              // 🆕 2026-08-02 (owner) — leakage rows only appear for tables that
              // are SETTLED AND RELEASED. Any doc still live (unpaid mid-service
              // OR settled-awaiting-release) stays amber "still running".
              keys.add(key);
            });
          }
        }
        // Bar-counter NC ledger rows (KOTs punched under tableId "NC") — sum
        // per-night ITEM value so those KOTs are recognised as covered.
        const sorted = [...list].sort();
        const ncDocs = await fetchNcForRange(sorted[0], sorted[sorted.length - 1]).catch(() => [] as BillDueDoc[]);
        const cover = new Map<string, number>();
        const bump = (night: string, v: number) => { if (night && v > 0) cover.set(night, (cover.get(night) || 0) + v); };
        const itemVal = (items?: Array<{ p: number; qty: number }> | null) =>
          (items || []).reduce((s2, it) => s2 + (it.p || 0) * (it.qty || 0), 0);
        for (const nc of ncDocs) {
          if (nc.status === "voided") continue;
          if (Array.isArray(nc.rounds) && nc.rounds.length > 0) {
            for (const rd of nc.rounds) bump(rd.night, itemVal(rd.items));
          } else {
            bump(nc.operationalNight, itemVal(nc.items));
          }
        }
        if (!cancelled) { setOpenTableKeys(keys); setNcSettledKeys(ncKeys); setNcLedgerCover(cover); setTransferAdj(adj); setSettleCoverage(settleCov); }
      } catch { /* leave keys empty — rows show red, honest worst-case */ }
    })();
    return () => { cancelled = true; };
  }, [filter, baseEvents]); // eslint-disable-line react-hooks/exhaustive-deps

  const matchesCat = (ev: AuditEvent) => {
    if (kotCat === "all" || (filter !== "kots" && filter !== "bills")) return true;
    const items: HodOrderItem[] = ev.kind === "kot" ? ev.items || [] : ev.kind === "bill" ? ev.row.items || [] : [];
    return items.some((it) => itemCatOf(it) === kotCat);
  };

  // IST helpers — date+time inputs are IST wall-clock regardless of device tz.
  const istDateStr = (ms: number) => new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 10);
  const istTimeStr = (ms: number) => new Date(ms + 5.5 * 3600_000).toISOString().slice(11, 16);
  const istParse = (dateS: string, timeS: string) =>
    dateS ? Date.parse(`${dateS}T${timeS || "00:00"}:00.000Z`) - 5.5 * 3600_000 : NaN;

  const applyRange = async () => {
    const startMs = istParse(rngFromDate || istDateStr(nightStart), rngFromTime || istTimeStr(nightStart));
    const endMs = istParse(rngToDate || istDateStr(Date.now()), rngToTime || istTimeStr(Date.now()));
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      await centeredAlert("INVALID RANGE", "Pick a valid From/To — To must be after From.", "error", true); return;
    }
    if (endMs - startMs > 45 * 86_400_000) { await centeredAlert("RANGE TOO BIG", "Range too big — pick 45 days or less.", "error", true); return; }
    setRangeLoading(true);
    try {
      const fromNight = opNight(new Date(startMs).toISOString());
      const toNight = opNight(new Date(endMs).toISOString());
      const [{ bills, kots }, voidEvents, ncRows, settledPay] = await Promise.all([
        getBillKotPrintsByRange(startMs, endMs),
        fetchVoidEventsByRange(startMs, endMs),
        fetchNcForRange(fromNight, toNight),
        buildSettledPayMap(fromNight, toNight),
      ]);
      // Printed-before-payment bills inherit the authoritative settle method.
      // This is display-only and uses the same conservative matching as GST.
      applySettledPayFallback(bills, settledPay.map);
      const normName = (s: string) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const ncDisposition = (b: (typeof bills)[number]): string => {
        if (b.paymentMethod || (b.tenders && b.tenders.length > 0)) return "";
        const inv = b.billNumber || "";
        const exact = ncRows.find((r) => {
          if (r.kind !== "comp" && r.kind !== "ladies" && r.kind !== "owner") return false;
          const refs = [r.sourceInvoiceNumber, ...(r.sourceInvoiceNumbers || [])]
            .filter(Boolean).map((s) => String(s));
          return Boolean(inv && refs.some((s) => s === inv || baseRef(s) === baseRef(inv)));
        });
        // Modern CASH & CARRY rounds must use exact source-invoice linkage.
        // Never repeat the unsafe name-only match that caused the ₹1,625 gap.
        const legacy = !b.roundBill && !exact
          ? ncRows.find((r) =>
              (r.kind === "comp" || r.kind === "ladies" || r.kind === "owner") &&
              normName(r.customerName) === normName(b.customerName) &&
              r.operationalNight === regNight(b))
          : undefined;
        const hit = exact || legacy;
        if (hit?.kind === "owner") return "OWNER TAB · NO GST";
        if (hit?.kind === "ladies") return "LADIES FREE · NO GST";
        if (hit?.kind === "comp") return "NC COMP · NO GST";
        return "";
      };
      const dispositionOf = (b: (typeof bills)[number]): string => {
        if (b.prePayment || b.paymentMethod || (b.tenders && b.tenders.length > 0)) return "";
        if (isVoidedBill(b, settledPay.voided)) return "VOIDED";
        return ncDisposition(b) || "UNSETTLED · PAYMENT NOT RECORDED";
      };
      const money = (n: number) => Math.round(n * 100) / 100;
      const rows: AuditEvent[] = [];
      for (const [i, k] of kots.entries()) {
        rows.push({
          kind: "kot", at: k.at, id: `range-${i}-${k.at}`,
          tableId: k.tableId, staff: k.staff, roundNum: k.roundNum,
          itemCount: (k.items || []).reduce((s2, it) => s2 + (it.qty || 0), 0),
          roundTotal: k.roundTotal, destinations: k.destinations,
          isDuplicate: k.isDuplicate, customerName: k.customerName,
          items: k.items as HodOrderItem[], punchedBy: k.punchedBy,
          reservationId: k.reservationId,
          floorLabel: k.floorLabel || "",
        });
      }
      for (const b of bills) {
        rows.push({
          kind: "bill", at: b.at, tenders: b.tenders,
          floorLabel: b.floorLabel || "",
          row: {
            at: b.at, source: "table" as const, docId: b.billNumber,
            ref: b.tableId, tableId: b.tableId?.toUpperCase() || "", customerName: b.customerName,
            by: b.staff, total: money(b.total), itemCount: b.items.length,
            isDuplicate: b.isDuplicate, billNumber: b.billNumber,
            invoiceNumber: b.billNumber, printIndex: 1,
            roundBill: !!b.roundBill,
            reservationId: b.reservationId,
            items: b.items as HodOrderItem[],
            subtotal: money(b.subtotal), discount: money(b.discount),
            serviceCharge: money(b.serviceCharge),
            tax: money((b.cgst || 0) + (b.sgst || 0)),
            captain: b.staff, paymentMethod: b.paymentMethod,
            reprintReason: b.reprintReason, reprintApprovedBy: b.reprintApprovedBy,
            reprintedBy: b.reprintedBy, reprintedAt: b.reprintedAt,
            prePayment: b.prePayment,
            paymentStatusLabel: dispositionOf(b),
          },
        });
      }
      rows.push(...voidEvents.filter((v) => {
        const t = new Date(v.at).getTime();
        return t >= startMs && t <= endMs;
      }));
      setRangeEvents(rows);
      const lbl = (ms: number) => new Date(ms).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true });
      setRangeLabel(`${lbl(startMs)} → ${lbl(endMs)}`);
    } catch (e: any) {
      await centeredAlert("LOAD FAILED", "Could not load that range: " + (e?.message || String(e)), "error", true);
    }
    setRangeLoading(false);
  };

  const filtered = useMemo(() => {
    const main = baseEvents.filter((ev) =>
      tabMatch(ev) && matchesCat(ev) && matchesFloor(ev) && matchesBillSrc(ev) && (!q || auditSearchText(ev).includes(q)));
    // Past-loaded bills (📋 Load Bills): shown alongside the live feed on the
    // Bills/Duplicates tabs so any bill number from any date can be found
    // without downloading a CSV. Skipped in custom-range mode (the range fetch
    // already covers its own window) and inside tonight's window (already live).
    const extraFiltered = !rangeEvents && extraEvents.length > 0 && (filter === "bills" || filter === "duplicates" || filter === "void-items" || filter === "void-bills")
      ? extraEvents.filter((ev) => {
          if (new Date(ev.at).getTime() >= nightStart) return false;
          if (filter === "bills" && !(isRealBill(ev))) return false;
          if (filter === "duplicates" && !isDupBill(ev)) return false;
          // 🆕 2026-07-25 — loaded past voids surface on their tabs too.
          if (filter === "void-items" && !isVoidItems(ev)) return false;
          if (filter === "void-bills" && !isVoidBills(ev)) return false;
          return matchesCat(ev) && matchesFloor(ev) && matchesBillSrc(ev) && (!q || auditSearchText(ev).includes(q));
        })
      : [];
    return [...main, ...extraFiltered].sort((a, b) => (a.at < b.at ? 1 : -1));
  }, [baseEvents, extraEvents, rangeEvents, filter, nightStart, q, kotCat, audFloor, billSrc]); // eslint-disable-line react-hooks/exhaustive-deps

  // 🆕 2026-07-25 — tab counters include the loaded past events (Load Bills)
  // exactly like the lists do, so a count of 0 never hides loaded past rows.
  const extraPast = !rangeEvents
    ? extraEvents.filter((ev) => new Date(ev.at).getTime() < nightStart)
    : [];
  const counts = {
    kots: baseEvents.filter((e) => e.kind === "kot").length,
    bills: baseEvents.filter(isRealBill).length + extraPast.filter(isRealBill).length,
    voidItems: baseEvents.filter(isVoidItems).length + extraPast.filter(isVoidItems).length,
    voidBills: baseEvents.filter(isVoidBills).length + extraPast.filter(isVoidBills).length,
    duplicates: baseEvents.filter(isDupBill).length + extraPast.filter(isDupBill).length,
    sc: baseEvents.filter(isScEvent).length,
    // Badge counts only RED rows — still-running tables are mid-service, not
    // leakage, and inflating the number just alarms the owner.
    leakage: leakRows.filter((r) => !r.running).length,
  };
  const nightLabel = new Date(nightStart).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "2-digit", month: "short" });

  const fmt = (iso: string) => {
    const d = new Date(iso);
    return d.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  };

  // ── Download KOTs + Bills as CSV for ANY date range the owner picks. Pulls
  //    the exact range from the permanent posKOTs cloud log (a real read, only on
  //    tap — never a listener). Every row carries its own IST Date + Time so the
  //    owner can sort/filter by any single day in Excel. ──
  // 12:00 PM noon IST (operational-night start — same boundary as Door reports /
  // getOperationalNightStr) on YYYY-MM-DD = 06:30 UTC. Aligned 2026-07-16.
  const nightStartMsOf = gstNightStartMsOf;

  const downloadCsv = async () => {
    if (downloading) return;
    const start = nightStartMsOf(dlFrom);
    // End = last millisecond BEFORE NOON IST the day after `to`, so a print at
    // exactly the next night's noon is NOT pulled into this night (exclusive boundary).
    const end = nightStartMsOf(dlTo) + 86_400_000 - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      await centeredAlert("INVALID RANGE", "Please pick a valid date range — 'To' must be on or after 'From'.", "error", true); return;
    }
    const nights = Math.round((end + 1 - start) / 86_400_000);
    if (nights > 7 && !(await centeredConfirm(
      "LARGE DOWNLOAD",
      `This will download ${nights} nights of bills + KOTs straight from the cloud.\n\n` +
      `Bigger ranges read more data (a small cost). Pick the smallest range you need.\n\nContinue?`,
      "YES", "CANCEL", true
    ))) return;

    setDownloading(true);
    try {
      const [{ bills: rawBills, kots }, ncRows] = await Promise.all([
        getBillKotPrintsByRange(start, end),
        fetchNcForRange(dlFrom, dlTo).catch(() => [] as BillDueDoc[]),
      ]);
      // 🆕 2026-07-25 — PRE-PAYMENT view copies are not invoices; keep them out
      // of the tax-register CSV (same exclusion as gst-engine fetchGstRange).
      const bills = rawBills.filter((b) => !b.prePayment);

      // 🆕 2026-07-15 (CA reconciliation, Jul-14 night: Prepaid ₹123,896 vs door
      // ₹123,500) — the HODENT "Prepaid = total − tenders" INFERENCE can overstate
      // the wallet portion: cumulative bar bills only carry the LAST round's tender,
      // while earlier rounds' fresh money is logged on the cover doc as *_direct
      // transactions ("Direct payment on bill"). Jul-14: ₹4,919 of real Cash/UPI/Card
      // landed in Prepaid this way. Fix: fetch the range's covers and CAP each bill's
      // inferred Prepaid at the cover's ACTUAL bar-wallet spend, reallocating the
      // residual to the direct tenders recorded on the cover (by method). FAIL-OPEN:
      // any fetch error or missing cover → old inference, byte-identical output.
      // Grand totals / GST / taxable are untouched — only the mode-column split.
      // 🆕 2026-07-16 — diagnostics: a silently-failed cover fetch used to
      // fail-open into uncapped Prepaid with NO trace. The diag object makes
      // the cap's inputs/outcome visible in the CSV (display-only).
      const capDiag = newPrepaidCapDiag();
      // 🆕 2026-07-16 — settled-pay fallback map fetched in parallel with the
      // cover map (both fail-open; see gst-engine).
      const [coverPayByRef, settledPay] = await Promise.all([
        buildCoverPayMap(dlFrom, dlTo, capDiag),
        buildSettledPayMap(dlFrom, dlTo).catch(
          (): SettledPayLookup => ({ map: new Map<string, SettledPayInfo>(), voided: new Set<string>() })
        ),
      ]);
      const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      const row = (cells: unknown[]) => cells.map(esc).join(",");
      const r2 = (n: number) => Math.round(n * 100) / 100; // 2-decimal rupees
      const dt = (iso: string): [string, string] => {
        const d = new Date(iso);
        const date = d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }); // YYYY-MM-DD
        const time = d.toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour12: false });
        return [date, time];
      };
      // gstBreakup imported from @/lib/gst-engine (verbatim extraction).

      // Reprint-dedup + NC-exclusion pipeline (Steps 1-3) — @/lib/gst-engine.
      const { invoices, reprintCount, ncCrossRefCount } = buildGstInvoices(bills, ncRows);
      // 🆕 2026-07-16 (CA) — bills printed BEFORE payment (no receipt reprint
      // after settle) inherit the settled table record's payment mode/splits,
      // so "Unknown (check records)" only remains when there is genuinely no
      // payment record anywhere. Mode-column split only; totals untouched.
      const healedPayRows = applySettledPayFallback(invoices, settledPay.map);
      // 🆕 2026-07-16 — bills printed then VOIDED (no money ever collected)
      // are dropped from the register entirely; only rows still lacking any
      // payment info after the healing pass are eligible (paid rows never drop).
      const droppedVoidRows = dropVoidedBills(invoices, settledPay.voided);

      const L: string[] = [];
      L.push("HOUSE OF DOPAMINE — GST REPORT (Bills + KOTs)");
      L.push(row(["Supplier GSTIN", bills.find((b) => b.gstin)?.gstin || "29AARFH2309E1ZC"]));
      L.push(row(["Period (club nights)", `${dlFrom} to ${dlTo}`, "A club night = 12 PM (noon) to next 12 PM — same window as Door reports"]));
      L.push(row(["Generated", new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })]));
      L.push("");
      L.push("THIS FILE HAS 5 PARTS:");
      L.push("1) TAX INVOICE REGISTER = your actual GST bills (use this for GST filing). Reprints removed. NC/comp/ladies/owners EXCLUDED.");
      L.push("2) BILL ITEMS = the dishes/drinks on each bill (where the bill saved its items).");
      L.push("3) KOT REGISTER = kitchen/bar order tickets. These are NOT tax bills — operational only.");
      L.push("4) NC REGISTER = all complimentary / ladies / owners NC tabs. Nothing collected — no GST. Internal audit trail only.");
      L.push("5) PREPAID RECONCILIATION = why the 'Amount Redeemed' tile and the Prepaid column differ — bridged to the rupee, per cover. Timing/operational, not missing money.");
      L.push("Note: alcohol is OUTSIDE GST (state excise). GST 5% (CGST 2.5% + SGST 2.5%) applies to food only.");
      L.push("");

      // ── GST SUMMARY (over final invoices only) ──
      // Per-bill mode split (HODENT Prepaid cap incl.) — @/lib/gst-engine.
      const fillModeAmts = makeFillModeAmts(coverPayByRef, capDiag);

      const sum = summarizeGstInvoices(invoices, fillModeAmts);
      L.push("=== GST SUMMARY (final invoices only) ===");
      L.push(row(["Number of invoices", invoices.length]));
      L.push(row(["Taxable value @5% (food + soft drinks + service charge)", r2(sum.taxable)]));
      L.push(row(["CGST (2.5%)", r2(sum.cgst)]));
      L.push(row(["SGST (2.5%)", r2(sum.sgst)]));
      L.push(row(["Total GST", r2(sum.cgst + sum.sgst)]));
      L.push(row(["Non-GST / exempt value (alcohol)", r2(sum.exempt)]));
      L.push(row(["Round off", r2(sum.roundOff)]));
      L.push(row(["GRAND TOTAL COLLECTED", r2(sum.total)]));
      L.push(row(["(of which service charge, already inside taxable value)", r2(sum.sc)]));
      L.push(row(["(of which discount given off item value)", r2(sum.discount)]));
      L.push("Check: Taxable@5% + Exempt + CGST + SGST + Round off = Grand Total.");
      L.push("");
      L.push("Collected by payment mode (HODENT wallet covers: Prepaid = the cover balance ACTUALLY spent at the bar, verified against the cover record; fresh Cash/UPI/Card — including per-round direct payments — go to their own columns):");
      for (const col of BILL_MODE_COLS) {
        if (sum.byMode[col]) L.push(row([col, r2(sum.byMode[col])]));
      }
      // 🆕 2026-07-16 — always-printed diagnostics line: engine version + the
      // Prepaid-cap trace, so a report can never again hide WHICH build made
      // it or whether the cover fetch silently failed. Display-only.
      L.push(row([
        "Report engine",
        `schema v${GST_NIGHT_SCHEMA}`,
        capDiag.fetchError
          ? `COVER FETCH FAILED (Prepaid NOT capped): ${capDiag.fetchError}`
          : `HODENT covers loaded: ${capDiag.coversLoaded} (server${capDiag.fromCache ? " CACHE!" : ""}); wallet bills capped: ${capDiag.cappedBills}; over-stamped Prepaid dropped: ${r2(capDiag.droppedTotal)}; pay modes healed from settle records: ${healedPayRows}; voided bills dropped: ${droppedVoidRows}; over-tendered rows clamped: ${capDiag.overTenderBills} (₹${r2(capDiag.overTenderTrimmed)} trimmed)`,
      ]));
      L.push("Prepaid vs 'Amount Redeemed' tile: these are DIFFERENT measures and a small daily gap is NORMAL — see Section 5 (PREPAID RECONCILIATION) at the bottom for the per-cover bridge.");
      L.push("");

      // ── SECTION 1: TAX INVOICE REGISTER ──
      // 🆕 2026-07-03 (Khushi — "Cashier says Captain but we have no staff named
      // Captain"): bills printed before the login-name fix were stamped with the
      // generic placeholder literal. DISPLAY-only healing: when the bill's staff
      // is a generic literal, substitute the latest NON-generic KOT puncher for
      // the SAME table at-or-before the bill time (same range fetch — zero new
      // reads). Falls back to the stored value if no real name is found.
      const GENERIC_STAFF = /^(captain|staff|admin|customer|guest|bar|bartender|cashier)$/i;
      const cashierOf = (b: (typeof invoices)[number]): string => {
        const s = (b.staff || "").trim();
        if (s && !GENERIC_STAFF.test(s)) return s;
        let best = ""; let bestAt = "";
        for (const k of kots) {
          if (k.tableId !== b.tableId || k.at > b.at) continue;
          const who =
            k.punchedBy && !GENERIC_STAFF.test(k.punchedBy.trim()) ? k.punchedBy :
            k.staff && !GENERIC_STAFF.test(k.staff.trim()) ? k.staff : "";
          if (!who) continue;
          if (!bestAt || k.at >= bestAt) { best = who; bestAt = k.at; }
        }
        return best || s;
      };
      // Payment label — reflects all funds received, including cover-balance portion.
      // For HODENT covers where the wallet portion was inferred (not stored as a tender),
      // the label is updated to "Wallet (prepaid) + <method>" so the Payment column
      // matches the mode columns.
      const billPayLabel = (b: (typeof invoices)[number], walletAdded: number): string => {
        const base = (() => {
          if (b.paymentMethod) return prettyPayMode(b.paymentMethod) || b.paymentMethod;
          if (b.tenders && b.tenders.length > 0) {
            const parts = b.tenders.map((t) => prettyPayMode(t.method)).filter(Boolean);
            if (parts.length) return parts.join(" + ");
          }
          return "";
        })();
        if ((walletAdded > 0 || b.tenders?.some(t => /wallet|prepaid/i.test(t.method))) && !/wallet|prepaid/i.test(base)) {
          return base ? `Wallet (prepaid) + ${base}` : "Wallet (prepaid)";
        }
        return base || "UNSETTLED / PAYMENT NOT RECORDED";
      };

      L.push("=== 1) TAX INVOICE REGISTER (GST bills — reprints removed) ===");
      L.push("Each row reconciles: Taxable@5% + Exempt + CGST + SGST + Round Off = INVOICE TOTAL. Taxable@5% already includes service charge (GST is charged on it). Alcohol is exempt.");
      L.push("Payment mode columns: simple bills have the full amount in one column. HODENT cover bills: Prepaid = cover balance actually spent at the bar (capped against the cover record); Cash/UPI/Card = fresh money incl. per-round direct payments.");
      L.push("NC/comp/ladies/owners bills are excluded from this register — they appear in Section 4 (NC Register).");
      if (ncCrossRefCount > 0) {
        L.push(`Note: ${ncCrossRefCount} bill print(s) had no payment recorded but the SAME guest was settled as NC comp/ladies/owners that night — moved to Section 4 (NC Register), no GST due.`);
      }
      const sourceRounds = new Map<string, AuditRound[]>();
      const evidenceRef = (b: (typeof invoices)[number]) => b.reservationId ||
        (/^(HODENT|HODTIC|WALKIN-)/.test(b.tableId) ? b.tableId : "");
      const refs = [...new Set(invoices.map(evidenceRef).filter(Boolean))];
      // Bounded one-shot reads. Never install collection listeners for export.
      for (let i = 0; i < refs.length; i += 8) {
        await Promise.all(refs.slice(i, i + 8).map(async ref => {
          sourceRounds.set(ref, await loadAuditRounds(ref));
        }));
      }
      const punchDetails = (b: (typeof invoices)[number]) => {
        const ref = (b.reservationId || "").replace(/^hist:/, "");
        const matches = ref ? kots.filter(k => !k.isDuplicate && (k.reservationId || "").replace(/^hist:/, "") === ref && k.at <= b.at) : [];
        const rounds = sourceRounds.get(evidenceRef(b)) || [];
        const single = b.roundBill ? matchingBillRound(rounds, b.at, b.total) : null;
        const eligible = b.roundBill ? (single ? [single] : []) :
          rounds.filter(r => r.placedAt && Date.parse(r.placedAt) <= Date.parse(b.at));
        const names = [...new Set([...matches.map(k => k.punchedBy), ...eligible.map(roundPunchLabel)].filter(Boolean))];
        const times = [...new Set([...matches.map(k => k.punchedAt), ...eligible.map(r => r.placedAt)].filter((v): v is string => !!v))].sort();
        return [names.join("; ") || "Not recorded", times.map(t => dt(t).join(" ")).join("; ") || "Not recorded"];
      };
      L.push(row(["Date", "Time", "Invoice No", "Table", "Customer", "Cashier 2 (Settled by)", "Payment",
        "Item Value", "Discount", "Service Charge", "Taxable @5%", "CGST", "SGST", "Exempt (alcohol)", "Round Off", "INVOICE TOTAL",
        ...BILL_MODE_COLS, "Items", "Cashier 1 (Order punched by)", "Punching times (IST)"]));
      // 🆕 2026-07-12 (owner ask) — TOTAL row at the end of the register so the
      // collected-per-tender (Cash / Card / UPI / Prepaid / Swiggy / Zomato /
      // EazyDiner / Bill Due …) can be checked at a glance without a pivot.
      const regTot = {
        itemValue: 0, discount: 0, sc: 0, taxable: 0, cgst: 0, sgst: 0,
        exempt: 0, roundOff: 0, total: 0,
        byMode: Object.fromEntries(BILL_MODE_COLS.map((c) => [c, 0])) as Record<string, number>,
      };
      for (const b of invoices) {
        const [date, time] = dt(b.at); const g = gstBreakup(b);
        if (b.roundBill && /^(HODENT|HODTIC|WALKIN-)/.test(b.tableId)) {
          const round = matchingBillRound(sourceRounds.get(evidenceRef(b)) || [], b.at, b.total);
          b.tenders = evidencedWalletTender(round, b.total, b.tenders || []);
        }
        const { modeAmts, walletAdded } = fillModeAmts(b);
        const itemsDesc = b.items.length > 0
          ? b.items.map((it) => `${it.n} x${it.qty}`).join("; ")
          : "(items not saved on this bill)";
        L.push(row([date, time, b.billNumber, b.tableId, b.customerName, b.staff && !GENERIC_STAFF.test(b.staff) ? b.staff : "Not recorded", billPayLabel(b, walletAdded),
          r2(b.subtotal), r2(b.discount), r2(b.serviceCharge), g.taxableValue, r2(b.cgst), r2(b.sgst), g.exempt, r2(b.roundOff), r2(b.total),
          ...BILL_MODE_COLS.map((c) => modeAmts[c] || ""), itemsDesc, ...punchDetails(b)]));
        regTot.itemValue += b.subtotal; regTot.discount += b.discount; regTot.sc += b.serviceCharge;
        regTot.taxable += Number(g.taxableValue) || 0; regTot.cgst += b.cgst; regTot.sgst += b.sgst;
        regTot.exempt += Number(g.exempt) || 0; regTot.roundOff += b.roundOff; regTot.total += b.total;
        for (const c of BILL_MODE_COLS) regTot.byMode[c] += Number(modeAmts[c]) || 0;
      }
      if (invoices.length === 0) L.push("(no bills in this range)");
      else {
        L.push(row([`TOTAL (${invoices.length} invoices)`, "", "", "", "", "", "",
          r2(regTot.itemValue), r2(regTot.discount), r2(regTot.sc), r2(regTot.taxable), r2(regTot.cgst), r2(regTot.sgst), r2(regTot.exempt), r2(regTot.roundOff), r2(regTot.total),
          ...BILL_MODE_COLS.map((c) => regTot.byMode[c] ? r2(regTot.byMode[c]) : ""), "", "", ""]));
      }
      L.push("");

      // ── SECTION 2: BILL LINE ITEMS ──
      L.push("=== 2) BILL ITEMS (what was on each invoice) ===");
      L.push(row(["Date", "Time", "Invoice No", "Table", "Customer", "Item", "Qty", "Rate", "Amount", "Type", "GST treatment"]));
      let billItemRows = 0;
      for (const b of invoices) {
        const [date, time] = dt(b.at);
        for (const it of b.items) {
          billItemRows++;
          // Use the SAME exemption precedence as the bill engine (food→taxed
          // first, then alcohol, then tobacco-by-name) so report labels never
          // drift from how the invoice was actually taxed.
          const exempt = isHodItemGstExempt(it);
          const isAlc = it.alc === true || (it.t === "drink" && it.alc !== false);
          const isTobacco = exempt && !isAlc && it.t !== "food";
          const gstTreat = !exempt ? "GST 5% (food)" : isAlc ? "Non-GST (alcohol)" : "Non-GST (tobacco)";
          L.push(row([date, time, b.billNumber, b.tableId, b.customerName, it.n, it.qty, r2(it.p), r2(it.p * it.qty),
            it.t === "food" ? "Food" : isTobacco ? "Tobacco" : it.t === "drink" ? "Drink" : "—", gstTreat]));
        }
      }
      if (billItemRows === 0) L.push("(bills in this range did not save line items — see KOT REGISTER below for the itemised orders)");
      L.push("");

      // ── SECTION 3: KOT REGISTER (operational, itemised) ──
      L.push("=== 3) KOT REGISTER (kitchen / bar order tickets — NOT tax bills) ===");
      L.push("Operational audit trail only — nothing here counts toward GST. VOIDED bills' tickets and their *** BILL VOIDED / VOID NOTICE *** slips are kept ON PURPOSE (proof the kitchen/bar was told to stop); the voided bill itself is EXCLUDED from the Tax Invoice Register (Section 1).");
      L.push(row(["Date", "Time", "Table", "Customer", "Round", "Sent to", "Item", "Qty", "Rate", "Amount", "Staff", "Punched By", "Reprint", "Punching time (IST)"]));
      let kotItemRows = 0;
      for (const k of kots) {
        const [date, time] = dt(k.at); const sentTo = k.destinations.join(" ");
        if (k.items.length === 0) continue; // skip empty husk rounds
        for (const it of k.items) {
          kotItemRows++;
          L.push(row([date, time, k.tableId, k.customerName, k.roundNum, sentTo, it.n, it.qty, r2(it.p), r2(it.p * it.qty), k.staff, k.punchedBy, k.isDuplicate ? "YES" : "", k.punchedAt ? dt(k.punchedAt).join(" ") : "Not recorded"]));
        }
      }
      if (kotItemRows === 0) L.push("(no KOTs in this range)");
      L.push("");
      if (reprintCount > 0) L.push(`Note: ${reprintCount} print(s) were excluded from the GST register above — reprints/duplicates (only the final print of each bill counts), NC/comp/ladies/owners bills${ncCrossRefCount > 0 ? ` (incl. ${ncCrossRefCount} print(s) whose guest was settled as NC that night)` : ""}, and ₹0 receipts.`);

      // ── SECTION 4: NC REGISTER ──
      // comp = NC COMP (captain), ladies = NC LADIES (bar), owner = owners bar+captain.
      // billdue is EXCLUDED here — those appear in the GST register (Section 1) because
      // money was actually collected (or is owed under a deferred arrangement).
      L.push("=== 4) NC REGISTER (complimentary / ladies / owners — no GST charged) ===");
      L.push("These bills are excluded from the GST Invoice Register (Section 1). Internal audit trail only.");
      L.push(row(["NC Bill No", "Night", "Date", "Time", "Type", "Customer", "Role",
        "Items Gross (₹)", "Comp Applied (₹)", "Amt Due / Paid (₹)", "Approved By", "Staff", "Items"]));
      const ncRegRows = (ncRows || [])
        .filter((r) => r.kind === "comp" || r.kind === "ladies" || r.kind === "owner")
        .sort((a, b) => {
          const ta = a.createdAt && typeof (a.createdAt as Record<string, unknown>).seconds === "number"
            ? (a.createdAt as { seconds: number }).seconds : 0;
          const tb = b.createdAt && typeof (b.createdAt as Record<string, unknown>).seconds === "number"
            ? (b.createdAt as { seconds: number }).seconds : 0;
          return ta - tb;
        });
      // NC bill number: NC + DDDD (opening-day + next-day) + 3-digit seq.
      // Derived from operationalNight "YYYY-MM-DD": nightId = "2627" for 2026-07-26.
      const getNightId = (ymd: string): string => {
        if (!ymd) return "0000";
        const d = new Date(ymd + "T00:00:00Z");
        const dd = String(d.getUTCDate()).padStart(2, "0");
        const nd = new Date(d.getTime() + 86400_000);
        return `${dd}${String(nd.getUTCDate()).padStart(2, "0")}`;
      };
      let ncSeq = 0;
      for (const r of ncRegRows) {
        ncSeq++;
        const nightId = getNightId(r.operationalNight || "");
        // Prefer the authoritative number stored on the doc (NC2627001 format).
        // Fall back to the on-the-fly generated placeholder for legacy rows that
        // predate the persistent counter (operationalNight day-pair format).
        const ncNum = (r as BillDueDoc & { ncInvoiceNumber?: string | null }).ncInvoiceNumber
          || `NC${nightId}${String(ncSeq).padStart(3, "0")}`;
        const caSec = r.createdAt && typeof (r.createdAt as Record<string, unknown>).seconds === "number"
          ? (r.createdAt as { seconds: number }).seconds : null;
        const caIso = caSec ? new Date(caSec * 1000).toISOString() : "";
        const [ncDate, ncTime] = caIso ? dt(caIso) : ["", ""];
        const kind = r.kind === "comp" ? "NC COMP" : r.kind === "ladies" ? "NC LADIES" : "NC OWNERS";
        const gross = (r.subtotal ?? 0) + (r.serviceCharge ?? 0) + (r.tax ?? 0);
        const compAmt = r.compApplied ?? 0;
        const amtDue = r.finalAmount ?? r.amountDue ?? 0;
        const itemDesc = (r.items || []).map((it) => `${it.n} x${it.qty}`).join("; ");
        L.push(row([ncNum, r.operationalNight || "", ncDate, ncTime, kind,
          r.customerName || "", r.role || "", r2(gross), r2(compAmt), r2(amtDue),
          r.approvedBy || "", r.staff || "", itemDesc]));
      }
      if (ncRegRows.length === 0) L.push("(no NC comp / ladies / owners entries in this range)");
      L.push("");

      // ── SECTION 5: PREPAID RECONCILIATION ──
      // 🆕 2026-07-22 (owner: "amount redeemed 179114 but report says 177395 —
      // I'm tired of this daily difference, give a permanent solution") — the
      // report now BRIDGES the two numbers itself, per cover, every time.
      // "Amount Redeemed" (Door/Sales tile) = PHYSICAL wallet flow
      // Σ(coverActivated − coverBalance). The Prepaid column = wallet money on
      // ACTUAL GST invoices (capped per cover). They differ by design whenever
      // wallet money left a cover without landing on a same-window invoice:
      // open/unbilled spend, table redemptions settled as NC or debited more
      // than billed, cross-night settles. DISPLAY-ONLY — no report number changes.
      L.push("=== 5) PREPAID RECONCILIATION (Amount Redeemed tile vs Prepaid column) ===");
      if (capDiag.fetchError || coverPayByRef.size === 0) {
        // 🆕 FAIL-CLOSED for the bridge: without the cover map the physical
        // side is unknowable — printing A=0 vs a real Prepaid column would be
        // a nonsense (and alarming) negative GAP. Say so honestly instead.
        L.push(capDiag.fetchError
          ? `RECONCILIATION UNAVAILABLE — the cover fetch failed (${capDiag.fetchError}). Re-download when back online; the Prepaid column above is also UNCAPPED for this run.`
          : "RECONCILIATION UNAVAILABLE — no HODENT covers found in this window, nothing to bridge.");
        L.push("");
      } else {
        let physRedeemed = 0, barBudget = 0, tableRedeemedTot = 0;
        for (const info of coverPayByRef.values()) {
          physRedeemed += Math.max(0, info.activated - info.balance);
          barBudget += info.barWalletSpend;
          tableRedeemedTot += info.tableRedeemed;
        }
        let barInvoiced = 0;
        for (const v of fillModeAmts.consumedByRef.values()) barInvoiced += v;
        const prepaidCol = Number(regTot.byMode["Prepaid"]) || 0;
        const tablePrepaidRaw = r2(prepaidCol - barInvoiced);
        // Prepaid on non-cover rows can exceed table redemptions (stamped
        // wallet tenders on bills whose cover doc is missing, cross-night
        // covers outside this window). Clamp the DISPLAY split at 0 and label
        // the residual honestly instead of showing misleading negatives.
        const tablePrepaid = Math.max(0, tablePrepaidRaw);
        const unbilledBar = Math.max(0, r2(barBudget - barInvoiced));
        const tableResidual = r2(tableRedeemedTot - tablePrepaid);
        const gap = r2(physRedeemed - prepaidCol);
        L.push("The Door/Sales 'Amount Redeemed' tile counts PHYSICAL wallet debits (activated − balance). The Prepaid column above counts wallet money on ACTUAL GST invoices in this window. The bridge below explains the difference — it is TIMING/OPERATIONAL, not missing money. Display-only: nothing here changes any GST figure.");
        L.push(row(["A. Amount Redeemed (physical, all covers in window)", r2(physRedeemed)]));
        L.push(row(["B. Prepaid column total (invoiced)", r2(prepaidCol)]));
        L.push(row(["GAP (A − B)", gap]));
        L.push(row(["  of which: bar wallet spend not yet on any invoice (open/unbilled rounds, cross-night)", unbilledBar]));
        L.push(row(["  of which: table redemptions vs table-side invoiced Prepaid (NC-settled tabs, over-debits, unsettled/cross-night tables; negative = cross-window covers)", tableResidual]));
        L.push(row(["  (bar wallet invoiced", r2(barInvoiced), "table-side invoiced Prepaid", tablePrepaid, "table redemptions physical", r2(tableRedeemedTot), ")"]));
        if (tablePrepaidRaw < -1) {
          L.push(row(["  Note: invoiced Prepaid exceeds this window's cover context by", r2(-tablePrepaidRaw), "— usually covers opened outside the window or missing cover docs; not double-counted money."]));
        }
        L.push("");
        L.push("Covers whose bar-wallet spend is NOT fully invoiced in this window (these rupees ARE collected — they sit on the cover, just not on a same-window bar invoice yet):");
        L.push(row(["Cover Ref", "Customer", "Activated", "Balance", "Physical Redeemed", "Redeemed At Tables", "Bar Spend (budget)", "Bar Invoiced (Prepaid)", "Not Invoiced (₹)"]));
        let reconRows = 0;
        const refs = [...coverPayByRef.keys()].sort();
        for (const ref of refs) {
          const info = coverPayByRef.get(ref)!;
          const consumed = fillModeAmts.consumedByRef.get(ref) || 0;
          const leftover = r2(info.barWalletSpend - consumed);
          if (leftover <= 1) continue;
          reconRows++;
          L.push(row([ref, info.name, r2(info.activated), r2(info.balance),
            r2(Math.max(0, info.activated - info.balance)), r2(info.tableRedeemed),
            r2(info.barWalletSpend), r2(consumed), leftover]));
        }
        if (reconRows === 0) L.push("(every cover's bar-wallet spend is fully invoiced in this window)");
        L.push("");
      }

      const blob = new Blob(["\uFEFF" + L.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `HOD_GST_Report_${dlFrom}_to_${dlTo}.csv`;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e: any) {
      await centeredAlert("DOWNLOAD FAILED", "Download failed — couldn't read that date range from the cloud.\n\n" + (e?.message || String(e)), "error", true);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div style={{ color: "#000", fontFamily: "ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
        {!embedded && (
          <Link href="/" style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "#000", textDecoration: "none", fontWeight: 700, border: "2px solid #000", padding: "6px 12px" }}>
            <ArrowLeft size={16} /> Back
          </Link>
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1 style={{ fontSize: 22, fontWeight: 900, color: "#000", margin: 0, textTransform: "uppercase", letterSpacing: "-.5px" }}>
            🔍 Operations Audit
          </h1>
          <div style={{ fontSize: 12, fontWeight: 800, color: "#000", marginTop: 3 }}>
            <span style={{ background: "#FF90E8", color: "#000", padding: "2px 8px", border: "2px solid #000" }}>🌙 TONIGHT · {nightLabel} · since 12 PM</span>
          </div>
        </div>
        <button onClick={load} style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "#F4F4F0", border: "2px solid #000", color: "#000", padding: "8px 14px", cursor: "pointer", fontWeight: 700, boxShadow: "2px 2px 0px #000", fontSize: 13 }}>
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      {/* 📅 ONE date range → Download CSV or Load into list (merged 2026-07-22, owner:
          "remove one of the two date filters so it looks sorted and good") */}
      <div style={{ border: "2px solid #000", background: "#FFF", padding: 12, marginBottom: 16, boxShadow: "3px 3px 0px #000" }}>
        <div style={{ fontSize: 14, fontWeight: 900, marginBottom: 2 }}>📅 Past Bills + KOTs (any dates)</div>
        <div style={{ fontSize: 11.5, fontWeight: 600, color: "#444", marginBottom: 10 }}>
          Every bill &amp; KOT is saved in the cloud forever. Pick the club nights, then either
          <b> ⬇ Download CSV</b> (Excel) or <b>📋 Load Bills</b> (view in the list below, search by bill no / customer / item).
          {extraEvents.length > 0 && <span style={{ marginLeft: 8, color: "#16a34a", fontWeight: 800 }}>✓ {extraEvents.length} past bills loaded</span>}
        </div>
        <div style={{ display: "flex", alignItems: "flex-end", gap: 10, flexWrap: "wrap" }}>
          <label style={{ fontSize: 11, fontWeight: 800 }}>From
            <input type="date" value={dlFrom} max={todayNight} onChange={(e) => setDlFrom(e.target.value)}
              style={{ display: "block", marginTop: 3, border: "2px solid #000", padding: "6px 8px", fontWeight: 700, fontSize: 13, fontFamily: "inherit" }} />
          </label>
          <label style={{ fontSize: 11, fontWeight: 800 }}>To
            <input type="date" value={dlTo} max={todayNight} onChange={(e) => setDlTo(e.target.value)}
              style={{ display: "block", marginTop: 3, border: "2px solid #000", padding: "6px 8px", fontWeight: 700, fontSize: 13, fontFamily: "inherit" }} />
          </label>
          <button onClick={downloadCsv} disabled={downloading}
            style={{ display: "inline-flex", alignItems: "center", gap: 6, background: downloading ? "#999" : "#000", border: "2px solid #000", color: "#fff", padding: "8px 16px", cursor: downloading ? "default" : "pointer", fontWeight: 800, boxShadow: "2px 2px 0px #000", fontSize: 13 }}>
            <Download size={14} /> {downloading ? "Preparing…" : "Download CSV"}
          </button>
          <button onClick={loadPast} disabled={pastLoading}
            style={{ display: "inline-flex", alignItems: "center", gap: 6, background: pastLoading ? "#999" : "#F2C744", border: "2px solid #000", color: "#000", padding: "8px 16px", cursor: pastLoading ? "default" : "pointer", fontWeight: 800, boxShadow: "2px 2px 0px #000", fontSize: 13 }}>
            {pastLoading ? "Loading…" : "📋 Load Bills"}
          </button>
          {extraEvents.length > 0 && (
            <button onClick={() => setExtraEvents([])}
              style={{ padding: "8px 12px", fontSize: 12, fontWeight: 800, cursor: "pointer", background: "#fff", color: "#000", border: "2px solid #000", boxShadow: "2px 2px 0px rgba(0,0,0,.35)" }}>
              ✕ Clear Past
            </button>
          )}
        </div>
      </div>

      {/* 🔍 Search — ref / table / name / phone / staff / item name */}
      <div style={{ display: "flex", gap: 8, marginBottom: 12, alignItems: "center", flexWrap: "wrap" }}>
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="🔍 Search bill no / table / name / phone / staff / item"
          style={{ flex: "1 1 240px", padding: "10px 14px", background: "#fff", border: "2px solid #000", boxShadow: "2px 2px 0px rgba(0,0,0,.35)", color: "#000", fontSize: 13, fontWeight: 600 }}
        />
        {q && (
          <span style={{ fontSize: 12, fontWeight: 800, color: "#000", background: "#F2C744", border: "2px solid #000", padding: "6px 10px", whiteSpace: "nowrap" }}>
            {(filter === "leakage" ? leakFiltered.length : filtered.length)} found
          </span>
        )}
        {q && (
          <button onClick={() => setSearch("")}
            style={{ padding: "8px 12px", fontSize: 12, fontWeight: 800, cursor: "pointer", background: "#fff", color: "#000", border: "2px solid #000", boxShadow: "2px 2px 0px rgba(0,0,0,.35)" }}>
            ✕ Clear
          </button>
        )}
      </div>

      {/* Filter tab bar — five views only (owner 2026-07-22) */}
      <div style={{ display: "flex", gap: 6, marginBottom: 14, flexWrap: "wrap" }}>
        {([
          { id: "kots",       label: `🍳 KOTs (${counts.kots})`,               color: "#fff", bg: BLUE },
          { id: "bills",      label: `🖨 Bills (${counts.bills})`,              color: "#000", bg: "#F2C744" },
          { id: "void-items", label: `❌ Void Items (${counts.voidItems})`,     color: "#fff", bg: RED },
          { id: "void-bills", label: `🚫 Void Bills (${counts.voidBills})`,     color: "#fff", bg: "#991B1B" },
          { id: "duplicates", label: `⚠ Duplicate Bills (${counts.duplicates})`,color: "#000", bg: AMBER },
          { id: "sc",         label: `💰 Service Charges (${counts.sc})`,       color: "#fff", bg: PURPLE },
          { id: "leakage",    label: `🚨 Leakage (${counts.leakage})`,          color: "#fff", bg: "#7F1D1D" },
        ] as Array<{ id: Filter; label: string; color: string; bg: string }>).map((t) => (
          <button key={t.id} onClick={() => setFilter(t.id)}
            style={{
              padding: "8px 14px", fontSize: 12.5, fontWeight: 800, cursor: "pointer",
              background: filter === t.id ? t.bg : "#fff",
              color: filter === t.id ? t.color : "#000",
              border: "2px solid #000",
              boxShadow: filter === t.id ? "3px 3px 0px #000" : "2px 2px 0px rgba(0,0,0,.35)",
              transform: filter === t.id ? "translate(-1px,-1px)" : "none",
            }}>
            {t.label}
          </button>
        ))}
      </div>

      {/* 📊 Summary box — every tab gets count + ₹ for the active window;
          KOTs & Bills additionally get the Food/Liquor/NAB split pills. */}
      <div style={{ border: "2px solid #000", background: "#EFF6FF", padding: 12, marginBottom: 14, boxShadow: "3px 3px 0px #000" }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap", marginBottom: 8 }}>
          <div style={{ fontSize: 14, fontWeight: 900 }}>
            {filter === "kots" ? "🍳 KOT Summary" : filter === "bills" ? "🖨 Bill Summary"
              : filter === "void-items" ? "❌ Void Items Summary" : filter === "void-bills" ? "🚫 Void Bills Summary"
              : filter === "sc" ? "💰 Service Charges Summary"
              : filter === "leakage" ? "🚨 Leakage Summary" : "⚠ Duplicate Bills Summary"}
          </div>
          <div style={{ fontSize: 11, fontWeight: 700, color: "#444" }}>
            {rangeEvents ? `📅 ${rangeLabel}` : "🌙 Tonight (live)"}
            {(filter === "kots" || filter === "bills") && " · duplicate reprints excluded from totals"}
          </div>
        </div>
        {(filter === "kots" || filter === "bills") ? (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
            {([
              { id: "all",    label: "ALL",       main: `${summary.count} ${filter === "kots" ? "KOT" : "Bill"}${summary.count === 1 ? "" : "s"} · ${summary.items} item${summary.items === 1 ? "" : "s"}`, amt: summary.amount,        bg: BLUE,      fg: "#fff" },
              { id: "food",   label: "🍔 FOOD",   main: `${summary.food.items} item${summary.food.items === 1 ? "" : "s"}`,     amt: summary.food.amount,   bg: "#16a34a", fg: "#fff" },
              { id: "liquor", label: "🍸 LIQUOR", main: `${summary.liquor.items} item${summary.liquor.items === 1 ? "" : "s"}`, amt: summary.liquor.amount, bg: PURPLE,    fg: "#fff" },
              { id: "nab",    label: "🥤 NAB",    main: `${summary.nab.items} item${summary.nab.items === 1 ? "" : "s"}`,       amt: summary.nab.amount,    bg: AMBER,     fg: "#000" },
            ] as Array<{ id: typeof kotCat; label: string; main: string; amt: number; bg: string; fg: string }>).map((p) => (
              <button key={p.id} onClick={() => setKotCat(p.id)}
                style={{
                  padding: "8px 14px", cursor: "pointer", border: "2px solid #000", textAlign: "left",
                  background: kotCat === p.id ? p.bg : "#fff", color: kotCat === p.id ? p.fg : "#000",
                  boxShadow: kotCat === p.id ? "3px 3px 0px #000" : "2px 2px 0px rgba(0,0,0,.35)",
                  transform: kotCat === p.id ? "translate(-1px,-1px)" : "none",
                }}>
                <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: .5 }}>{p.label}</div>
                <div style={{ fontSize: 15, fontWeight: 900, fontFamily: "monospace" }}>
                  {p.main} · ₹{Math.round(p.amt).toLocaleString("en-IN")}
                </div>
              </button>
            ))}
            {/* 🆕 2026-07-22 — floor filter (KOTs + Bills) + bill source (Bills) */}
            <div style={{ flexBasis: "100%", display: "flex", gap: 8, flexWrap: "wrap" }}>
              {([
                { id: "all",     label: "🏢 ALL FLOORS" },
                { id: "ground",  label: "🍸 GROUND" },
                { id: "first",   label: "🍽 FIRST" },
                { id: "rooftop", label: "🌙 ROOFTOP" },
              ] as Array<{ id: typeof audFloor; label: string }>).map((p) => (
                <button key={p.id} onClick={() => setAudFloor(p.id)}
                  style={{
                    padding: "6px 12px", cursor: "pointer", border: "2px solid #000",
                    fontSize: 11, fontWeight: 900, letterSpacing: .5,
                    background: audFloor === p.id ? "#000" : "#fff", color: audFloor === p.id ? "#fff" : "#000",
                    boxShadow: audFloor === p.id ? "3px 3px 0px rgba(0,0,0,.35)" : "2px 2px 0px rgba(0,0,0,.35)",
                    transform: audFloor === p.id ? "translate(-1px,-1px)" : "none",
                  }}>
                  {p.label}
                </button>
              ))}
              {filter === "bills" && ([
                { id: "all",    label: "🧾 ALL BILLS" },
                { id: "bar",    label: "🍹 BAR (CASH & CARRY)" },
                { id: "tables", label: "🪑 TABLES" },
              ] as Array<{ id: typeof billSrc; label: string }>).map((p) => (
                <button key={`src-${p.id}`} onClick={() => setBillSrc(p.id)}
                  style={{
                    padding: "6px 12px", cursor: "pointer", border: "2px solid #000",
                    fontSize: 11, fontWeight: 900, letterSpacing: .5,
                    background: billSrc === p.id ? "#0E7490" : "#fff", color: billSrc === p.id ? "#fff" : "#000",
                    boxShadow: billSrc === p.id ? "3px 3px 0px #000" : "2px 2px 0px rgba(0,0,0,.35)",
                    transform: billSrc === p.id ? "translate(-1px,-1px)" : "none",
                  }}>
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
            <div style={{ padding: "8px 14px", border: "2px solid #000", background: filter === "leakage" && leakRows.some((r) => !r.running) ? "#7F1D1D" : "#fff", color: filter === "leakage" && leakRows.some((r) => !r.running) ? "#fff" : "#000" }}>
              <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: .5 }}>
                {filter === "void-items" ? "VOIDED ITEM ENTRIES" : filter === "void-bills" ? "VOIDED BILLS"
                  : filter === "leakage" ? "UNBILLED KOTS" : "DUPLICATE PRINTS"}
              </div>
              <div style={{ fontSize: 15, fontWeight: 900, fontFamily: "monospace" }}>
                {filter === "leakage"
                  ? `${leakRows.filter((r) => !r.running).length} · ₹${Math.round(leakRows.filter((r) => !r.running).reduce((s2, r) => s2 + r.leakAmount, 0)).toLocaleString("en-IN")}`
                  : `${summary.count} · ₹${Math.round(summary.amount).toLocaleString("en-IN")}`}
              </div>
            </div>
            {filter === "leakage" && (
              <div style={{ padding: "8px 14px", border: "2px solid #000", background: AMBER }}>
                <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: .5 }}>⏳ STILL RUNNING</div>
                <div style={{ fontSize: 15, fontWeight: 900, fontFamily: "monospace" }}>
                  {leakRows.filter((r) => r.running).length} · ₹{Math.round(leakRows.filter((r) => r.running).reduce((s2, r) => s2 + r.leakAmount, 0)).toLocaleString("en-IN")}
                </div>
              </div>
            )}
          </div>
        )}
        <div style={{ display: "flex", alignItems: "flex-end", gap: 10, flexWrap: "wrap" }}>
          <label style={{ fontSize: 11, fontWeight: 800 }}>From date
            <input type="date" value={rngFromDate || istDateStr(nightStart)} onChange={(e) => setRngFromDate(e.target.value)}
              style={{ display: "block", marginTop: 3, border: "2px solid #000", padding: "6px 8px", fontWeight: 700, fontSize: 12.5, fontFamily: "inherit" }} />
          </label>
          <label style={{ fontSize: 11, fontWeight: 800 }}>From time (IST)
            <input type="time" value={rngFromTime || istTimeStr(nightStart)} onChange={(e) => setRngFromTime(e.target.value)}
              style={{ display: "block", marginTop: 3, border: "2px solid #000", padding: "6px 8px", fontWeight: 700, fontSize: 12.5, fontFamily: "inherit" }} />
          </label>
          <label style={{ fontSize: 11, fontWeight: 800 }}>To date
            <input type="date" value={rngToDate || istDateStr(Date.now())} onChange={(e) => setRngToDate(e.target.value)}
              style={{ display: "block", marginTop: 3, border: "2px solid #000", padding: "6px 8px", fontWeight: 700, fontSize: 12.5, fontFamily: "inherit" }} />
          </label>
          <label style={{ fontSize: 11, fontWeight: 800 }}>To time (IST)
            <input type="time" value={rngToTime || istTimeStr(Date.now())} onChange={(e) => setRngToTime(e.target.value)}
              style={{ display: "block", marginTop: 3, border: "2px solid #000", padding: "6px 8px", fontWeight: 700, fontSize: 12.5, fontFamily: "inherit" }} />
          </label>
          <button onClick={applyRange} disabled={rangeLoading}
            style={{ display: "inline-flex", alignItems: "center", gap: 6, background: rangeLoading ? "#999" : "#000", border: "2px solid #000", color: "#fff", padding: "8px 16px", cursor: rangeLoading ? "default" : "pointer", fontWeight: 800, boxShadow: "2px 2px 0px #000", fontSize: 13 }}>
            {rangeLoading ? "Loading…" : "Apply"}
          </button>
          {rangeEvents && (
            <button onClick={() => { setRangeEvents(null); setRangeLabel(""); setRngFromDate(""); setRngFromTime(""); setRngToDate(""); setRngToTime(""); }}
              style={{ padding: "8px 12px", fontSize: 12, fontWeight: 800, cursor: "pointer", background: "#fff", color: "#000", border: "2px solid #000", boxShadow: "2px 2px 0px rgba(0,0,0,.35)" }}>
              ✕ Back to Tonight
            </button>
          )}
        </div>
        <div style={{ fontSize: 10.5, fontWeight: 600, color: "#555", marginTop: 8 }}>
          {filter === "kots" || filter === "bills"
            ? "NAB = non-alcoholic drinks + smokes. Category pills count ITEMS (quantities), split exactly per item — Food + Liquor + NAB items and ₹ always add up to the ALL total. KOT amounts are item values (before SC/GST); the bill ALL total is the invoice total. Tap a pill to filter the list below."
            : filter === "leakage"
            ? "Every KOT must be inside a bill (or properly voided). RED rows = the table is gone with no bill covering these items — real leakage. AMBER ⏳ rows = the table is still open right now, so the bill just hasn't been settled yet. NC comp / ladies / owner / BILL DUE settles (ledger-logged) and cover-paid bar rounds count as covered."
            : "The date + time window applies to this tab too — pick any window and tap Apply."}
        </div>
      </div>

      {loading && <div style={{ textAlign: "center", padding: 40, color: "#555", fontWeight: 500 }}>Loading audit log...</div>}
      {error && <div style={{ background: "#FFF0EE", border: "2px solid #EF4444", color: "#EF4444", padding: 14, fontWeight: 600 }}>Error: {error}</div>}

      {/* 🚨 Leakage tab — its own row layout with the full trail per unbilled KOT */}
      {!loading && !error && filter === "leakage" && (
        leakRows.length === 0 ? (
          <div style={{ textAlign: "center", padding: 40, color: "#166534", border: "2px solid #16a34a", background: "#F0FDF4", fontWeight: 800 }}>
            ✅ ALL TALLIED — every KOT in this window is covered by a bill or a void.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {leakFiltered.map((r, i) => (
              <div key={`leak-${i}`} style={{
                border: `2px solid ${r.running ? "#B45309" : "#7F1D1D"}`,
                background: r.running ? "#FFFBEB" : "#FEF2F2",
                boxShadow: "3px 3px 0px #000", padding: "10px 12px",
              }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ fontWeight: 900, fontSize: 14 }}>
                    {r.running ? "⏳ STILL RUNNING" : "🚨 LEAKAGE"} · Table {r.tableId}{r.floor ? ` · ${r.floor}` : ""} · R{r.roundNum}
                  </div>
                  <div style={{ fontWeight: 900, fontFamily: "monospace", fontSize: 16, color: r.running ? "#92400E" : "#B91C1C" }}>
                    ₹{r.leakAmount.toLocaleString("en-IN")}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginTop: 6, fontSize: 12, fontWeight: 700, color: "#333" }}>
                  <span>📅 {new Date(r.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true })}</span>
                  <span>👤 Captain: {r.captain || "—"}</span>
                  <span>🖊 Punched by: {r.punchedBy || "—"}</span>
                  <span>🧾 Bill: {r.billNumber === "NO BILL" ? <b style={{ color: "#B91C1C" }}>NO BILL</b> : r.billNumber}</span>
                  {r.customerName && <span>🙋 {r.customerName}</span>}
                  <span>🌙 Night {r.night}</span>
                </div>
                {/* 🆕 2026-08-02 (owner) — WHAT KIND of leak this is, in plain words. */}
                <div style={{ marginTop: 6, fontSize: 12, fontWeight: 800, color: "#7F1D1D", background: "#FEE2E2", border: "1px solid #FCA5A5", padding: "4px 8px", display: "inline-block" }}>
                  🔎 {r.reason}
                </div>
              </div>
            ))}
          </div>
        )
      )}

      {!loading && !error && filter !== "leakage" && filtered.length === 0 && (
        <div style={{ textAlign: "center", padding: 40, color: "#444", border: "2px dashed #999", fontWeight: 600 }}>
          {q
            ? `No matches for "${search.trim()}" in tonight's log. Try a different ref, table, name, or item — or use 📥 Download Bills + KOTs above for past dates.`
            : "Nothing for tonight yet. Use 📥 Download Bills + KOTs above to pull any past dates."}
        </div>
      )}

      {!loading && !error && filter !== "leakage" && filtered.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {filtered.map((ev, i) => <AuditRow key={`${ev.kind}-${i}`} ev={ev} fmt={fmt} onSelect={setDetail} past={extraEvents.includes(ev)} />)}
        </div>
      )}

      <div style={{ marginTop: 24, fontSize: 11, color: "#777", textAlign: "center" }}>
        Tonight = since 12 PM (noon) IST — the same night window as Door reports, so GST and Door tallies match to the rupee. Bill prints, KOTs, voids & manager-PIN overrides. Append-only — staff cannot delete. Tap a KOT or Bill for its items. Use 📥 Download Bills + KOTs (top) to export any past dates — every row has its date & time, so sort by date in Excel.
      </div>

      {detail && <DetailModal ev={detail} fmt={fmt} onClose={() => setDetail(null)} />}
    </div>
  );
}

/** Tap-to-view detail for a KOT (item list) or Bill (items + full tax breakdown).
 *  Reuses already-fetched data — no extra Firestore reads. */
function DetailModal({ ev, fmt, onClose }: { ev: AuditEvent; fmt: (iso: string) => string; onClose: () => void }) {
  const isBill = ev.kind === "bill";
  const [confirmedTenders, setConfirmedTenders] = useState<Array<{method: string; amount: number}> | null>(null);
  useEffect(() => {
    let cancelled = false;
    setConfirmedTenders(null);
    if (ev.kind === "bill" && ev.row.roundBill && ev.row.tableId && /^(HODENT|HODTIC|WALKIN-)/.test(ev.row.tableId)) {
      loadAuditRounds(ev.row.tableId).then(rounds => {
        const round = matchingBillRound(rounds, ev.at, ev.row.total);
        if (!cancelled) setConfirmedTenders(evidencedWalletTender(round, ev.row.total, ev.tenders || []));
      }).catch(() => { /* Unresolved amount remains explicitly visible below. */ });
    }
    return () => { cancelled = true; };
  }, [ev]);
  const shownTenders = confirmedTenders || (ev.kind === "bill" ? ev.tenders || [] : []);
  const items: HodOrderItem[] = isBill ? ev.row.items : ev.kind === "kot" ? ev.items : [];
  // Bill line items reflect the CURRENT full running tab. If this row is a
  // reprint, or the tab was edited after this print, the items can sum to a
  // different value than this row's SAVED subtotal — show an honest note so the
  // (always-from-saved-log) totals are never silently contradicted.
  const itemsSum = items.reduce((s, it) => s + (it.p || 0) * (it.qty || 0), 0);
  const itemsMismatch = isBill && ev.row.subtotal > 0 && Math.abs(itemsSum - ev.row.subtotal) > 1;
  const billNo = isBill ? (ev.row.invoiceNumber || ev.row.billNumber || "BILL") : "";
  const title = billNo || (ev.kind === "kot" ? `KOT · R${ev.roundNum}` : "DETAILS");
  const sub = isBill ? `${ev.row.ref}${ev.row.customerName ? ` · ${ev.row.customerName}` : ""}`
                     : ev.kind === "kot" ? `${ev.tableId}${ev.customerName ? ` · ${ev.customerName}` : ""}` : "";
  const money = (n: number) => `₹${(Math.round(n * 100) / 100).toLocaleString("en-IN")}`;
  return (
    <div onClick={closeOnBackdrop(onClose)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.5)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: "#fff", border: "3px solid #000", boxShadow: "6px 6px 0px #000", width: "100%", maxWidth: 460, maxHeight: "85vh", overflowY: "auto" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px", borderBottom: "2px solid #000", background: isBill ? "#F2C744" : "#6B9BE8" }}>
          <div style={{ minWidth: 0 }}>
            {isBill && billNo && (
              <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: 1, color: "#555", textTransform: "uppercase", marginBottom: 2 }}>Bill No</div>
            )}
            <div style={{ fontFamily: "monospace", fontSize: isBill ? 20 : 16, fontWeight: 900, color: "#000", letterSpacing: isBill ? 1 : 0 }}>{title}</div>
            <div style={{ fontSize: 12, fontWeight: 700, color: "#000", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{sub}</div>
          </div>
          <button onClick={onClose} style={{ border: "2px solid #000", background: "#fff", fontWeight: 900, fontSize: 16, lineHeight: 1, padding: "4px 10px", cursor: "pointer", boxShadow: "2px 2px 0px #000" }}>✕</button>
        </div>
        <div style={{ padding: 16 }}>
          {items.length === 0 ? (
            <div style={{ textAlign: "center", color: "#555", fontWeight: 600, padding: 20 }}>No item details available for this record.</div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: "left", border: "1px solid #000", padding: "7px 8px", fontWeight: 900, fontSize: 12, background: "#F4F4F0" }}>ITEM</th>
                  <th style={{ textAlign: "center", border: "1px solid #000", padding: "7px 8px", fontWeight: 900, fontSize: 12, background: "#F4F4F0" }}>QTY</th>
                  <th style={{ textAlign: "right", border: "1px solid #000", padding: "7px 8px", fontWeight: 900, fontSize: 12, background: "#F4F4F0" }}>RATE</th>
                  <th style={{ textAlign: "right", border: "1px solid #000", padding: "7px 8px", fontWeight: 900, fontSize: 12, background: "#F4F4F0" }}>AMT</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it, i) => (
                  <tr key={i}>
                    <td style={{ border: "1px solid #000", padding: "7px 8px", fontWeight: 600 }}>
                      {it.n}
                      {it.t === "food" && <span style={{ marginLeft: 5, fontSize: 9, color: "#16a34a", fontWeight: 800 }}>FOOD</span>}
                      {it.alc === true && <span style={{ marginLeft: 5, fontSize: 9, color: "#9333ea", fontWeight: 800 }}>ALC</span>}
                    </td>
                    <td style={{ border: "1px solid #000", padding: "7px 8px", textAlign: "center", fontWeight: 700 }}>{it.qty}</td>
                    <td style={{ border: "1px solid #000", padding: "7px 8px", textAlign: "right" }}>{money(it.p)}</td>
                    <td style={{ border: "1px solid #000", padding: "7px 8px", textAlign: "right", fontWeight: 700 }}>{money(it.p * it.qty)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {isBill && (
            <div style={{ marginTop: 14, borderTop: "2px solid #000", paddingTop: 10, fontSize: 13 }}>
              {ev.row.subtotal > 0 && <BillLine label="Subtotal" value={money(ev.row.subtotal)} />}
              {ev.row.discount > 0 && <BillLine label="Discount" value={`−${money(ev.row.discount)}`} red />}
              {ev.row.serviceCharge > 0 && <BillLine label="Service Charge (10%)" value={money(ev.row.serviceCharge)} />}
              {ev.row.tax > 0 && <BillLine label="GST (5%)" value={money(ev.row.tax)} />}
              <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8, paddingTop: 8, borderTop: "1px dashed #000", fontWeight: 900, fontSize: 16 }}>
                <span>TOTAL</span><span>{money(ev.row.total)}</span>
              </div>
              {/* Payment breakdown — uses per-tender amounts when available (past-loaded
                  bills via getBillKotPrintsByRange), otherwise shows method labels */}
              {(shownTenders.length > 0) ? (
                <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid #e5e7eb" }}>
                  <div style={{ fontSize: 11, color: "#555", fontWeight: 700, marginBottom: 6 }}>PAID VIA</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {shownTenders.map((t, i) => (
                      <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ fontSize: 13, fontWeight: 800, background: "#F2C744", border: "1px solid #000", padding: "3px 10px" }}>
                          {prettyPayMode(t.method) || t.method}
                        </span>
                        <span style={{ fontSize: 14, fontWeight: 900 }}>₹{t.amount.toLocaleString("en-IN")}</span>
                      </div>
                    ))}
                  </div>
                  {Math.abs(ev.row.total - shownTenders.reduce((n, t) => n + t.amount, 0)) > 0.01 && (
                    <div role="alert" style={{ color: "#b91c1c", marginTop: 8, fontWeight: 800 }}>
                      Payment breakdown incomplete: ₹{(ev.row.total - shownTenders.reduce((n, t) => n + t.amount, 0)).toLocaleString("en-IN")} unresolved. This does not establish an unpaid balance.
                    </div>
                  )}
                </div>
              ) : ev.row.paymentMethod ? (
                <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid #e5e7eb", display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 11, color: "#555", fontWeight: 700 }}>PAID VIA</span>
                  <span style={{ fontSize: 13, fontWeight: 900, background: "#F2C744", border: "1px solid #000", padding: "3px 10px" }}>
                    {prettyPayMode(ev.row.paymentMethod) || ev.row.paymentMethod}
                  </span>
                </div>
              ) : !ev.row.prePayment ? (
                <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid #e5e7eb", display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 11, color: "#555", fontWeight: 700 }}>PAYMENT STATUS</span>
                  <span style={{ fontSize: 12, fontWeight: 900, background: "#FEE2E2", color: "#991B1B", border: "1px solid #991B1B", padding: "3px 10px" }}>
                    {ev.row.paymentStatusLabel || "UNSETTLED · PAYMENT NOT RECORDED"}
                  </span>
                </div>
              ) : null}
              {ev.row.subtotal === 0 && (
                <div style={{ marginTop: 8, fontSize: 11, color: "#555", fontStyle: "italic" }}>
                  Tax breakdown was not saved for this older bill — only the printed total is on record.
                </div>
              )}
              {itemsMismatch && (
                <div style={{ marginTop: 8, fontSize: 11, color: "#b45309", fontStyle: "italic" }}>
                  Item lines show the latest tab; this may differ from a reprint or an edited table. The totals above are this bill's saved figures.
                </div>
              )}
            </div>
          )}

          <div style={{ marginTop: 12, fontSize: 11, color: "#555" }}>
            {isBill
              ? `${fmt(ev.row.at)} · printed by ${ev.row.by || "unknown"}${ev.row.captain && ev.row.captain !== ev.row.by ? ` · punched by ${ev.row.captain}` : ""}${ev.row.printIndex > 1 ? ` · reprint #${ev.row.printIndex}` : ""}`
              : ev.kind === "kot" ? `${fmt(ev.at)} · punched by ${ev.punchedBy || ev.staff || "unknown"}${ev.punchedBy && ev.punchedBy !== ev.staff ? ` · sent by ${ev.staff}` : ""} · ${ev.destinations.map((d) => {
                  // 🆕 2026-07-26 — show each printer's claim status + who
                  // claimed it, so "KOT never came out" is diagnosable here.
                  const p = ev.prints?.[d];
                  if (!p) return d;
                  const ok = p.status === "printed" || p.status === "done";
                  return `${d} ${ok ? "✓ printed" : `⚠ ${p.status}${p.attempts ? ` ×${p.attempts}` : ""}`}${p.claimedBy ? ` (${p.claimedBy})` : ""}${p.lastError ? ` — ${p.lastError}` : ""}`;
                }).join(" · ")}` : ""}
          </div>
          {isBill && ev.row.isDuplicate && (ev.row.reprintReason || ev.row.reprintApprovedBy || ev.row.reprintedBy) && (
            <div style={{ marginTop: 6, fontSize: 12, color: RED, fontWeight: 700 }}>
              📝 Reprint reason: {ev.row.reprintReason || "not recorded"}
              {ev.row.reprintApprovedBy && <> · approved by <strong>{ev.row.reprintApprovedBy}</strong></>}
              {ev.row.reprintedBy && <> · reprinted by <strong>{ev.row.reprintedBy}</strong>{ev.row.reprintedAt && <> at {new Date(ev.row.reprintedAt).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</>}</>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function BillLine({ label, value, red }: { label: string; value: string; red?: boolean }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", padding: "3px 0", color: red ? "#EF4444" : "#000" }}>
      <span style={{ color: "#555" }}>{label}</span><span style={{ fontWeight: 700 }}>{value}</span>
    </div>
  );
}

function AuditRow({ ev, fmt, onSelect, past }: { ev: AuditEvent; fmt: (iso: string) => string; onSelect: (ev: AuditEvent) => void; past?: boolean }) {
  if (ev.kind === "bill") {
    const r = ev.row;
    const isDup = r.isDuplicate;
    const accent = isDup ? RED : "#000";
    return (
      <div onClick={() => onSelect(ev)} style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", gap: 12, padding: 14, cursor: "pointer",
        background: isDup ? "#FFF0EE" : past ? "#F0FFF4" : "#fff",
        border: `2px solid ${isDup ? RED : past ? "#16a34a" : "#000"}`,
        boxShadow: isDup ? `3px 3px 0px ${RED}` : past ? "3px 3px 0px #16a34a" : "3px 3px 0px #000" }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minWidth: 52 }}>
          <div style={{ fontSize: 10, color: "#555", fontWeight: 600 }}>#{r.printIndex}</div>
          <div style={{ fontSize: 22 }}>{isDup ? "⚠️" : "🖨"}</div>
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
            <span style={{ fontFamily: "monospace", fontSize: 14, fontWeight: 900, color: accent }}>{r.invoiceNumber || r.billNumber}</span>
            {isDup && <span style={{ background: "#FFF0EE", color: RED, fontSize: 10, fontWeight: 900, padding: "2px 6px", border: `1px solid ${RED}`, letterSpacing: .5 }}>DUPLICATE</span>}
            {/* 🆕 2026-07-25 — customer VIEW copy printed before settle: paper only, no invoice, excluded from GST/Sales. */}
            {r.prePayment && <span style={{ background: "#FFF7E0", color: "#92400E", fontSize: 10, fontWeight: 900, padding: "2px 6px", border: "1px solid #92400E", letterSpacing: .5 }}>PRE-PAYMENT · NOT SETTLED</span>}
            {!r.prePayment && !r.paymentMethod && !(ev.tenders && ev.tenders.length > 0) && (
              <span style={{ background: "#FEE2E2", color: "#991B1B", fontSize: 10, fontWeight: 900, padding: "2px 6px", border: "1px solid #991B1B", letterSpacing: .35 }}>
                {r.paymentStatusLabel || "UNSETTLED · PAYMENT NOT RECORDED"}
              </span>
            )}
            <span style={{ background: r.source === "wallet" ? "#EFF6FF" : "#F5F0FF", color: r.source === "wallet" ? BLUE : PURPLE, fontSize: 10, fontWeight: 800, padding: "2px 6px", textTransform: "uppercase", border: `1px solid ${r.source === "wallet" ? BLUE : PURPLE}` }}>{r.source}</span>
          </div>
          <div style={{ fontSize: 13, color: "#000", fontWeight: 700, marginBottom: 2 }}>
            {r.ref} {r.customerName && `· ${r.customerName}`}
          </div>
          <div style={{ fontSize: 12, color: "#444" }}>
            {fmt(r.at)} · by <strong style={{ color: "#000" }}>{r.by || "unknown"}</strong>
            {/* 🆕 2026-07-22 (owner) — DUPLICATE rows always spell out the captain,
                even when printer === puncher, so reprint accountability is explicit. */}
            {r.captain && (isDup || r.captain !== r.by) && <> · 👤 punched by <strong style={{ color: "#000" }}>{r.captain}</strong></>}
            {r.itemCount > 0 && ` · ${r.itemCount} items`}
          </div>
          {/* 🆕 2026-07-25 (owner) — reprint accountability on the DUPLICATE row:
              reason + approver captured by the reprint popup. Older duplicates
              (before this change) have no reason on record. */}
          {isDup && (r.reprintReason || r.reprintApprovedBy || r.reprintedBy) && (
            <div style={{ fontSize: 12, color: RED, fontWeight: 700, marginTop: 3 }}>
              📝 {r.reprintReason || "no reason recorded"}
              {r.reprintApprovedBy && <> · approved by <strong>{r.reprintApprovedBy}</strong></>}
              {r.reprintedBy && <> · reprinted by <strong>{r.reprintedBy}</strong>{r.reprintedAt && <> at {new Date(r.reprintedAt).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</>}</>}
            </div>
          )}
        </div>
        <div style={{ textAlign: "right", display: "flex", flexDirection: "column", justifyContent: "center" }}>
          <div style={{ fontSize: 18, fontWeight: 900, color: accent }}>₹{r.total.toLocaleString("en-IN")}</div>
        </div>
      </div>
    );
  }
  if (ev.kind === "kot") {
    const accent = ev.isDuplicate ? RED : BLUE;
    return (
      <div onClick={() => onSelect(ev)} style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", gap: 12, padding: 14, cursor: "pointer",
        background: "#F0F6FF",
        border: `2px solid ${ev.isDuplicate ? RED : BLUE}`,
        boxShadow: "3px 3px 0px #000" }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minWidth: 52 }}>
          <div style={{ fontSize: 10, color: "#555", fontWeight: 600 }}>R{ev.roundNum}</div>
          <div style={{ fontSize: 22 }}>{ev.isDuplicate ? "⚠️" : "🍳"}</div>
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
            <span style={{ background: "#EFF6FF", color: BLUE, fontSize: 10, fontWeight: 900, padding: "2px 6px", border: `1px solid ${BLUE}`, letterSpacing: .5 }}>KOT</span>
            {ev.destinations.map((d) => {
              // 🆕 2026-07-26 (owner: "Pritam's KOT never came out at the bar")
              // — colour each destination chip by its print-claim status so a
              // stuck ticket is visible at a glance: ✓ printed (green),
              // ⚠ pending/failed (red + attempts), grey = no status (old rows).
              const p = ev.prints?.[d];
              const printed = p?.status === "printed" || p?.status === "done";
              const stuck = !!p && !printed;
              return (
                <span key={d} style={{
                  background: printed ? "#EBF9F1" : stuck ? "#FFF0EE" : "#F4F4F0",
                  color: printed ? "#1B7B44" : stuck ? RED : "#555",
                  fontSize: 10, fontWeight: 700, padding: "2px 6px",
                  border: `1px solid ${printed ? "#1B7B44" : stuck ? RED : "#ccc"}`,
                }}>
                  {d}{printed ? " ✓" : stuck ? ` ⚠ ${p.status.toUpperCase()}${p.attempts ? ` ×${p.attempts}` : ""}` : ""}
                </span>
              );
            })}
            {ev.isDuplicate && <span style={{ background: "#FFF0EE", color: RED, fontSize: 10, fontWeight: 900, padding: "2px 6px", border: `1px solid ${RED}` }}>REPRINT</span>}
          </div>
          <div style={{ fontSize: 13, color: "#000", fontWeight: 700, marginBottom: 2 }}>
            {ev.tableId} {ev.customerName && `· ${ev.customerName}`}
          </div>
          <div style={{ fontSize: 12, color: "#444" }}>
            {fmt(ev.at)} · by <strong style={{ color: "#000" }}>{ev.punchedBy || ev.staff || "unknown"}</strong> · {ev.itemCount} items
          </div>
        </div>
        <div style={{ textAlign: "right", display: "flex", flexDirection: "column", justifyContent: "center" }}>
          <div style={{ fontSize: 16, fontWeight: 900, color: accent }}>₹{ev.roundTotal.toLocaleString("en-IN")}</div>
        </div>
      </div>
    );
  }
  if (ev.kind === "void") {
    const isBillVoid = ev.voidKind === "bill-void";
    const customerLabel = (ev.customerName || "").trim();
    const phoneLabel = (ev.customerPhone || "").trim();
    return (
      <div style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", gap: 12, padding: 14,
        background: isBillVoid ? "#FFF0EE" : "#FFF5F5",
        border: `2px solid ${RED}`,
        boxShadow: isBillVoid ? `3px 3px 0px ${RED}` : "3px 3px 0px #000" }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minWidth: 52 }}>
          <div style={{ fontSize: 10, color: RED, fontWeight: 700 }}>{isBillVoid ? "BILL" : `R${ev.roundNum}`}</div>
          <div style={{ fontSize: 22 }}>{isBillVoid ? "🚫" : "❌"}</div>
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
            <span style={{ background: "#FFF0EE", color: RED, fontSize: 10, fontWeight: 900, padding: "2px 6px", border: `1px solid ${RED}`, letterSpacing: .5 }}>
              {isBillVoid ? "BILL VOID" : "ITEMS VOID"}
            </span>
            <span style={{ background: "#F4F4F0", color: "#444", fontSize: 10, fontWeight: 700, padding: "2px 6px", border: "1px solid #ccc" }}>{ev.tableId}</span>
            {customerLabel && <span style={{ background: "#FFFBEB", color: "#000", fontSize: 10, fontWeight: 700, padding: "2px 6px", border: "1px solid #F2C744" }}>👤 {customerLabel}</span>}
            {phoneLabel && <span style={{ background: "#F0FFF4", color: "#22c55e", fontSize: 10, fontWeight: 700, padding: "2px 6px", fontFamily: "monospace", border: "1px solid #22c55e" }}>📱 {phoneLabel}</span>}
            {isBillVoid && ev.billPrintCount !== undefined && ev.billPrintCount > 0 && (
              <span style={{ background: "#FFFBEB", color: AMBER, fontSize: 10, fontWeight: 700, padding: "2px 6px", border: `1px solid ${AMBER}` }}>
                Bill #{ev.billPrintCount} printed
              </span>
            )}
          </div>
          <div style={{ fontSize: 13, color: "#000", fontWeight: 700, marginBottom: 2 }}>
            {isBillVoid
              ? `WHOLE BILL VOIDED · ${ev.reason ? ev.reason.toUpperCase() : "—"}`
              : ev.voided.map((v) => `${v.qty}× ${v.n}`).join(", ") || "—"}
          </div>
          {ev.notes && (
            <div style={{ fontSize: 11, color: "#555", fontStyle: "italic", marginBottom: 2 }}>
              📝 {ev.notes}
            </div>
          )}
          <div style={{ fontSize: 12, color: "#444" }}>
            {fmt(ev.at)} · voided by <strong style={{ color: "#000" }}>{ev.by}</strong>
            {!isBillVoid && ev.reason && ` · "${ev.reason}"`}
          </div>
        </div>
        <div style={{ textAlign: "right", display: "flex", flexDirection: "column", justifyContent: "center" }}>
          <div style={{ fontSize: 10, color: "#555", marginBottom: 2, fontWeight: 500 }}>{isBillVoid ? "bill leakage" : "value lost"}</div>
          <div style={{ fontSize: 18, fontWeight: 900, color: RED }}>−₹{ev.valueLost.toLocaleString("en-IN")}</div>
        </div>
      </div>
    );
  }
  if (ev.kind === "silent-edit") {
    const customerLabel = (ev.customerName || "").trim();
    return (
      <div style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", gap: 12, padding: 14,
        background: "#FFFBEB",
        border: `2px solid ${AMBER}`,
        boxShadow: "3px 3px 0px #000" }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minWidth: 52 }}>
          <div style={{ fontSize: 10, color: AMBER, fontWeight: 700 }}>R{ev.roundNum}</div>
          <div style={{ fontSize: 22 }}>🔇</div>
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
            <span style={{ background: "#FFFBEB", color: AMBER, fontSize: 10, fontWeight: 900, padding: "2px 6px", border: `1px solid ${AMBER}`, letterSpacing: .5 }}>
              SILENT PRE-PRINT EDIT
            </span>
            <span style={{ background: "#F4F4F0", color: "#444", fontSize: 10, fontWeight: 700, padding: "2px 6px", border: "1px solid #ccc" }}>{ev.tableId}</span>
            {customerLabel && <span style={{ background: "#FFFBEB", color: "#000", fontSize: 10, fontWeight: 700, padding: "2px 6px", border: "1px solid #F2C744" }}>👤 {customerLabel}</span>}
          </div>
          <div style={{ fontSize: 13, color: "#000", fontWeight: 700, marginBottom: 2 }}>
            Removed before print: {ev.removed.map((v) => `${v.qty}× ${v.n}`).join(", ") || "—"}
          </div>
          <div style={{ fontSize: 12, color: "#444" }}>
            {fmt(ev.at)} · by <strong style={{ color: "#000" }}>{ev.by}</strong> · no manager PIN required (pre-print)
          </div>
        </div>
        <div style={{ textAlign: "right", display: "flex", flexDirection: "column", justifyContent: "center" }}>
          <div style={{ fontSize: 10, color: "#555", marginBottom: 2, fontWeight: 500 }}>silently dropped</div>
          <div style={{ fontSize: 16, fontWeight: 900, color: AMBER }}>−₹{ev.valueRemoved.toLocaleString("en-IN")}</div>
        </div>
      </div>
    );
  }
  // override — 🆕 2026-07-22 (owner: SC audit tab) full context: SC kinds show
  // ₹ before→after, bill number, customer, captain, latest-round puncher.
  const labelMap: Record<string, string> = {
    "high-discount": "HIGH DISCOUNT",
    "sc-waiver": "SC WAIVED / REDUCED (AT SETTLE)",
    "walkin-discount": "WALK-IN DISCOUNT",
    "sc-toggle-off": "SC TOGGLED OFF",
    "sc-toggle-on": "SC TOGGLED BACK ON",
    "sc-reduce": "SC REDUCED 10% → 5%",
    "sc-restore": "SC RESTORED TO 10%",
  };
  const ov = ev as Extract<AuditEvent, { kind: "override" }>;
  const isScKind = ov.overrideKind.startsWith("sc");
  const scGivenUp = Math.max(0, (ov.valueBefore || 0) - (ov.valueAfter || 0));
  return (
    <div style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", gap: 12, padding: 14,
      background: "#F9F0FF",
      border: `2px solid ${PURPLE}`,
      boxShadow: "3px 3px 0px #000" }}>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minWidth: 52 }}>
        <div style={{ fontSize: 22 }}>{isScKind ? "💰" : "🔒"}</div>
      </div>
      <div style={{ minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
          <span style={{ background: "#F9F0FF", color: PURPLE, fontSize: 10, fontWeight: 900, padding: "2px 6px", border: `1px solid ${PURPLE}`, letterSpacing: .5 }}>
            {labelMap[ov.overrideKind] || ov.overrideKind.toUpperCase()}
          </span>
          <span style={{ background: "#F4F4F0", color: "#444", fontSize: 10, fontWeight: 700, padding: "2px 6px", border: "1px solid #ccc" }}>{ov.tableId}</span>
          {ov.billNumber && <span style={{ fontFamily: "monospace", background: "#fff", color: "#000", fontSize: 10, fontWeight: 900, padding: "2px 6px", border: "1px solid #000" }}>🧾 {ov.billNumber}</span>}
          {ov.customerName && <span style={{ background: "#FFFBEB", color: "#000", fontSize: 10, fontWeight: 700, padding: "2px 6px", border: "1px solid #F2C744" }}>👤 {ov.customerName}</span>}
        </div>
        <div style={{ fontSize: 13, color: "#000", fontWeight: 700, marginBottom: 2 }}>
          {isScKind
            ? <>SC ₹{(ov.valueBefore || 0).toLocaleString("en-IN")} → ₹{(ov.valueAfter || 0).toLocaleString("en-IN")}{(ov.tabTotal || 0) > 0 && <> · tab ₹{(ov.tabTotal || 0).toLocaleString("en-IN")}</>}</>
            : <>{ov.valueBefore || ov.valueBefore === 0 ? `${ov.valueBefore} → ${ov.valueAfter}` : `→ ${ov.valueAfter}`}%</>}
          {ov.reason && ` · "${ov.reason}"`}
        </div>
        <div style={{ fontSize: 12, color: "#444" }}>
          {fmt(ev.at)} · by <strong style={{ color: "#000" }}>{ov.by}</strong>
          {ov.captainName && ov.captainName !== ov.by && <> · captain <strong style={{ color: "#000" }}>{ov.captainName}</strong></>}
          {ov.punchedBy && ov.punchedBy !== ov.by && ov.punchedBy !== ov.captainName && <> · 👤 punched by <strong style={{ color: "#000" }}>{ov.punchedBy}</strong></>}
        </div>
      </div>
      {isScKind && (
        <div style={{ textAlign: "right", display: "flex", flexDirection: "column", justifyContent: "center" }}>
          {/* 🆕 2026-08-02 — a waived bill produces TWO rows by design: the live
              toggle log (moment SC was switched off) + the settle-time waiver
              (the authoritative ₹, after any discount). Only the settle row is
              added to the tab total — label the toggle row so it reads as a
              trail entry, not a second charge. */}
          <div style={{ fontSize: 10, color: "#555", marginBottom: 2, fontWeight: 500 }}>
            {ov.overrideKind === "sc-waiver" ? "SC given up" : "at toggle · not in total"}
          </div>
          <div style={{ fontSize: 16, fontWeight: 900, color: ov.overrideKind !== "sc-waiver" ? "#888" : scGivenUp > 0 ? RED : "#16a34a" }}>
            {scGivenUp > 0 ? `−₹${scGivenUp.toLocaleString("en-IN")}` : "₹0"}
          </div>
        </div>
      )}
    </div>
  );
}

/** 🆕 2026-07-22 — void events (items-void + bill-void) for ANY past window.
 *  Voids live inside tableReservations.voidLog, keyed by operational night
 *  `date`. We query the night keys covering the window (chunked ×10 for the
 *  Firestore `in` limit) and let the caller trim by exact timestamp. */
async function fetchVoidEventsByRange(startMs: number, endMs: number): Promise<AuditEvent[]> {
  const dates: string[] = [];
  // A night key's events can start the calendar day before (noon boundary) —
  // walk one extra day on each side so edge events aren't missed.
  for (let ms = startMs - 86_400_000; ms <= endMs + 86_400_000; ms += 86_400_000) {
    dates.push(new Date(ms + 5.5 * 3600_000).toISOString().split("T")[0]);
  }
  const uniq = Array.from(new Set(dates));
  const out: AuditEvent[] = [];
  // 🆕 2026-07-25 (owner: "past-night voids show 0") — a RELEASED table is
  // ARCHIVED to `tableHistory` (full copy, voidLog included) and the live
  // tableReservations doc goes away. Past-night voids therefore live in
  // tableHistory, not tableReservations — read BOTH (same as Agents Report),
  // dedupe below in case a doc is momentarily in both during release.
  const seenVoidKeys = new Set<string>();
  const seenOvKeys = new Set<string>();
  for (const colName of ["tableReservations", "tableHistory"]) {
  for (let i = 0; i < uniq.length; i += 10) {
    const qy = query(collection(db, colName), where("date", "in", uniq.slice(i, i + 10)));
    const snap = await getDocs(qy);
    snap.forEach((d) => {
      const data = d.data() as Record<string, unknown>;
      const tableId = String(data.tableId || "");
      const docCustomer = String(data.customerName || "");
      const docPhone = String((data as any).phone || "");
      const voidLog = Array.isArray(data.voidLog) ? data.voidLog as Array<Record<string, unknown>> : [];
      for (const v of voidLog) {
        const vk = `${v.at}|${v.tableId || tableId}|${v.valueLost ?? v.billTotal}|${v.kind}`;
        if (seenVoidKeys.has(vk)) continue;
        seenVoidKeys.add(vk);
        out.push({
          kind: "void",
          at: String(v.at || new Date().toISOString()),
          tableId: String(v.tableId || tableId), by: String(v.by || "unknown"),
          roundNum: Number(v.roundNum) || 0,
          voided: Array.isArray(v.voided) ? (v.voided as Array<{ n: string; qty: number; p: number }>) : [],
          valueLost: Number(v.valueLost ?? v.billTotal) || 0,
          reason: v.reason ? String(v.reason) : undefined,
          voidKind: String(v.kind || "items-void") as "bill-void" | "items-void",
          customerName: String(v.customerName || docCustomer),
          customerPhone: String(v.customerPhone || docPhone),
          notes: v.notes ? String(v.notes) : undefined,
          billPrintCount: v.billPrintCount !== undefined ? Number(v.billPrintCount) : undefined,
        });
      }
      // 🆕 2026-07-22 (owner: SC audit tab) — the custom range fetch also maps
      // discountOverrideLog so the Service Charges tab works for ANY past
      // window, enriched with the doc's bill/customer/captain/puncher context.
      const ovLog = Array.isArray(data.discountOverrideLog) ? data.discountOverrideLog as Array<Record<string, unknown>> : [];
      const rounds = Array.isArray((data as any).tabRounds) ? (data as any).tabRounds as Array<Record<string, unknown>> : [];
      const lastPunchedBy = rounds.length ? String(rounds[rounds.length - 1].placedBy || "") : "";
      const docBillNo = String((data as any).invoiceNumber || (data as any).billNumber || "");
      const docCaptain = String((data as any).captainName || "");
      for (const o of ovLog) {
        const ok = `${o.at}|${tableId}|${o.kind}|${o.valueAfter}`;
        if (seenOvKeys.has(ok)) continue;
        seenOvKeys.add(ok);
        out.push({
          kind: "override",
          at: String(o.at || new Date().toISOString()),
          tableId, by: String(o.by || "unknown"),
          overrideKind: String(o.kind || "unknown"),
          valueBefore: Number(o.valueBefore) || 0,
          valueAfter: Number(o.valueAfter) || 0,
          reason: String(o.reason || ""),
          customerName: docCustomer, billNumber: docBillNo,
          tabTotal: Number(o.tabTotal) || 0,
          captainName: docCaptain, punchedBy: lastPunchedBy,
        });
      }
    });
  }
  }
  return out;
}

async function fetchRecentReservationAuditEvents(): Promise<AuditEvent[]> {
  const out: AuditEvent[] = [];
  const dates: string[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(); d.setDate(d.getDate() - i);
    dates.push(d.toISOString().split("T")[0]);
  }
  // ⚠️ 2026-07-25 — releasing a table ARCHIVES the doc (voidLog included) to
  // `tableHistory` and wipes the live tableReservations doc. A table that is
  // voided and then released tonight would vanish from the live Audit pills
  // unless we read BOTH collections (same fix as fetchVoidEventsByRange).
  // Dedupe because a doc can transiently exist in both.
  const seenVoidKeys = new Set<string>();
  const seenSeKeys = new Set<string>();
  const seenOvKeys = new Set<string>();
  for (const colName of ["tableReservations", "tableHistory"]) {
  const q = query(
    collection(db, colName),
    where("date", "in", dates.slice(0, 10)),
  );
  const snap = await getDocs(q);
  snap.forEach((d) => {
    const data = d.data() as Record<string, unknown>;
    const tableId = String(data.tableId || "");
    const docCustomer = String(data.customerName || "");
    const docPhone = String((data as any).phone || "");
    const voidLog = Array.isArray(data.voidLog) ? data.voidLog as Array<Record<string, unknown>> : [];
    for (const v of voidLog) {
      const dollars = Number(v.valueLost ?? v.billTotal) || 0;
      const vk = String(v.kind || "items-void") as "bill-void" | "items-void";
      const vkKey = `${v.at}|${String(v.tableId || tableId)}|${dollars}|${vk}`;
      if (seenVoidKeys.has(vkKey)) continue;
      seenVoidKeys.add(vkKey);
      out.push({
        kind: "void",
        at: String(v.at || new Date().toISOString()),
        tableId: String(v.tableId || tableId), by: String(v.by || "unknown"),
        roundNum: Number(v.roundNum) || 0,
        voided: Array.isArray(v.voided) ? (v.voided as Array<{ n: string; qty: number; p: number }>) : [],
        valueLost: dollars,
        reason: v.reason ? String(v.reason) : undefined,
        voidKind: vk,
        customerName: String(v.customerName || docCustomer),
        customerPhone: String(v.customerPhone || docPhone),
        notes: v.notes ? String(v.notes) : undefined,
        billPrintCount: v.billPrintCount !== undefined ? Number(v.billPrintCount) : undefined,
      });
    }
    const seLog = Array.isArray(data.silentEditLog) ? data.silentEditLog as Array<Record<string, unknown>> : [];
    for (const s of seLog) {
      const sk = `${s.at}|${String(s.tableId || tableId)}|${Number(s.valueRemoved) || 0}`;
      if (seenSeKeys.has(sk)) continue;
      seenSeKeys.add(sk);
      out.push({
        kind: "silent-edit",
        at: String(s.at || new Date().toISOString()),
        tableId: String(s.tableId || tableId), by: String(s.by || "unknown"),
        roundNum: Number(s.roundNum) || 0,
        removed: Array.isArray(s.removed) ? (s.removed as Array<{ n: string; qty: number; p: number }>) : [],
        valueRemoved: Number(s.valueRemoved) || 0,
        customerName: String(s.customerName || docCustomer),
      });
    }
    const ovLog = Array.isArray(data.discountOverrideLog) ? data.discountOverrideLog as Array<Record<string, unknown>> : [];
    // 🆕 2026-07-22 (owner: SC audit tab) — enrich override rows with the doc's
    // bill number / customer / captain / latest-round puncher so the Service
    // Charges tab shows the full picture on every row.
    const rounds = Array.isArray((data as any).tabRounds) ? (data as any).tabRounds as Array<Record<string, unknown>> : [];
    const lastPunchedBy = rounds.length ? String(rounds[rounds.length - 1].placedBy || "") : "";
    const docBillNo = String((data as any).invoiceNumber || (data as any).billNumber || "");
    const docCaptain = String((data as any).captainName || "");
    for (const o of ovLog) {
      const ok = `${o.at}|${tableId}|${o.kind}|${o.valueAfter}`;
      if (seenOvKeys.has(ok)) continue;
      seenOvKeys.add(ok);
      out.push({
        kind: "override",
        at: String(o.at || new Date().toISOString()),
        tableId, by: String(o.by || "unknown"),
        overrideKind: String(o.kind || "unknown"),
        valueBefore: Number(o.valueBefore) || 0,
        valueAfter: Number(o.valueAfter) || 0,
        reason: String(o.reason || ""),
        customerName: docCustomer, billNumber: docBillNo,
        tabTotal: Number(o.tabTotal) || 0,
        captainName: docCaptain, punchedBy: lastPunchedBy,
      });
    }
  });
  }
  return out;
}
