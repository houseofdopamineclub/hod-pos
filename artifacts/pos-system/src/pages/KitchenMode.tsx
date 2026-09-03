// 🍳 KITCHEN DISPLAY SYSTEM (KDS) — 2026-05-21 (Khushi-requested)
//
// Full-screen kitchen tablet view. Shows grouped pending food items with
// BUMP buttons. When chef bumps, captain/bar tablets light up GREEN within
// 1 second so they walk once and serve hot.
//
// FAIL-OPEN: paper KOTs still print regardless. If this screen / Firestore
// dies, kitchen works the old way from paper. Zero regression.
//
// Designed for a wall-mounted 10"+ tablet near the pass. Chunky touch
// targets, big fonts, color-coded age so urgent orders SCREAM.

import { useEffect, useState, useMemo, useRef } from "react";
import { Link } from "wouter";
import { useStaff } from "@/lib/staff-context";
import {
  subscribeToActiveKDSItems,
  bumpKDSItem,
  bumpKDSGroup,
  printRunnerKOT,
  KDS_PENDING_CAP,
  getRunnerKOTPrintStatus,
  getTabletFloor,
  fetchBumpedKDSItemsTonight,
  recallKDSItem,
  type HodKDSItem,
} from "@/lib/firestore-hod";
import { centeredAlert, centeredConfirm, centeredPinPrompt } from "@/lib/centered-ui";
import { checkManagerPin } from "@/lib/manager-pin";
import { getManagerDiscountOtp, verifyManagerDiscountOtp, clearManagerDiscountOtp } from "@/lib/manager-otp";

// 🆕 2026-07-02 (Khushi — BAR KDS) — the KDS screen now serves FOUR stations:
// both kitchens AND both bars. A bar tablet opens this same screen and taps
// its own station chip (choice remembered per tablet). Captain punches a
// drink for a GROUND table → it appears on the GF BAR station; FIRST floor
// (and rooftop — RT has no bar) → FF BAR. Same routing as the paper KOT.
type KdsStation = "main" | "rt" | "gf_bar" | "ff_bar";
const STATION_META: Record<KdsStation, { chip: string; title: string; badge: string }> = {
  main:   { chip: "🍳 MAIN",    title: "🍳 HOD KITCHEN",     badge: "MAIN KITCHEN" },
  rt:     { chip: "🍕 ROOFTOP", title: "🍕 ROOFTOP KITCHEN", badge: "ROOFTOP" },
  gf_bar: { chip: "🍸 GF BAR",  title: "🍸 GROUND FLOOR BAR", badge: "GF BAR" },
  ff_bar: { chip: "🍸 FF BAR",  title: "🍸 FIRST FLOOR BAR",  badge: "FF BAR" },
};
const STATION_KEY = "hod_kds_station";

// 🔐 PIN prompt for kitchen tablet — chef enters 4-digit PIN to access the
// screen. Uses the shared staff context (same one captain/bar/admin use)
// so seeded chefs (PIN 7001 / 7002) and any manager/admin work out-of-box.
// 🛟 Fallback: if Firestore staff list is empty AND fallback list also
// missing (rare), the staff context surfaces the error; chef can refresh.
function KitchenLogin() {
  const { login, allStaff } = useStaff();
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);

  const tryLogin = () => {
    setError("");
    if (pin.length < 4) { setError("PIN must be 4 digits"); return; }
    const ok = login(pin);
    if (!ok) { setError("Wrong PIN — try again"); setPin(""); inputRef.current?.focus(); }
  };

  return (
    <div style={{ minHeight: "100vh", background: "#F4F4F0", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, position: "relative" }}>
      {/* 🚪 2026-05-26 (Khushi) — BACK button on KITCHEN LOGIN too so chef
          tablet isn't trapped if opened by mistake. Mirrors StaffLogin. */}
      <Link href="/"
        style={{ position: "absolute", top: 16, left: 16, padding: "10px 14px", borderRadius: 6, background: "#FF90E8", border: "2px solid #000", color: "#000", fontWeight: 800, fontSize: 13, textDecoration: "none", letterSpacing: 0.5, cursor: "pointer", zIndex: 10 }}>
        ← BACK
      </Link>
      <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 8, padding: "36px 32px", width: "100%", maxWidth: 380, textAlign: "center" }}>
        <div style={{ fontSize: 48, marginBottom: 12 }}>🍳</div>
        <div style={{ fontSize: 26, fontWeight: 900, color: "#000", marginBottom: 6, letterSpacing: 1 }}>KITCHEN LOGIN</div>
        <div style={{ fontSize: 13, color: "#6B6B6B", marginBottom: 24 }}>HOD — House of Dopamine</div>
        <input
          ref={inputRef}
          type="password"
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={6}
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
          onKeyDown={(e) => e.key === "Enter" && tryLogin()}
          placeholder="ENTER 4-DIGIT PIN"
          style={{ width: "100%", padding: "16px 18px", borderRadius: 6, background: "#fff", border: "2px solid #000", color: "#000", fontSize: 22, textAlign: "center", letterSpacing: 8, outline: "none", marginBottom: 14, boxSizing: "border-box" }}
        />
        {error && <div style={{ fontSize: 14, color: "#FF5733", fontWeight: 700, marginBottom: 12 }}>{error}</div>}
        <button
          onClick={tryLogin}
          style={{ width: "100%", padding: 16, borderRadius: 6, background: "#FF90E8", border: "2px solid #000", color: "#000", fontSize: 18, fontWeight: 900, letterSpacing: 1, cursor: "pointer" }}
        >ENTER KITCHEN</button>
        <div style={{ fontSize: 11, color: "#6B6B6B", marginTop: 16 }}>
          {allStaff.length === 0 ? "⏳ Loading staff list…" : "🛟 Default chef PINs: 7001 · 7002"}
        </div>
      </div>
    </div>
  );
}

function ageMinutes(it: HodKDSItem): number {
  const t = (it.firedAt as any)?.toDate?.()?.getTime?.() || Date.now();
  return Math.max(0, Math.floor((Date.now() - t) / 60000));
}

