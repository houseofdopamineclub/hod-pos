import { Switch, Route, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { StaffProvider, useStaff } from "@/lib/staff-context";
import { IdleLockOverlay } from "@/components/SessionOverlays";
import { centeredAlert } from "@/lib/centered-ui";
import LoginPage from "@/pages/LoginPage";
// 🆕 2026-05-27 v3.105 (Khushi) — FloorView (legacy table-grid POS) RETIRED.
// Root "/" now redirects to /admin which is the new BOSS MODE landing
// (Reports + Audit + Admin tabs). Kept the FloorView component file on disk
// for code archeology; just no longer imported / routed.
import TablePOS from "@/pages/TablePOS";
import BillView from "@/pages/BillView";
import Reports from "@/pages/Reports";
import KOTView from "@/pages/KOTView";
import ShiftView from "@/pages/ShiftView";
import AdminPage from "@/pages/AdminPage";
import MenuMode from "@/pages/MenuMode";
// 🆕 2026-07-12 (Khushi) — EVENTS mode: the 🎟 Events tab MOVED out of Boss
// Mode into its own standalone mode (same EventsAdmin component), so the owner
// can grant per-staff Events access without granting Boss Mode.
import EventsMode from "@/pages/EventsMode";
import MessagingMode from "@/pages/MessagingMode";
import AuditPage from "@/pages/AuditPage";
import DoorCoversPage from "@/pages/DoorCoversPage";
// 🆕 2026-05-27 v3.106 (Khushi LIVE) — AggregatorPage RETIRED. Tab removed
// from Boss Mode + /aggregator route dropped. File kept on disk for code
// archeology (same as FloorView). Cloud Function `pollAggregatorEmails`
// owns aggregator booking ingestion now.
import CaptainMode from "@/pages/CaptainMode";
import BarMode from "@/pages/BarMode";
import DoorMode from "@/pages/DoorMode";
import KitchenMode from "@/pages/KitchenMode";
// Standalone read-only owners' sales viewer. No staff login; access is enforced
// by a long revocable fragment token at the server summary boundary.
import OwnerSalesPage from "@/pages/OwnerSalesPage";
import NotFound from "@/pages/not-found";
import { FEATURES, IS_PHASE_1_ONLY } from "@/lib/feature-flags";
import { useEffect } from "react";
import { useLocation } from "wouter";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false },
  },
});

function AuthGate() {
  const { isLoggedIn } = useStaff();
  if (!isLoggedIn) return <LoginPage />;
  return <POSRouter />;
}

function POSRouter() {
  // In Phase 1 venues, FloorView/TablePOS/BillView/KOT/Shift/Reports/Audit are hidden.
  // Root path "/" redirects to /door so a Phase 1 venue lands directly on Door Mode.
  const [, setLocation] = useLocation();
  useEffect(() => {
    if (IS_PHASE_1_ONLY && window.location.pathname.replace(import.meta.env.BASE_URL.replace(/\/$/, ""), "") === "/") {
      setLocation("/door");
    }
  }, [setLocation]);
  return (
    <Switch>
      {/* 🆕 v3.105 — "/" now renders the 5-tile mode picker (was FloorView).
          Was briefly a Redirect → /admin, but every mode page has a "← BACK"
          link to "/" and non-admin staff would land on AdminPage's
          "Access denied". LoginPage works whether logged in (tile picker
          shown; PIN UI inert for logged-in users — admins auto-route to
          /admin via its own useEffect) or logged out (PIN gate). */}
      <Route path="/" component={LoginPage} />
      {FEATURES.tablePos && <Route path="/table/:tableId" component={TablePOS} />}
      {FEATURES.billing && <Route path="/bill/:tableId" component={BillView} />}
      {FEATURES.reports && <Route path="/reports"><Reports /></Route>}
      {FEATURES.kot && <Route path="/kot" component={KOTView} />}
      {FEATURES.shift && <Route path="/shift" component={ShiftView} />}
      {FEATURES.admin && <Route path="/admin" component={AdminPage} />}
      {/* 🆕 v3.239 — MENU mode (Menu Editor + Menu CRM moved out of Boss Mode).
          Gated behind the admin feature flag, same as the Boss tabs were. */}
      {FEATURES.admin && <Route path="/menu" component={MenuMode} />}
      {/* 🆕 2026-07-12 — EVENTS mode (Events tab moved out of Boss Mode). */}
      {FEATURES.admin && <Route path="/events" component={EventsMode} />}
      {FEATURES.admin && <Route path="/messaging" component={MessagingMode} />}
      {FEATURES.audit && <Route path="/audit"><AuditPage /></Route>}
      {FEATURES.admin && <Route path="/door-covers"><DoorCoversPage /></Route>}
      <Route component={NotFound} />
    </Switch>
  );
}

