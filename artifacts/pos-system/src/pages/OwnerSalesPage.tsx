// ─────────────────────────────────────────────────────────────────────────
//  💰 OWNER SALES VIEWER — /venue-sales (2026-08-02, owner request)
//  A standalone, READ-ONLY, no-login page showing the Boss → Sales → VENUE
//  SALES screen, meant to be added to the owners' phone home screens.
//    • NO staff PIN, NO Boss Mode — the route mounts SalesTab directly with
//      ownerView, which hides sub-tabs + every download button and silently
//      re-loads tonight's numbers every 3 minutes (live without tapping).
//    • Date presets (Today / Yesterday / Week / Month / Last Month / Custom)
//      still work, so owners can check last month / any past range too.
//    • ⚠ ACCESS: the owner explicitly chose an OPEN link (no protection in
//      the app). The only gates left are the Cloudflare venue lock on
//      pos.hodclub.in (owner must add a BYPASS rule for /venue-sales* if they
//      want it truly open) and the referer-locked Firebase key. Anyone who
//      can reach this URL can SEE sales — it cannot change anything.
// ─────────────────────────────────────────────────────────────────────────
import SalesTab from "@/pages/SalesTab";

export default function OwnerSalesPage() {
  return (
    <div style={{ minHeight: "100vh", background: "#F4F4F0", padding: "18px 16px 40px" }}>
      <div style={{ maxWidth: 1280, margin: "0 auto" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14, flexWrap: "wrap" }}>
          <div style={{ fontSize: 20, fontWeight: 900, letterSpacing: 0.5 }}>💰 HOD — VENUE SALES</div>
          <div style={{ fontSize: 12, fontWeight: 800, padding: "4px 10px", borderRadius: 999, border: "2px solid #000", background: "#B7F4C0" }}>
            LIVE · refreshes every 3 min · view-only
          </div>
        </div>
        <SalesTab ownerView />
      </div>
    </div>
  );
}