function ageColors(mins: number): { bg: string; border: string; pulse: boolean; label: string } {
  if (mins < 5) return { bg: "#ECF7F5", border: "#23A094", pulse: false, label: "🟢 FRESH" };
  if (mins < 10) return { bg: "#FEF9E7", border: "#F2C744", pulse: false, label: "🟡 NOTICE" };
  if (mins < 15) return { bg: "#FFF0EC", border: "#FF5733", pulse: true, label: "🔴 URGENT" };
  return { bg: "#FFD9D0", border: "#FF5733", pulse: true, label: "🚨 LATE" };
}

interface GroupedCard {
  itemKey: string;
  itemName: string;
  totalQty: number;
  oldestMins: number;
  perTable: Array<{
    id: string;
    tableLabel: string;
    floorLabel: string;
    customerName: string;
    qty: number;
    mins: number;
    roundNum: number;
    note: string;
  }>;
  allIds: string[];
}

// 🆕 2026-07-02 — TABLE KOTS card: everything one table is waiting on.
interface TableCard {
  key: string;
  tableLabel: string;
  floorLabel: string;
  customerName: string;
  captain: string;
  totalQty: number;
  oldestMins: number;
  rows: Array<{
    id: string;
    itemName: string;
    qty: number;
    mins: number;
    roundNum: number;
    note: string;
  }>;
  allIds: string[];
}