function AppRoutes() {
  return (
    <Switch>
      {FEATURES.captainMode && <Route path="/captain" component={CaptainMode} />}
      {FEATURES.barMode && <Route path="/bar" component={BarMode} />}
      {FEATURES.doorMode && <Route path="/door" component={DoorMode} />}
      {FEATURES.kitchenMode && <Route path="/kitchen" component={KitchenMode} />}
      {/* Token-protected, view-only owner sales page (no staff PIN). */}
      <Route path="/venue-sales" component={OwnerSalesPage} />
      <Route><AuthGate /></Route>
    </Switch>
  );
}

// 🛠️ One-click tablet floor switcher via URL.
// Visit ?setFloor=ground | ?setFloor=first | ?setFloor=rooftop to set & reload.
// Bypasses admin page entirely — useful during multi-floor printer setup.
if (typeof window !== "undefined") {
  const params = new URLSearchParams(window.location.search);
  const f = params.get("setFloor");
  // 🆕 2026-07-03 — ?setBillCounter=2 marks THIS device as the second GF bill
  // counter (bills → gf_bill2 / new printer). ?setBillCounter=1 reverts.
  // KOT routing untouched. Can be combined with ?setFloor in one URL.
  const bc = params.get("setBillCounter");
  let changed = false;
  if (f && ["ground", "first", "rooftop"].includes(f)) {
    localStorage.setItem("hod_tablet_floor", f);
    params.delete("setFloor");
    changed = true;
  }
  if (bc === "1" || bc === "2") {
    try {
      if (bc === "2") localStorage.setItem("hod_bill_counter", "2");
      else localStorage.removeItem("hod_bill_counter");
    } catch { /* fail-open — stays counter 1 */ }
    params.delete("setBillCounter");
    changed = true;
  }
  if (changed) {
    const clean = window.location.pathname + (params.toString() ? "?" + params.toString() : "");
    window.history.replaceState({}, "", clean);
    const eff = localStorage.getItem("hod_tablet_floor") || "first";
    const counter2 = localStorage.getItem("hod_bill_counter") === "2";
    const billDest = eff === "ground" ? (counter2 ? "gf_bill2 (COUNTER 2)" : "gf_bill") : eff === "rooftop" ? "rt_bill" : "ff_bill";
    void centeredAlert(
      "TABLET FLOOR SET",
      `This tablet is now set to: ${eff.toUpperCase()} FLOOR${counter2 ? " — BILL COUNTER 2" : ""}\n\nDrinks → ${eff === "ground" ? "gf_bar" : eff === "first" ? "ff_bar" : "selected RT BAR drinks → rt_bar; all others → ff_bar"}\nBills → ${billDest}`,
      "success", true,
    );
  }
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <StaffProvider>
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
            <AppRoutes />
            {/* 🆕 2026-07-12 (Khushi) — "PICK YOUR MODE" overlay REMOVED. After
                login everyone lands on the "/" tile home screen (LoginPage) and
                taps a mode there — one screen, no duplicate picker. Component
                kept on disk (SessionOverlays.tsx) for code archeology. */}
            <IdleLockOverlay />
          </WouterRouter>
          <Toaster />
        </StaffProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
