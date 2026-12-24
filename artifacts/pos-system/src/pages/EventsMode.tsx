import NyeInventory from "./NyeInventory";
import { useLocation } from "wouter";
import { useStaff } from "@/lib/staff-context";
import { useState } from "react";
import EventsAdmin from "@/pages/EventsAdmin";
import MetaAdsPlanner from "@/pages/MetaAdsPlanner";
import EventListings from "@/pages/EventListings";
import YouTubeShorts from "@/pages/YouTubeShorts";
import PinterestPins from "@/pages/PinterestPins";
import GoogleBusinessProfile from "@/pages/GoogleBusinessProfile";
// Story Studio / Promo Bot removed from POS (owner, 30 Nov 2026) after Google suspended hod-tickets over Gemini use.

// 🆕 2026-07-12 (Khushi) — NEW "EVENTS" mode. The 🎟 Events tab was MOVED out
// of Boss Mode into its own standalone mode (same EventsAdmin component — only
// the location changed), so the owner can grant per-staff Events access from
// Boss → Staff (eventsAccess toggle) WITHOUT granting Boss Mode or manager
// powers. Mirrors MenuMode.tsx exactly (which did the same for Menu in v3.239).
const INK = "#000";
const CREAM = "#F4F4F0";
const PINK = "#FF90E8";
const FONT = "'Space Grotesk',ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif";

export default function EventsMode() {
  const { currentStaff, hasRole, logout } = useStaff();
  const [, navigate] = useLocation();
  // Meta ads spend planning is owner-only; staff with Events access never see it.
  const isBoss = hasRole("admin");
  const [view, setView] = useState<"events" | "ads" | "listings" | "youtube" | "pinterest" | "gbp" | "stories">("events");

  // ROLE GATE (mirrors MenuMode). AuthGate only proves *someone* is logged in —
  // an already-logged-in staffer could deep-link to /events. Allow admin /
  // manager always, plus any staff with the per-staff eventsAccess toggle.
  if (!hasRole("admin", "manager") && !currentStaff?.eventsAccess) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4" style={{ background: CREAM, color: INK, fontFamily: FONT }}>
        <p style={{ fontWeight: 800, letterSpacing: 0.5, textTransform: "uppercase" }}>Access denied. Ask the owner for Events access (Boss → Staff).</p>
        <button onClick={() => { logout(); navigate("/"); }} style={{ background: "#fff", border: "2px solid #000", borderRadius: 8, padding: "8px 16px", fontWeight: 900, fontSize: 13, letterSpacing: 0.5, color: INK, cursor: "pointer", textTransform: "uppercase" }}>← Modes</button>
      </div>
    );
  }

  return (
    <div className="min-h-screen" style={{ background: CREAM, color: INK, fontFamily: FONT }}>
      <header className="flex items-center justify-between" style={{ padding: "14px 18px", background: "#fff", borderBottom: "2px solid #000" }}>
        <div className="flex items-center gap-4">
          {/* Back returns to the tile home screen (same convention as MenuMode). */}
          <button onClick={() => navigate("/")} style={{ background: "#fff", border: "2px solid #000", borderRadius: 8, padding: "6px 12px", fontWeight: 900, fontSize: 12, letterSpacing: 0.5, color: INK, cursor: "pointer", textTransform: "uppercase" }}>← Modes</button>
          <h1 style={{ fontSize: 22, fontWeight: 900, letterSpacing: 1, margin: 0 }}>🎟 EVENTS</h1>
        </div>
        <div className="flex items-center gap-3">
          <span style={{ fontSize: 12, fontWeight: 700, color: "#3D3D3D" }}>{currentStaff?.name}</span>
          <button onClick={() => { logout(); navigate("/"); }} style={{ background: PINK, border: "2px solid #000", borderRadius: 8, padding: "6px 12px", fontWeight: 900, fontSize: 12, letterSpacing: 0.5, color: INK, cursor: "pointer", textTransform: "uppercase" }}>Logout</button>
        </div>
      </header>

      <div style={{ padding: "14px 18px 24px" }}>
        {isBoss && (
          <div role="tablist" style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
            {([["events", "🎟 Events"], ["ads", "📣 Meta Ads"], ["listings", "📝 Listings"], ["youtube", "▶ YouTube"], ["pinterest", "📌 Pinterest"], ["gbp", "Google My Business Profile"]] as const).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={view === id} onClick={() => setView(id)}
                style={{ background: view === id ? PINK : "#fff", border: "2px solid #000", borderRadius: 8, padding: "8px 14px", fontWeight: 900, fontSize: 13, color: INK, cursor: "pointer" }}>{label}</button>
            ))}
          </div>
        )}
        {isBoss && view === "events" && <NyeInventory />}
        {isBoss && view === "ads" ? <MetaAdsPlanner /> : isBoss && view === "listings" ? <EventListings /> : isBoss && view === "youtube" ? <YouTubeShorts /> : isBoss && view === "pinterest" ? <PinterestPins /> : isBoss && view === "gbp" ? <GoogleBusinessProfile onOpenListings={() => setView("listings")} /> : <EventsAdmin />}
      </div>
    </div>
  );
}