export default function KitchenMode() {
  const { currentStaff, hasRole, logout } = useStaff();
  const [items, setItems] = useState<HodKDSItem[]>([]);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [, setTick] = useState(0);
  // 🆕 2026-07-02 (Khushi — 2nd kitchen on ROOFTOP) — which kitchen's queue
  // this screen shows. Defaults from the tablet's floor binding (rooftop
  // tablet → ROOFTOP), but the chef can flip via the header switch (e.g. one
  // shared screen, or a mis-set floor). Legacy rows without `station` = MAIN.
  const [station, setStationState] = useState<KdsStation>(() => {
    // 🆕 2026-07-02 (BAR KDS) — last-picked station is remembered per tablet
    // (a bar tablet stays on its bar). Falls back to the tablet's floor
    // binding (rooftop → ROOFTOP kitchen), then MAIN. Fail-open.
    try {
      const saved = localStorage.getItem(STATION_KEY);
      if (saved === "main" || saved === "rt" || saved === "gf_bar" || saved === "ff_bar") return saved;
    } catch { /* fail-open */ }
    return getTabletFloor() === "rooftop" ? "rt" : "main";
  });
  const setStation = (s: KdsStation) => {
    setStationState(s);
    try { localStorage.setItem(STATION_KEY, s); } catch { /* fail-open */ }
  };
  // 🆕 2026-07-03 (Khushi) — per-staff KDS station access (Boss → Staff):
  // "kitchen" staff see ONLY the MAIN + ROOFTOP chips, "bar" staff see ONLY
  // the GF/FF BAR chips. Unset or admin/manager = all 4 (fail-open — nobody
  // is ever locked out of every screen). Display-only chip gating; routing,
  // bumping and printing are untouched.
  const kdsAccess = hasRole("admin", "manager") ? undefined : (currentStaff as any)?.kdsAccess;
  const allowedStations: KdsStation[] =
    kdsAccess === "kitchen" ? ["main", "rt"]
    : kdsAccess === "bar" ? ["gf_bar", "ff_bar"]
    : ["main", "rt", "gf_bar", "ff_bar"];
  // If the tablet's remembered chip isn't allowed for THIS person, snap to
  // their first allowed station (don't persist — the tablet is shared and the
  // next person may have wider access).
  useEffect(() => {
    if (!allowedStations.includes(station)) setStationState(allowedStations[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kdsAccess, station]);
  // 🆕 2026-07-02 (Khushi) — GROUP KOTS vs TABLE KOTS sub-tabs. Same live
  // rows, display-only regrouping (zero new reads/writes). Chef's last pick
  // is remembered per tablet. Works identically on every station.
  // 🆕 2026-07-02 (Khushi) — third sub-tab ✅ BUMPED: tonight's bumped items
  // across ALL stations, fetched ON OPEN (one-shot, no listener).
  const [viewMode, setViewMode] = useState<"group" | "table" | "bumped">(() => {
    try {
      const v = localStorage.getItem("hod_kds_view");
      return v === "table" ? "table" : "group"; // bumped never persists — always land on live queue
    } catch {
      return "group";
    }
  });
  const pickView = (v: "group" | "table" | "bumped") => {
    setViewMode(v);
    try {
      if (v !== "bumped") localStorage.setItem("hod_kds_view", v);
    } catch { /* fail-open */ }
  };
  // ✅ BUMPED tab data — one-shot fetch when the tab opens + manual refresh.
  const [bumpedRows, setBumpedRows] = useState<HodKDSItem[]>([]);
  const [bumpedLoading, setBumpedLoading] = useState(false);
  const [bumpedLoadedAt, setBumpedLoadedAt] = useState<Date | null>(null);
  const loadBumped = async () => {
    if (bumpedLoading) return;
    setBumpedLoading(true);
    try {
      const rows = await fetchBumpedKDSItemsTonight();
      setBumpedRows(rows);
      setBumpedLoadedAt(new Date());
    } finally {
      setBumpedLoading(false);
    }
  };
  useEffect(() => {
    if (viewMode === "bumped") void loadBumped();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode]);
  // 🆕 2026-07-02 (Khushi — "runner chit worked for a few items then STOPPED")
  // — on-screen diagnostic when a runner chit's paper never comes out. One-shot
  // getDoc probe ~12s after each bump (fail-open: probe error = no banner).
  // Shows the print-agent's own stamps (claimed-by PC, last error) so the floor
  // can tell APART: (a) write failed, (b) no PC claimed it (agent down / dest
  // missing from every config.json), (c) the WRONG PC claimed it (e.g. rooftop
  // PC owning "kitchen"), (d) claimed but printer errored.
  const [runnerAlert, setRunnerAlert] = useState<string | null>(null);

  // Re-render every 30s so age colors update without new Firestore writes.
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const unsub = subscribeToActiveKDSItems(setItems);
    return () => unsub();
  }, []);

  const grouped: GroupedCard[] = useMemo(() => {
    const map = new Map<string, GroupedCard>();
    for (const it of items) {
      if (!it.id) continue;
      // 🆕 2026-07-02 — station filter: rooftop screen shows ONLY rooftop
      // dishes; main screen shows everything else (incl. legacy rows).
      if ((it.station || "main") !== station) continue;
      const key = it.itemKey || it.itemName;
      const mins = ageMinutes(it);
      let g = map.get(key);
      if (!g) {
        g = {
          itemKey: key,
          itemName: it.itemName,
          totalQty: 0,
          oldestMins: 0,
          perTable: [],
          allIds: [],
        };
        map.set(key, g);
      }
      g.totalQty += it.qty || 1;
      g.oldestMins = Math.max(g.oldestMins, mins);
      g.allIds.push(it.id);
      g.perTable.push({
        id: it.id,
        tableLabel: it.tableLabel || "—",
        floorLabel: it.floorLabel || "",
        customerName: it.customerName || "",
        qty: it.qty || 1,
        mins,
        roundNum: it.roundNum || 1,
        note: it.note || "",
      });
    }
    // Sort cards by oldest first (FIFO fairness)
    return Array.from(map.values()).sort((a, b) => b.oldestMins - a.oldestMins);
  }, [items, station]);

  // 🆕 2026-07-02 (Khushi) — TABLE KOTS view: same station-filtered rows,
  // regrouped ONE CARD PER TABLE so the chef sees everything a table is
  // waiting on. Display-only (no new reads/writes; bump paths identical).
  const tableCards: TableCard[] = useMemo(() => {
    const map = new Map<string, TableCard>();
    for (const it of items) {
      if (!it.id) continue;
      if ((it.station || "main") !== station) continue;
      const tableLabel = it.tableLabel || "—";
      const floorLabel = it.floorLabel || "";
      const key = `${tableLabel}|${floorLabel}`;
      const mins = ageMinutes(it);
      let t = map.get(key);
      if (!t) {
        t = {
          key,
          tableLabel,
          floorLabel,
          customerName: "",
          captain: "",
          totalQty: 0,
          oldestMins: 0,
          rows: [],
          allIds: [],
        };
        map.set(key, t);
      }
      if (!t.customerName && it.customerName) t.customerName = it.customerName;
      if (!t.captain && it.staff) t.captain = it.staff;
      t.totalQty += it.qty || 1;
      t.oldestMins = Math.max(t.oldestMins, mins);
      t.allIds.push(it.id);
      t.rows.push({
        id: it.id,
        itemName: it.itemName,
        qty: it.qty || 1,
        mins,
        roundNum: it.roundNum || 1,
        note: it.note || "",
      });
    }
    for (const t of map.values()) {
      // Oldest dish first inside the card (cook order), then by name for ties.
      t.rows.sort((a, b) => b.mins - a.mins || a.itemName.localeCompare(b.itemName));
    }
    return Array.from(map.values()).sort((a, b) => b.oldestMins - a.oldestMins);
  }, [items, station]);

  // 🆕 2026-07-02 (Khushi) — RUNNER KOT: after a bump succeeds, best-effort
  // print a runner chit at the kitchen pass (item + table + captain + chef +
  // time). Fail-open: paper failure never blocks the bump.
  const fireRunnerKOT = (rows: HodKDSItem[], chef: string) => {
    // One chit PER TABLE (BUMP ALL can span tables — a runner carries per table).
    // 🆕 2026-07-02 — station in the key too, so a mixed bump never merges
    // rooftop + main rows onto one chit (each kitchen prints its own).
    const byTable = new Map<string, HodKDSItem[]>();
    for (const r of rows) {
      const key = `${r.tableLabel || "—"}|${r.floorLabel || ""}|${r.station || "main"}`;
      const arr = byTable.get(key) || [];
      arr.push(r);
      byTable.set(key, arr);
    }
    for (const arr of byTable.values()) {
      const first = arr[0];
      // Original punch time = KDS firedAt (Firestore Timestamp → ISO); best-effort.
      let punchedAt: string | undefined;
      try { punchedAt = first.firedAt?.toDate?.()?.toISOString?.() || undefined; } catch { /* skip */ }
      // 🆕 2026-07-02 (BAR KDS) — runner chit prints at the station that MADE
      // it: kitchens → kitchen printers, bars → that bar's own printer (dest
      // strings match the print-server config exactly: gf_bar / ff_bar).
      const st = (first.station || "main") as KdsStation;
      const dest = st === "rt" ? "rt_kitchen" : st === "gf_bar" ? "gf_bar" : st === "ff_bar" ? "ff_bar" : "kitchen";
      const tableLabel = first.tableLabel || "—";
      printRunnerKOT({
        tableLabel,
        floorLabel: first.floorLabel || "",
        customerName: first.customerName || "",
        captain: first.staff || "-",
        chef,
        punchedAt,
        roundNum: first.roundNum,
        items: arr.map((r) => ({ n: r.itemName, qty: r.qty || 1, note: r.note || "" })),
        // 🆕 2026-07-02 — runner chit prints at the kitchen that COOKED it.
        dest,
      }).then((docId) => {
        // 🆕 2026-07-02 — verify the chit actually PRINTED. One probe per chit,
        // 12s grace (print-agent poll + spooler headroom). No listener, 1 read.
        if (!docId) {
          setRunnerAlert(`⚠️ RUNNER CHIT for TABLE ${tableLabel} DID NOT QUEUE (write failed) — carry by hand. Bump is saved.`);
          return;
        }
        setTimeout(async () => {
          const st = await getRunnerKOTPrintStatus(docId, dest);
          if (!st || st.printed) return; // printed or probe failed → stay quiet
          const who = st.printedBy || st.claimedBy;
          const detail =
            st.status === "pending"
              ? `NO print PC picked it up — check the "${dest}" printer PC's agent is running`
              : `picked up by ${who || "a PC"} but not printed${st.lastError ? ` (${st.lastError})` : ""}`;
          setRunnerAlert(`⚠️ RUNNER CHIT for TABLE ${tableLabel} has NOT printed after 12s — ${detail}. Carry by hand; bump is saved.`);
        }, 12000);
      }).catch(() => {});
    }
  };

  const handleBump = async (id: string) => {
    if (!currentStaff) return;
    setBusyIds((p) => new Set(p).add(id));
    try {
      await bumpKDSItem(id, currentStaff.name);
      const row = items.find((it) => it.id === id);
      if (row) fireRunnerKOT([row], currentStaff.name);
    } catch (e) {
      console.error("[KDS] bump failed", e);
      await centeredAlert("BUMP FAILED", "❌ BUMP FAILED — TRY AGAIN. (Paper KOT still works.)", "error", true);
    } finally {
      setBusyIds((p) => {
        const n = new Set(p);
        n.delete(id);
        return n;
      });
    }
  };

  const handleBumpAll = async (ids: string[]) => {
    if (!currentStaff) return;
    setBusyIds((p) => {
      const n = new Set(p);
      ids.forEach((id) => n.add(id));
      return n;
    });
    try {
      const res = await bumpKDSGroup(ids, currentStaff.name);
      if (res.fail > 0) {
        await centeredAlert("PARTIAL BUMP", `⚠ BUMPED ${res.ok}, FAILED ${res.fail}. RETRY FAILED ONES INDIVIDUALLY.`, "error", true);
      }
      // Runner chit(s) ONLY for rows that actually bumped; grouped one-per-table.
      const okSet = new Set(res.okIds);
      const rows = items.filter((it) => it.id && okSet.has(it.id));
      if (rows.length > 0) fireRunnerKOT(rows, currentStaff.name);
    } finally {
      setBusyIds((p) => {
        const n = new Set(p);
        ids.forEach((id) => n.delete(id));
        return n;
      });
    }
  };

  // 🆕 2026-08-02 (owner) — the bar isn't actually using the BAR KDS screens
  // yet, so drink rows pile up un-bumped for hours. CLEAR ALL (bar stations
  // only) bumps every pending row on the station in one go — gated by the
  // manager WhatsApp OTP (manager PIN as the silent network-fail fallback,
  // same pattern as captain discounts). NO runner chits: this is backlog
  // housekeeping, not "ready to serve".
  const [clearingAll, setClearingAll] = useState(false);
  const handleClearAllBar = async () => {
    if (!currentStaff || clearingAll) return;
    const pending = items.filter((it) => it.id && ((it.station || "main") as KdsStation) === station);
    if (pending.length === 0) return;
    const totalQty = pending.reduce((s, it) => s + (it.qty || 1), 0);
    if (!(await centeredConfirm(
      "CLEAR ALL — " + STATION_META[station].badge,
      `Bump ALL ${totalQty} pending item(s) on this bar screen?\n\nNo runner chits will print — this only clears the backlog. Needs manager approval.`,
      "Continue", "Cancel", true,
    ))) return;
    // Mint/reuse a manager OTP (WhatsApp). Fail-open to the manager PIN.
    const otpCtx = { by: currentStaff.name, tableId: `BARKDS-${station}` };
    const otp = await getManagerDiscountOtp(otpCtx);
    const entered = await centeredPinPrompt(
      otp.ok && otp.sentTo > 0
        ? `CLEAR ALL ×${totalQty} on ${STATION_META[station].badge}\n\nEnter the 6-digit WhatsApp code sent to the manager (or the Manager PIN).`
        : `CLEAR ALL ×${totalQty} on ${STATION_META[station].badge}\n\nEnter the Manager PIN.`,
      true,
      async (code: string) => {
        const c = (code || "").trim();
        if (!c) return false;
        if (otp.ok && otp.otpId && c.length === 6 && (await verifyManagerDiscountOtp(otp.otpId, c))) {
          clearManagerDiscountOtp(otpCtx);
          return true;
        }
        return checkManagerPin(c);
      },
    );
    if (entered === null) return; // cancelled
    setClearingAll(true);
    try {
      const ids = pending.map((it) => it.id!) as string[];
      const res = await bumpKDSGroup(ids, `${currentStaff.name} · CLEAR ALL`);
      if (res.fail > 0) {
        await centeredAlert("PARTIAL CLEAR", `⚠ CLEARED ${res.ok}, FAILED ${res.fail}. Tap CLEAR ALL again for the rest.`, "error", true);
      }
    } finally {
      setClearingAll(false);
    }
  };

  // Not logged in → show PIN prompt. Logged in but wrong role → access screen.
  if (!currentStaff) return <KitchenLogin />;
  // 🆕 2026-07-02 (BAR KDS) — bartenders can open the KDS too (they run the
  // GF/FF BAR station screens); chef/manager/admin unchanged.
  // 🆕 2026-07-03 — cashier added: bar/cashier staff run the bar KDS too.
  if (!hasRole("chef", "bartender", "cashier", "manager", "admin")) {
    return (
      <div style={{ minHeight: "100vh", background: "#F4F4F0", color: "#000", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, textAlign: "center" }}>
        <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 8, padding: "36px 32px", maxWidth: 440 }}>
          <div style={{ fontSize: 48, marginBottom: 16 }}>🍳</div>
          <div style={{ fontSize: 28, fontWeight: 900, marginBottom: 8, letterSpacing: 1 }}>KITCHEN ACCESS ONLY</div>
          <div style={{ color: "#6B6B6B" }}>Logged in as <b style={{ color: "#000" }}>{currentStaff.name}</b> ({currentStaff.role}). Need CHEF / MANAGER / ADMIN PIN.</div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ minHeight: "100vh", background: "#F4F4F0", color: "#000", padding: 12 }}>
      {/* 🆕 2026-07-02 — runner-chit-didn't-print diagnostic banner (dismissible) */}
      {runnerAlert && (
        <div style={{
          display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
          background: "#FEF9E7", border: "2px solid #B8860B", borderRadius: 8,
          padding: "12px 16px", marginBottom: 12, fontWeight: 800, fontSize: 15, color: "#000",
        }}>
          <div>{runnerAlert}</div>
          <button onClick={() => setRunnerAlert(null)}
            style={{ background: "#000", color: "#fff", border: "2px solid #000", borderRadius: 6, padding: "8px 14px", fontWeight: 900, fontSize: 13, cursor: "pointer", flexShrink: 0 }}
          >OK</button>
        </div>
      )}
      {/* Header */}
      <div style={{
        display: "flex", justifyContent: "space-between", alignItems: "center",
        padding: "12px 16px", marginBottom: 12,
        background: "#fff", border: "2px solid #000", borderRadius: 8,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          {/* 🚪 Back to main login (Khushi requested 2026-05-21). Logs the chef
              out of the staff context AND navigates home so the next person
              must re-enter a PIN. Fallback: if logout fails, the Link href
              still navigates away. */}
          <Link
            href="/"
            onClick={() => { try { logout(); } catch {} }}
            style={{ background: "#FF90E8", border: "2px solid #000", borderRadius: 6, padding: "10px 14px", color: "#000", fontWeight: 800, fontSize: 13, textDecoration: "none", letterSpacing: 0.5, cursor: "pointer" }}
          >← BACK</Link>
          <div>
            <div style={{ fontSize: 28, fontWeight: 900, color: "#000", letterSpacing: 2 }}>
              {STATION_META[station].title}
            </div>
            <div style={{ fontSize: 12, color: "#6B6B6B" }}>
              {currentStaff?.name?.toUpperCase()} · {new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
            </div>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          {/* 🆕 2026-08-02 (owner) — bar screens aren't in live use yet; CLEAR
              ALL empties the pending backlog (manager OTP/PIN gated). Bar
              stations only, and only when something is pending. */}
          {(station === "gf_bar" || station === "ff_bar") &&
            items.some((it) => ((it.station || "main") as KdsStation) === station) && (
            <button onClick={() => void handleClearAllBar()} disabled={clearingAll}
              style={{
                background: clearingAll ? "#6B6B6B" : "#DC341E", color: "#fff",
                border: "2px solid #000", borderRadius: 8, padding: "12px 16px",
                fontWeight: 900, fontSize: 13, letterSpacing: 0.5, cursor: clearingAll ? "default" : "pointer", whiteSpace: "nowrap",
              }}>
              {clearingAll ? "CLEARING…" : "🔐 CLEAR ALL"}
            </button>
          )}
          {/* 🆕 2026-07-02 — station switch: both kitchens + both bars. Big
              chunky chips (shared tablet). Selection is view-only: bumping
              stays per-row. Choice persists per tablet. */}
          <div style={{ display: "flex", border: "2px solid #000", borderRadius: 8, overflow: "hidden", flexWrap: "wrap" }}>
            {allowedStations.map((s) => (
              <button key={s} onClick={() => setStation(s)}
                style={{
                  padding: "12px 14px", fontWeight: 900, fontSize: 13, letterSpacing: 0.5,
                  border: "none", cursor: "pointer", whiteSpace: "nowrap",
                  background: station === s ? "#000" : "#fff",
                  color: station === s ? "#fff" : "#000",
                }}>
                {STATION_META[s].chip}
              </button>
            ))}
          </div>
          <div style={{ textAlign: "right" }}>
            {/* 🆕 2026-07-03 — BUMPED counter is station-scoped (matches the view). */}
            <div style={{ fontSize: 42, fontWeight: 900, color: (viewMode === "bumped" ? bumpedRows.filter((r) => ((r.station || "main") as KdsStation) === station).length : viewMode === "table" ? tableCards.length : grouped.length) > 0 ? "#23A094" : "#6B6B6B" }}>
              {viewMode === "bumped" ? bumpedRows.filter((r) => ((r.station || "main") as KdsStation) === station).reduce((s, r) => s + (r.qty || 1), 0) : viewMode === "table" ? tableCards.length : grouped.length}
            </div>
            <div style={{ fontSize: 10, color: "#6B6B6B", letterSpacing: 1 }}>
              {viewMode === "bumped" ? "BUMPED TONIGHT" : viewMode === "table" ? "ACTIVE TABLES" : "ACTIVE DISHES"}
            </div>
          </div>
        </div>
      </div>

      {/* 🔴 2026-07-03 — near-cap early warning (live incident: new tickets
          silently stop appearing once un-bumped rows saturate the query cap).
          Counts ALL stations (the cap is global, the view filter is not). */}
      {items.length >= KDS_PENDING_CAP * 0.8 && (
        <div style={{ background: "#DC341E", border: "2px solid #000", borderRadius: 8, padding: "12px 16px", marginBottom: 12, color: "#fff", fontWeight: 900, fontSize: 15, letterSpacing: 0.5 }}>
          ⚠️ QUEUE ALMOST FULL — {items.length} un-bumped tickets (max {KDS_PENDING_CAP}). BUMP finished dishes NOW on every station or NEW tickets will stop appearing!
        </div>
      )}

      {/* 🆕 2026-07-02 (Khushi) — GROUP KOTS / TABLE KOTS sub-tabs. Same data,
          two ways to read it. Big chunky chips for greasy kitchen fingers. */}
      <div style={{ display: "flex", gap: 0, marginBottom: 12, border: "2px solid #000", borderRadius: 8, overflow: "hidden", background: "#fff" }}>
        {([
          { v: "group" as const, label: "🍲 GROUP KOTS", sub: "BY DISH" },
          { v: "table" as const, label: "🪧 TABLE KOTS", sub: "BY TABLE" },
          { v: "bumped" as const, label: "✅ BUMPED", sub: "TONIGHT · THIS STATION" },
        ]).map((t) => (
          <button
            key={t.v}
            onClick={() => pickView(t.v)}
            style={{
              flex: 1, padding: "14px 8px", border: "none", cursor: "pointer",
              background: viewMode === t.v ? "#23A094" : "#fff",
              color: viewMode === t.v ? "#fff" : "#000",
              fontWeight: 900, fontSize: 17, letterSpacing: 1, lineHeight: 1.2,
            }}
          >
            {t.label}
            <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: 2, opacity: 0.85 }}>{t.sub}</div>
          </button>
        ))}
      </div>

      {/* Empty state (live views read the same rows → same emptiness) */}
      {viewMode !== "bumped" && grouped.length === 0 && (
        <div style={{
          padding: 48, textAlign: "center", background: "#fff",
          border: "2px dashed #000", borderRadius: 8, marginTop: 40,
        }}>
          <div style={{ fontSize: 64, marginBottom: 16 }}>🍽</div>
          <div style={{ fontSize: 22, color: "#000", fontWeight: 800, letterSpacing: 1 }}>
            ALL CLEAR — NO PENDING ORDERS
          </div>
          <div style={{ fontSize: 13, color: "#6B6B6B", marginTop: 8 }}>
            New KOTs will appear here automatically.
          </div>
        </div>
      )}

      {/* Grid of grouped cards (GROUP KOTS view) */}
      {viewMode === "group" && (
      <div style={{
        display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))",
        gap: 12,
      }}>
        {grouped.map((g) => {
          const c = ageColors(g.oldestMins);
          const busy = g.allIds.every((id) => busyIds.has(id));
          return (
            <div
              key={g.itemKey}
              style={{
                background: c.bg, border: `3px solid ${c.border}`, borderRadius: 12, padding: 14,
                animation: c.pulse ? "hodKdsUrgent 1.2s ease-in-out infinite" : "none",
              }}
            >
              {/* Title row */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 10 }}>
                <div>
                  <div style={{ fontSize: 22, fontWeight: 900, letterSpacing: 0.5, lineHeight: 1.1 }}>
                    {g.itemName.toUpperCase()}
                  </div>
                  <div style={{ fontSize: 36, fontWeight: 900, color: c.border, lineHeight: 1, marginTop: 4 }}>
                    × {g.totalQty}
                  </div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div style={{ fontSize: 11, color: c.border, fontWeight: 800, letterSpacing: 1 }}>{c.label}</div>
                  <div style={{ fontSize: 24, fontWeight: 900, color: "#000" }}>{g.oldestMins}m</div>
                </div>
              </div>

              {/* Per-table breakdown */}
              <div style={{ marginBottom: 10, fontSize: 13 }}>
                {g.perTable.map((p) => (
                  <div
                    key={p.id}
                    style={{
                      display: "flex", justifyContent: "space-between", alignItems: "center",
                      padding: "6px 8px", marginBottom: 4,
                      background: "#fff", border: "1.5px solid #000", borderRadius: 6,
                    }}
                  >
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        {/* 🪧 Table = the ONE thing the runner needs — big, boxed, hard
                            shadow so it reads across the kitchen. Updates live on reassign. */}
                        <span
                          style={{
                            display: "inline-block", padding: "3px 12px", borderRadius: 6,
                            border: "2px solid #000", background: "#FF90E8", color: "#000",
                            fontSize: 22, fontWeight: 900, lineHeight: 1.15,
                            boxShadow: "2px 2px 0 #000", letterSpacing: 0.5,
                          }}
                        >
                          {p.tableLabel}
                        </span>
                        <span style={{ fontSize: 13, fontWeight: 800, color: "#000" }}>
                          {p.floorLabel ? p.floorLabel.split(" ")[0] : ""}{p.roundNum > 1 ? ` · R${p.roundNum}` : ""}
                        </span>
                      </div>
                      {p.customerName && (
                        // 🪧 2026-06-26 (Khushi) — guest name is what the runner
                        // calls out, so make it BIG + BOLD + black; the ×qty·mins
                        // stay small and muted beside it.
                        <div style={{ marginTop: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          <span style={{ fontSize: 17, fontWeight: 900, color: "#000" }}>{p.customerName}</span>
                          <span style={{ fontSize: 12, fontWeight: 700, color: "#6B6B6B" }}> · ×{p.qty} · {p.mins}m</span>
                        </div>
                      )}
                      {/* 🆕 2026-06-29 (Khushi / kitchen team) — captain's note for
                          this item, loud yellow so the chef can't miss it. */}
                      {p.note && (
                        <div style={{
                          marginTop: 4, padding: "4px 8px", background: "#FFE066",
                          border: "2px solid #000", borderRadius: 6, fontSize: 14,
                          fontWeight: 800, color: "#000", lineHeight: 1.25,
                          boxShadow: "2px 2px 0 #000",
                        }}>
                          📝 {p.note}
                        </div>
                      )}
                    </div>
                    <button
                      onClick={() => handleBump(p.id)}
                      disabled={busyIds.has(p.id)}
                      style={{
                        padding: "8px 14px", borderRadius: 6, border: "2px solid #000",
                        background: busyIds.has(p.id) ? "#B0B0B0" : "#23A094",
                        color: "#fff", fontSize: 13, fontWeight: 800, cursor: "pointer",
                        marginLeft: 8, minWidth: 70,
                      }}
                    >
                      {busyIds.has(p.id) ? "..." : "✓ BUMP"}
                    </button>
                  </div>
                ))}
              </div>

              {/* Bump all */}
              {g.perTable.length > 1 && (
                <button
                  onClick={() => handleBumpAll(g.allIds)}
                  disabled={busy}
                  style={{
                    width: "100%", padding: "14px", borderRadius: 6, border: "2px solid #000",
                    background: busy ? "#B0B0B0" : "#23A094",
                    color: "#fff", fontSize: 16, fontWeight: 900, letterSpacing: 1, cursor: "pointer",
                  }}
                >
                  {busy ? "BUMPING..." : `✓ BUMP ALL × ${g.totalQty}`}
                </button>
              )}
            </div>
          );
        })}
      </div>
      )}

      {/* 🆕 2026-07-02 — TABLE KOTS view: one card per table, every pending
          dish inside. Same bump/runner paths; display-only regrouping. */}
      {viewMode === "table" && (
      <div style={{
        display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))",
        gap: 12,
      }}>
        {tableCards.map((t) => {
          const c = ageColors(t.oldestMins);
          const busy = t.allIds.every((id) => busyIds.has(id));
          return (
            <div
              key={t.key}
              style={{
                background: c.bg, border: `3px solid ${c.border}`, borderRadius: 12, padding: 14,
                animation: c.pulse ? "hodKdsUrgent 1.2s ease-in-out infinite" : "none",
              }}
            >
              {/* Table header */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 10 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <span
                    style={{
                      display: "inline-block", padding: "5px 16px", borderRadius: 8,
                      border: "2px solid #000", background: "#FF90E8", color: "#000",
                      fontSize: 30, fontWeight: 900, lineHeight: 1.1,
                      boxShadow: "3px 3px 0 #000", letterSpacing: 0.5,
                    }}
                  >
                    {t.tableLabel}
                  </span>
                  <div style={{ marginTop: 6, fontSize: 13, fontWeight: 800, color: "#000", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {t.floorLabel ? t.floorLabel.split(" ")[0] : ""}
                    {t.customerName ? ` · ${t.customerName}` : ""}
                    {t.captain ? ` · 👨‍✈️ ${t.captain}` : ""}
                  </div>
                </div>
                <div style={{ textAlign: "right", flexShrink: 0, marginLeft: 8 }}>
                  <div style={{ fontSize: 11, color: c.border, fontWeight: 800, letterSpacing: 1 }}>{c.label}</div>
                  <div style={{ fontSize: 24, fontWeight: 900, color: "#000" }}>{t.oldestMins}m</div>
                  <div style={{ fontSize: 12, fontWeight: 800, color: "#6B6B6B" }}>× {t.totalQty} ITEMS</div>
                </div>
              </div>

              {/* Dishes for this table */}
              <div style={{ marginBottom: 10, fontSize: 13 }}>
                {t.rows.map((r) => (
                  <div
                    key={r.id}
                    style={{
                      display: "flex", justifyContent: "space-between", alignItems: "center",
                      padding: "6px 8px", marginBottom: 4,
                      background: "#fff", border: "1.5px solid #000", borderRadius: 6,
                    }}
                  >
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 17, fontWeight: 900, color: "#000", lineHeight: 1.2 }}>
                        {r.itemName.toUpperCase()}
                        <span style={{ fontSize: 15, fontWeight: 900, color: "#FF5733" }}> ×{r.qty}</span>
                      </div>
                      <div style={{ fontSize: 12, fontWeight: 700, color: "#6B6B6B" }}>
                        {r.mins}m{r.roundNum > 1 ? ` · R${r.roundNum}` : ""}
                      </div>
                      {r.note && (
                        <div style={{
                          marginTop: 4, padding: "4px 8px", background: "#FFE066",
                          border: "2px solid #000", borderRadius: 6, fontSize: 14,
                          fontWeight: 800, color: "#000", lineHeight: 1.25,
                          boxShadow: "2px 2px 0 #000",
                        }}>
                          📝 {r.note}
                        </div>
                      )}
                    </div>
                    <button
                      onClick={() => handleBump(r.id)}
                      disabled={busyIds.has(r.id)}
                      style={{
                        padding: "8px 14px", borderRadius: 6, border: "2px solid #000",
                        background: busyIds.has(r.id) ? "#B0B0B0" : "#23A094",
                        color: "#fff", fontSize: 13, fontWeight: 800, cursor: "pointer",
                        marginLeft: 8, minWidth: 70,
                      }}
                    >
                      {busyIds.has(r.id) ? "..." : "✓ BUMP"}
                    </button>
                  </div>
                ))}
              </div>

              {/* Whole table ready → one runner chit for this table */}
              {t.rows.length > 1 && (
                <button
                  onClick={() => handleBumpAll(t.allIds)}
                  disabled={busy}
                  style={{
                    width: "100%", padding: "14px", borderRadius: 6, border: "2px solid #000",
                    background: busy ? "#B0B0B0" : "#23A094",
                    color: "#fff", fontSize: 16, fontWeight: 900, letterSpacing: 1, cursor: "pointer",
                  }}
                >
                  {busy ? "BUMPING..." : `✓ TABLE READY — BUMP ALL × ${t.totalQty}`}
                </button>
              )}
            </div>
          );
        })}
      </div>
      )}

      {/* 🆕 2026-07-02 (Khushi) — ✅ BUMPED view: tonight's bumped output.
          One-shot fetch on open + manual refresh — display-only, zero
          listeners, zero writes. 2026-07-03: scoped to the ACTIVE station. */}
      {viewMode === "bumped" && (() => {
        // 🆕 2026-07-03 (Khushi) — BUMPED follows the ACTIVE STATION CHIP: the
        // rooftop screen shows only rooftop's bumped output, GF bar only its
        // own, etc. (showing all stations everywhere read as "the item routed
        // to BOTH kitchens"). Fetch stays one-shot all-stations; filter is
        // display-only so switching chips is instant with zero extra reads.
        const stationRows = bumpedRows.filter((r) => ((r.station || "main") as KdsStation) === station);
        // Totals per dish (this station only; display-only regrouping).
        const totals = new Map<string, { name: string; station: KdsStation; qty: number }>();
        for (const r of stationRows) {
          const st = (r.station || "main") as KdsStation;
          const key = `${r.itemKey || r.itemName}|${st}`;
          const t = totals.get(key) || { name: r.itemName, station: st, qty: 0 };
          t.qty += r.qty || 1;
          totals.set(key, t);
        }
        const totalCards = Array.from(totals.values()).sort((a, b) => b.qty - a.qty);
        const stBadge = (st: KdsStation) => (
          <span style={{
            display: "inline-block", padding: "2px 8px", borderRadius: 6,
            border: "2px solid #000", fontSize: 11, fontWeight: 900, letterSpacing: 0.5,
            background: st === "gf_bar" || st === "ff_bar" ? "#B5E5FB" : st === "rt" ? "#FFE066" : "#ECF7F5",
            color: "#000",
          }}>{STATION_META[st].badge}</span>
        );
        const fmtT = (ts: any): string => {
          try { return ts?.toDate?.()?.toLocaleTimeString?.("en-IN", { hour: "2-digit", minute: "2-digit" }) || ""; } catch { return ""; }
        };
        return (
          <div>
            {/* Refresh bar */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, background: "#fff", border: "2px solid #000", borderRadius: 8, padding: "10px 14px" }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: "#000" }}>
                ✅ BUMPED TONIGHT — {STATION_META[station].title}
                {bumpedLoadedAt && <span style={{ color: "#6B6B6B", fontWeight: 700 }}> · as of {bumpedLoadedAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}</span>}
              </div>
              <button onClick={() => void loadBumped()} disabled={bumpedLoading}
                style={{ padding: "10px 16px", borderRadius: 6, border: "2px solid #000", background: bumpedLoading ? "#B0B0B0" : "#FF90E8", color: "#000", fontWeight: 900, fontSize: 13, cursor: "pointer", letterSpacing: 0.5 }}>
                {bumpedLoading ? "LOADING…" : "🔄 REFRESH"}
              </button>
            </div>

            {stationRows.length === 0 && !bumpedLoading && (
              <div style={{ padding: 48, textAlign: "center", background: "#fff", border: "2px dashed #000", borderRadius: 8 }}>
                <div style={{ fontSize: 64, marginBottom: 16 }}>✅</div>
                <div style={{ fontSize: 22, color: "#000", fontWeight: 800, letterSpacing: 1 }}>NOTHING BUMPED YET TONIGHT</div>
              </div>
            )}

            {/* Totals per dish per station */}
            {totalCards.length > 0 && (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 10, marginBottom: 14 }}>
                {totalCards.map((t) => (
                  <div key={`${t.name}|${t.station}`} style={{ background: "#fff", border: "2px solid #000", borderRadius: 10, padding: 12 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                      <div style={{ fontSize: 16, fontWeight: 900, color: "#000", lineHeight: 1.15 }}>{t.name.toUpperCase()}</div>
                      <div style={{ fontSize: 26, fontWeight: 900, color: "#23A094", lineHeight: 1, flexShrink: 0 }}>×{t.qty}</div>
                    </div>
                    <div style={{ marginTop: 6 }}>{stBadge(t.station)}</div>
                  </div>
                ))}
              </div>
            )}

            {/* Chronological log — newest bumped first */}
            {stationRows.length > 0 && (
              <div style={{ background: "#fff", border: "2px solid #000", borderRadius: 10, overflow: "hidden" }}>
                {stationRows.map((r) => (
                  <div key={r.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 12px", borderBottom: "1.5px solid #E5E5E0" }}>
                    <span style={{ fontSize: 13, fontWeight: 900, color: "#000", minWidth: 62 }}>{fmtT(r.readyAt)}</span>
                    <span style={{ flex: 1, minWidth: 0, fontSize: 15, fontWeight: 800, color: "#000", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {r.itemName.toUpperCase()} <span style={{ color: "#FF5733", fontWeight: 900 }}>×{r.qty || 1}</span>
                    </span>
                    <span style={{ display: "inline-block", padding: "2px 10px", borderRadius: 6, border: "2px solid #000", background: "#FF90E8", fontSize: 13, fontWeight: 900, color: "#000", flexShrink: 0 }}>
                      {r.tableLabel || "—"}
                    </span>
                    {/* 🆕 2026-08-04 (owner) — PREPARATION TIME: fired → bumped, so the
                        chef sees how long each dish took. ≤15 min green, 15–20 amber,
                        >20 red. Missing/garbled stamps (legacy rows, clock skew → negative)
                        show a grey "—" instead of a wrong number. */}
                    {(() => {
                      let mins: number | null = null;
                      try {
                        const f = r.firedAt?.toDate?.()?.getTime?.();
                        const b = r.readyAt?.toDate?.()?.getTime?.();
                        if (f && b && b >= f) mins = Math.round((b - f) / 60000);
                      } catch { /* keep null */ }
                      const bg = mins == null ? "#E5E5E0" : mins <= 15 ? "#23A094" : mins <= 20 ? "#FFC900" : "#FF5733";
                      const fg = mins == null ? "#6B6B6B" : mins <= 15 ? "#fff" : "#000";
                      return (
                        <span title="Preparation time (fired → bumped)" style={{ display: "inline-block", minWidth: 64, textAlign: "center", padding: "2px 8px", borderRadius: 6, border: "2px solid #000", background: bg, color: fg, fontSize: 12, fontWeight: 900, flexShrink: 0 }}>
                          {mins == null ? "—" : `⏱ ${mins}m`}
                        </span>
                      );
                    })()}
                    {stBadge((r.station || "main") as KdsStation)}
                    {r.readyBy && <span style={{ fontSize: 11, fontWeight: 700, color: "#6B6B6B", flexShrink: 0 }}>✓ {r.readyBy}</span>}
                    {/* 🆕 2026-07-03 (Khushi — "bump once, we can't get back") — ↩ UNBUMP
                        sends the dish BACK to the live queue (status→pending, ready/picked-up
                        stamps cleared). Optimistic removal here; the live queue listener picks
                        it up instantly. recallKDSItem is fail-open — if the write ever fails,
                        🔄 REFRESH shows the row again (nothing is lost). */}
                    <button
                      onClick={() => {
                        if (!r.id) return;
                        void recallKDSItem(r.id);
                        setBumpedRows((prev) => prev.filter((x) => x.id !== r.id));
                      }}
                      style={{ padding: "6px 12px", borderRadius: 6, border: "2px solid #000", background: "#FFC900", color: "#000", fontSize: 12, fontWeight: 900, cursor: "pointer", letterSpacing: 0.5, flexShrink: 0 }}>
                      ↩ UNBUMP
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {/* Footer hint */}
      {viewMode !== "bumped" && grouped.length > 0 && (
        <div style={{ marginTop: 16, padding: 10, textAlign: "center", fontSize: 11, color: "#6B6B6B" }}>
          🛟 PAPER KOTS STILL PRINT — IF THIS SCREEN FREEZES, WORK FROM THE PAPER RAIL.
        </div>
      )}
    </div>
  );
}
