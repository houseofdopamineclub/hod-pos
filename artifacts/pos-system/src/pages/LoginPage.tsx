import { useState, useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { useStaff } from "@/lib/staff-context";
import { STAFF_AUTH_ENABLED } from "@/lib/staff-auth";
import { seedDefaultStaff, seedDefaultAggregatorSettings } from "@/lib/firestore";
import { FEATURES } from "@/lib/feature-flags";
import {
  canAccessBossMode,
  hasOperationalManagerAccess,
  staffRoles,
} from "@/lib/mode-access";
import type { StaffRole } from "@/lib/types";
import { readRememberedOwner, saveRememberedOwner, forgetRememberedOwner } from "@/lib/remembered-owner";

// 🆕 2026-05-27 v3.107 (Khushi LIVE) — TWO-FIELD STAFF LOGIN + abstract orbs.
// Khushi clarification (with hand-drawn architecture screenshot):
//   • Bar / Captain / Door / KDS → require **Employee ID + PIN** (use the
//     existing `loginByStaffId(id, pin)` flow that the per-mode PIN pads
//     used historically — staffId is the canonical attribution key for audit
//     trails, voids, captain stats, etc).
//   • Production login is always Employee ID + server-verified PIN.
//
// Tile icons: replaced flat emoji with animated abstract CSS orbs — conic
// gradient + slow rotation + border-radius morph + drop-shadow glow. Each
// tile has a unique palette so they're instantly distinguishable.
//
// 🛟 FAIL-OPEN:
//   • Role-mismatch login (e.g. bartender tries Boss Mode tile) → red error
//     in-line, logs them out, stays on PIN view. Never strands them.
//   • Empty employee ID at PIN completion → red error, doesn't even call
//     loginByStaffId (avoids leaking which IDs exist via timing).
//   • Escape / ← BACK always returns to the tile grid.

// 🆕 2026-06-08 v3.239 (Khushi) — two extra tiles: "menu" (the Menu Editor +
// Menu CRM screens moved out of Boss Mode into their own mode) and "hodApp"
// (an EXTERNAL shortcut that opens the customer site hodclub.in — it is NOT a
// POS route, so handleTileTap short-circuits it). 🆕 v3.240 — both now render
// full-size inside the pentagon 2-3-2 grid (Menu + HOD App flank BOSS in row 2).
type ModeKey = "bar" | "captain" | "boss" | "door" | "kds" | "menu" | "events" | "messaging" | "hodApp";

// External customer site opened by the HOD APP tile.
const HOD_APP_URL = "https://hodclub.in";
type PendingMode = {
  key: ModeKey;
  href: string;
  label: string;
  /** roles that are allowed to enter this mode (admin always allowed). */
  roles: StaffRole[];
  /** boss = single PIN; others = id + pin. */
  authMode: "pin" | "id-pin";
};

// 🆕 2026-06-05 v3.229 (Khushi) — the mode each tile commits the staffer to.
// Passed into login()/loginByStaffId() as the session's activeMode so the
// app-level "PICK YOUR MODE" overlay never asks again after they already
// chose a tile + entered their PIN. Boss → "admin" (suppresses picker; the
// admin dashboard has no floor-mode gate).
const TILE_MODE: Record<ModeKey, StaffRole> = {
  bar: "bartender",
  captain: "captain",
  boss: "admin",
  door: "hostess",
  kds: "chef",
  menu: "admin",
  events: "admin",
  messaging: "admin",
  hodApp: "admin", // unused — hodApp never logs in (handleTileTap short-circuits).
};

const TILES: PendingMode[] = [
  { key: "bar",     href: "/bar",     label: "Bar/Cashier Mode", roles: ["bartender"],      authMode: "id-pin" },
  { key: "captain", href: "/captain", label: "Captain Mode", roles: ["captain"],            authMode: "id-pin" },
  { key: "boss",    href: "/admin",   label: "Boss Mode",    roles: ["admin"],              authMode: "pin"    },
  { key: "door",    href: "/door",    label: "Door Mode",    roles: ["hostess"],            authMode: "id-pin" },
  { key: "kds",     href: "/kitchen", label: "KDS",          roles: ["chef", "captain"],    authMode: "id-pin" },
  // 🆕 v3.239 — MENU mode: gated behind the Boss PIN (admin/manager), same as
  // the Menu tabs were under Boss Mode. HOD APP: external link, no login.
  { key: "menu",    href: "/menu",    label: "Menu",         roles: ["admin", "manager"],   authMode: "pin"    },
  // 🆕 2026-07-12 — EVENTS mode (Events tab moved out of Boss Mode). Visible to
  // admin/manager always, or any staff with the per-staff eventsAccess toggle.
  { key: "events",  href: "/events",  label: "Events",       roles: ["admin", "manager"],   authMode: "pin"    },
  { key: "messaging", href: "/messaging", label: "Messaging",roles: ["admin"],              authMode: "pin"    },
  { key: "hodApp",  href: HOD_APP_URL, label: "HOD App",     roles: [],                     authMode: "pin"    },
];

// Per-tile abstract orb palette — three-stop conic gradient + glow color.
// These are deliberately distinct so a glance tells you which mode you're on.
const ORB_PALETTE: Record<ModeKey, { a: string; b: string; c: string; glow: string; emoji: string }> = {
  bar:     { a: "#FF90E8", b: "#F2C744", c: "#FF5733", glow: "rgba(255,144,232,.45)", emoji: "🍸" },
  captain: { a: "#23A094", b: "#60A5FA", c: "#F2C744", glow: "rgba(35,160,148,.45)",  emoji: "🎩" },
  boss:    { a: "#F2C744", b: "#FFE08A", c: "#FF90E8", glow: "rgba(242,199,68,.55)",  emoji: "👑" },
  door:    { a: "#60A5FA", b: "#23A094", c: "#90E0C8", glow: "rgba(96,165,250,.45)",  emoji: "🚪" },
  kds:     { a: "#FF5733", b: "#F2C744", c: "#FF90E8", glow: "rgba(255,87,51,.45)",   emoji: "🍳" },
  menu:    { a: "#90E0C8", b: "#F2C744", c: "#60A5FA", glow: "rgba(144,224,200,.45)", emoji: "📖" },
  events:  { a: "#F2C744", b: "#FF90E8", c: "#60A5FA", glow: "rgba(242,199,68,.45)",  emoji: "🎟" },
  messaging: { a: "#60A5FA", b: "#90E0C8", c: "#F2C744", glow: "rgba(96,165,250,.45)", emoji: "WA" },
  hodApp:  { a: "#FF90E8", b: "#60A5FA", c: "#23A094", glow: "rgba(255,144,232,.45)", emoji: "📱" },
};

// ──────────────────────────────────────────────────────────────────────────
// AnimatedOrb — pure-CSS abstract icon. NO emoji, NO image asset. Built from
// a conic gradient (slow spin) layered with a radial highlight (slow morph
// via border-radius keyframes). Tasteful, performant (transform + opacity
// only, no layout thrash).
// ──────────────────────────────────────────────────────────────────────────
function AnimatedOrb({ mode, size = 72, highlight = false }: { mode: ModeKey; size?: number; highlight?: boolean }) {
  const p = ORB_PALETTE[mode];
  return (
    <div
      className="orb-wrap"
      style={{
        width: size,
        height: size,
        position: "relative",
        filter: `drop-shadow(0 0 ${highlight ? 28 : 16}px ${p.glow})`,
      }}
    >
      <div
        className={`orb-conic orb-spin-${mode}`}
        style={{
          position: "absolute",
          inset: 0,
          background: `conic-gradient(from 0deg, ${p.a}, ${p.b}, ${p.c}, ${p.a})`,
        }}
      />
      <div
        className={`orb-blob orb-morph-${mode}`}
        style={{
          position: "absolute",
          inset: "12%",
          background: `radial-gradient(circle at 30% 30%, ${p.b}, ${p.a} 65%, ${p.c})`,
          mixBlendMode: "screen",
          opacity: 0.85,
        }}
      />
      <div
        style={{
          position: "absolute",
          inset: "30%",
          borderRadius: "50%",
          background: "radial-gradient(circle at 35% 30%, rgba(255,255,255,.55), rgba(255,255,255,0) 60%)",
          pointerEvents: "none",
        }}
      />
      <div
        style={{
          position: "absolute",
          inset: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: Math.round(size * 0.42),
          lineHeight: 1,
          filter: "drop-shadow(0 2px 4px rgba(0,0,0,.55))",
          pointerEvents: "none",
        }}
      >
        {p.emoji}
      </div>
    </div>
  );
}

// One-shot inject of @keyframes + orb classes. Done via a <style> child so
// we don't need a global CSS edit and the rules tear down with the page.
const ORB_CSS = `
@keyframes orb-rotate { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
@keyframes orb-rotate-rev { from { transform: rotate(360deg); } to { transform: rotate(0deg); } }
@keyframes orb-morph-a {
  0%, 100% { border-radius: 58% 42% 47% 53% / 52% 46% 54% 48%; transform: scale(1) rotate(0deg); }
  33%      { border-radius: 42% 58% 53% 47% / 46% 60% 40% 54%; transform: scale(1.04) rotate(40deg); }
  66%      { border-radius: 50% 50% 60% 40% / 55% 45% 55% 45%; transform: scale(.97) rotate(-30deg); }
}
@keyframes orb-morph-b {
  0%, 100% { border-radius: 45% 55% 60% 40% / 50% 50% 50% 50%; transform: scale(1.02) rotate(0deg); }
  50%      { border-radius: 60% 40% 45% 55% / 60% 40% 60% 40%; transform: scale(.96) rotate(-60deg); }
}
@keyframes orb-pulse {
  0%, 100% { opacity: .85; }
  50%      { opacity: 1; }
}
.orb-conic   { border-radius: 50%; animation: orb-rotate 8s linear infinite; }
.orb-blob    { animation: orb-morph-a 7s ease-in-out infinite, orb-pulse 4s ease-in-out infinite; }
.orb-spin-bar     { animation-duration: 9s; }
.orb-spin-captain { animation-duration: 7s; animation-direction: reverse; }
.orb-spin-boss    { animation-duration: 12s; }
.orb-spin-door    { animation-duration: 10s; animation-direction: reverse; }
.orb-spin-kds     { animation-duration: 6s; }
.orb-spin-menu    { animation-duration: 11s; animation-direction: reverse; }
.orb-spin-hodApp  { animation-duration: 8s; }
.orb-spin-messaging { animation-duration: 9s; animation-direction: reverse; }
.orb-morph-boss   { animation: orb-morph-b 9s ease-in-out infinite, orb-pulse 5s ease-in-out infinite; }
.orb-morph-captain { animation: orb-morph-b 7s ease-in-out infinite, orb-pulse 3.5s ease-in-out infinite; }
.tile-card { transition: transform .12s ease, box-shadow .12s ease; box-shadow: 0 0 0 #000; }
.tile-card:hover { transform: translate(-4px,-4px); box-shadow: 7px 7px 0 #000; }
.tile-card:active { transform: translate(0,0); box-shadow: 2px 2px 0 #000; }
.tile-card-boss { box-shadow: 0 0 0 #000; }
.tile-card-boss:hover { box-shadow: 7px 7px 0 #000; }
.tile-card-boss:active { box-shadow: 2px 2px 0 #000; }
.orb-wrap { transition: transform .2s cubic-bezier(.34,1.56,.64,1); }
.tile-card:hover .orb-wrap { transform: scale(1.12) rotate(-8deg); }
.tile-card:active .orb-wrap { transform: scale(1.04) rotate(4deg); }
@keyframes fadeUp { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
.tile-card { animation: fadeUp .4s ease both; }
.tile-card:nth-child(2) { animation-delay: .05s; }
.tile-card:nth-child(3) { animation-delay: .10s; }
.tile-card:nth-child(4) { animation-delay: .15s; }
.tile-card:nth-child(5) { animation-delay: .20s; }
`;

// 🆕 2026-07-12 (owner — "icons cropped on my phone") — phones are narrower
// than the pentagon grid's widest row (3 × 156px tiles + gaps ≈ 516px), so
// fixed-pixel tiles overflowed and got clipped on iPhone/Android. This hook
// tracks a max-width media query so the grid can render smaller tiles + gaps
// on narrow screens. Re-evaluates live on rotation / resize.
function useIsNarrow(bp = 600): boolean {
  const [narrow, setNarrow] = useState<boolean>(
    () => typeof window !== "undefined" && window.matchMedia(`(max-width: ${bp}px)`).matches
  );
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${bp}px)`);
    const onChange = (e: MediaQueryListEvent) => setNarrow(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [bp]);
  return narrow;
}

export default function LoginPage() {
  const { loginByStaffId, loginByStaffIdServer, allStaff, currentStaff, isLoggedIn, logout, setActiveMode } = useStaff();
  const isNarrow = useIsNarrow();
  const [, setLocation] = useLocation();
  const [pin, setPin] = useState("");
  const [rememberedOwner, setRememberedOwner] = useState(readRememberedOwner);
  const [staffId, setStaffId] = useState(readRememberedOwner);
  const [rememberOwner, setRememberOwner] = useState(false);
  const [useRememberedOwner, setUseRememberedOwner] = useState(() => !!readRememberedOwner());
  const [error, setError] = useState("");
  const [seeding, setSeeding] = useState(false);
  const loginInFlightRef = useRef(false);

  useEffect(() => {
    if (!isLoggedIn) {
      const saved = readRememberedOwner();
      setRememberedOwner(saved);
      setStaffId(saved);
      setUseRememberedOwner(!!saved);
      setPin("");
    }
  }, [isLoggedIn]);

  const changeAccount = (forget: boolean) => {
    if (forget) {
      forgetRememberedOwner();
      setRememberedOwner("");
    }
    setUseRememberedOwner(false);
    setRememberOwner(false);
    setStaffId("");
    setPin("");
    setError("");
  };

  // ── WRONG-PIN LOCKOUT (5 fails → 60s, same as before)
  const MAX_FAILS = 5;
  const LOCK_MS = 60 * 1000;
  const readLock = (): number => {
    try { const v = Number(sessionStorage.getItem("hod_login_lock") || 0); return v > Date.now() ? v : 0; } catch { return 0; }
  };
  const [lockUntil, setLockUntil] = useState<number>(readLock);
  const [, setNowTick] = useState(0);
  const lockedNow = lockUntil > Date.now();
  const lockSecs = lockedNow ? Math.ceil((lockUntil - Date.now()) / 1000) : 0;

  const registerFail = () => {
    try {
      const fails = Number(sessionStorage.getItem("hod_login_fails") || 0) + 1;
      if (fails >= MAX_FAILS) {
        const until = Date.now() + LOCK_MS;
        sessionStorage.setItem("hod_login_lock", String(until));
        sessionStorage.setItem("hod_login_fails", "0");
        setLockUntil(until);
      } else {
        sessionStorage.setItem("hod_login_fails", String(fails));
      }
    } catch { /* fail-open */ }
  };
  const clearFails = () => {
    try { sessionStorage.removeItem("hod_login_fails"); sessionStorage.removeItem("hod_login_lock"); } catch {}
    setLockUntil(0);
  };

  useEffect(() => {
    if (!lockUntil) return;
    const t = setInterval(() => {
      if (Date.now() >= lockUntil) setLockUntil(0);
      setNowTick((n) => n + 1);
    }, 500);
    return () => clearInterval(t);
  }, [lockUntil]);

  // ── Seed synthetic defaults only in the explicit development fallback.
  useEffect(() => {
    if (!STAFF_AUTH_ENABLED && import.meta.env.DEV && allStaff.length === 0 && !seeding) {
      setSeeding(true);
      Promise.all([
        seedDefaultStaff().catch(() => {}),
        seedDefaultAggregatorSettings().catch(() => {}),
      ]).finally(() => setSeeding(false));
    }
  }, [allStaff.length, seeding]);

  const flashError = (msg: string) => {
    setError(msg);
    setTimeout(() => { setPin(""); setError(""); }, 1100);
  };

  // ── 2026-07-07 (Khushi) — UNIFIED LOGIN: Employee ID + PIN for everyone,
  // including the owner (OWNER111 + their pin). No tile-select before login.
  const tryLogin = async () => {
    if (loginInFlightRef.current) return;
    if (lockedNow) { flashError(`LOCKED — WAIT ${lockSecs}S`); return; }
    const id = staffId.trim().toUpperCase();
    if (!id) { flashError("ENTER EMPLOYEE ID"); return; }
    if (pin.length < 4) { flashError("ENTER PIN"); return; }
    loginInFlightRef.current = true;
    try {
      let verifiedStaff;
      if (STAFF_AUTH_ENABLED) {
        const res = await loginByStaffIdServer(id, pin, null);
        if (!res.ok) {
          if (res.reason === "locked") { flashError(`LOCKED — WAIT ${Math.ceil((res.retryAfterSec || 600) / 60)} MIN`); return; }
          if (res.reason === "network") { flashError("NETWORK ERROR — CHECK WIFI"); return; }
          if (res.reason === "service_unavailable") { flashError("STAFF LOGIN SERVICE UNAVAILABLE — CONTACT ADMIN"); return; }
          registerFail(); flashError("WRONG ID OR PIN"); return;
        }
        verifiedStaff = res.staff;
      } else {
        const found = loginByStaffId(id, pin, null);
        if (!found) { registerFail(); flashError("WRONG ID OR PIN"); return; }
        verifiedStaff = found;
      }
      // Role comes only from the completed login, never from saved device data.
      if (verifiedStaff && canAccessBossMode(verifiedStaff)) {
        if (rememberOwner || (useRememberedOwner && id === rememberedOwner)) {
          if (saveRememberedOwner(id)) setRememberedOwner(id);
        }
      } else if (id === rememberedOwner) {
        forgetRememberedOwner();
        setRememberedOwner("");
      }
      clearFails();
      setStaffId(""); setPin(""); setError("");
      // Only a freshly verified remembered owner takes the sales shortcut.
      // Everyone else keeps the existing mode-picker landing.
      if (useRememberedOwner && verifiedStaff && canAccessBossMode(verifiedStaff)) {
        setActiveMode("admin");
        setLocation("/admin");
      } else {
        setLocation("/");
      }
    } finally {
      loginInFlightRef.current = false;
    }
  };

  // ── 2026-07-07 (Khushi) — After login, tiles visible = role-based.
  // Managers retain broad operational mode access, but Boss Mode is separate:
  // only the explicit Boss/Admin role may enter it.
  const visibleKeys: ModeKey[] = (() => {
    if (!currentStaff) return [];
    const myRoles = staffRoles(currentStaff);
    const isBoss = canAccessBossMode(currentStaff);
    const isManager = hasOperationalManagerAccess(currentStaff);
    const keys: ModeKey[] = [];
    if (FEATURES.doorMode    && (isManager || myRoles.has("hostess")))                          keys.push("door");
    if (FEATURES.barMode     && (isManager || myRoles.has("bartender") || myRoles.has("cashier"))) keys.push("bar");
    if (FEATURES.captainMode && (isManager || myRoles.has("captain")   || myRoles.has("steward"))) keys.push("captain");
    if (FEATURES.admin       && isBoss)                                                         keys.push("boss");
    if (FEATURES.admin       && isBoss)                                                         keys.push("messaging");
    if (FEATURES.kitchenMode && (isManager || myRoles.has("chef")))                            keys.push("kds");
    if (FEATURES.admin       && (isManager || !!currentStaff.menuAccess))                      keys.push("menu");
    if (FEATURES.admin       && (isManager || !!currentStaff.eventsAccess))                    keys.push("events");
    keys.push("hodApp"); // everyone after login
    return keys;
  })();

  // ── Tile tap when logged in → direct navigation, no second PIN needed
  const handleTileTap = (m: PendingMode) => {
    if (m.key === "hodApp") {
      window.open(HOD_APP_URL, "_blank", "noopener,noreferrer");
      return;
    }
    setActiveMode(TILE_MODE[m.key]);
    setLocation(m.href);
  };

  return (
    <div className="min-h-screen flex flex-col items-center justify-center px-4" style={{ background: "#F4F4F0" }}>
      <style>{ORB_CSS}</style>

      {/* ── H.O.D header — always shown ── */}
      <div className="text-center mb-10">
        <h1 className="text-5xl font-bold tracking-wider mb-2" style={{ color: "#000", fontFamily: "Playfair Display, serif" }}>
          H.O.D
        </h1>
        <p className="text-sm tracking-widest font-bold" style={{ color: "#000" }}>HOUSE OF DOPAMINE</p>
        <p className="text-xs mt-1 tracking-wide" style={{ color: "#6B6B6B" }}>Point of Sale System</p>
      </div>

      {!isLoggedIn ? (
        // ── LOGIN FORM (first screen — no tiles until logged in) ──
        <div className="flex flex-col items-center w-full" style={{ maxWidth: 360 }}>
          <form
            className="w-full flex flex-col gap-4"
            autoComplete="off"
            onSubmit={(e) => { e.preventDefault(); void tryLogin(); }}
          >
            {/* Decoy fields — suppresses browser "Save password?" prompt */}
            <input type="text" name="username" autoComplete="username" tabIndex={-1} aria-hidden="true" style={{ position: "absolute", left: -9999, width: 1, height: 1, opacity: 0 }} />
            <input type="password" name="password" autoComplete="new-password" tabIndex={-1} aria-hidden="true" style={{ position: "absolute", left: -9999, width: 1, height: 1, opacity: 0 }} />

            {useRememberedOwner && rememberedOwner ? (
              <div className="rounded-xl overflow-hidden" style={{ border: "2px solid #000", background: "#fff", color: "#000", boxShadow: "4px 4px 0 #000" }}>
                <div style={{ height: 8, background: "#FF90E8", borderBottom: "2px solid #000" }} />
                <div className="p-4">
                  <div className="flex items-center gap-3">
                    <div
                      className="flex items-center justify-center rounded-full text-xl font-bold shrink-0"
                      style={{ width: 52, height: 52, background: "#FF90E8", border: "2px solid #000" }}
                      aria-hidden="true"
                    >
                      {rememberedOwner.trim().charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <span
                        className="inline-block text-[10px] font-bold tracking-widest px-2 py-0.5 rounded-full"
                        style={{ background: "#FF90E8", border: "1.5px solid #000" }}
                      >
                        WELCOME BACK
                      </span>
                      <p className="text-2xl font-bold tracking-wide mt-1 truncate">{rememberedOwner}</p>
                    </div>
                  </div>
                  <p className="text-[11px] mt-3 flex items-center gap-1" style={{ color: "#6B6B6B" }}>
                    <span aria-hidden="true">🔒</span> Your PIN is never saved
                  </p>
                  <div className="grid grid-cols-2 gap-2 mt-4">
                    <button
                      type="button"
                      className="py-2.5 rounded-lg text-[11px] font-bold tracking-widest transition-all active:scale-95"
                      style={{ background: "#fff", border: "2px solid #000", color: "#000" }}
                      onClick={() => changeAccount(false)}
                    >
                      SWITCH ACCOUNT
                    </button>
                    <button
                      type="button"
                      className="py-2.5 rounded-lg text-[11px] font-bold tracking-widest transition-all active:scale-95"
                      style={{ background: "#fff", border: "2px solid #E5484D", color: "#E5484D" }}
                      onClick={() => changeAccount(true)}
                    >
                      FORGET DEVICE
                    </button>
                  </div>
                </div>
              </div>
            ) : <div>
              <label className="block text-[11px] mb-1 tracking-widest font-bold" style={{ color: "#000" }}>EMPLOYEE ID</label>
              <input
                type="text"
                name="hod-staff-id"
                value={staffId}
                onChange={(e) => { setStaffId(e.target.value.toUpperCase()); setError(""); }}
                placeholder="HOD001"
                autoCapitalize="characters"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore=""
                data-form-type="other"
                className="w-full px-3 py-3 rounded-lg text-center text-lg tracking-widest font-mono"
                style={{ background: "#fff", border: "2px solid #000", color: "#000", letterSpacing: "0.18em" }}
              />
            </div>}

            <div>
              <label className="block text-[11px] mb-1 tracking-widest font-bold" style={{ color: "#000" }}>PIN</label>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                name="hod-pin-code"
                autoComplete="off"
                data-lpignore="true"
                data-1p-ignore=""
                data-form-type="other"
                value={pin}
                maxLength={6}
                onChange={(e) => { setPin(e.target.value.replace(/\D/g, "").slice(0, 6)); setError(""); }}
                placeholder=""
                className="w-full px-3 py-3 rounded-lg text-center text-xl tracking-widest font-mono"
                style={{
                  background: "#fff",
                  border: `2px solid ${error ? "#FF5733" : "#000"}`,
                  color: "#000",
                  letterSpacing: "0.4em",
                  WebkitTextSecurity: "disc",
                  textSecurity: "disc",
                } as React.CSSProperties}
              />
            </div>

            {error && <p className="text-center text-xs font-bold tracking-wide" style={{ color: "#FF5733" }}>{error}</p>}
            {!useRememberedOwner && (
              <label className="flex items-start gap-2 text-xs font-semibold" style={{ color: "#000" }}>
                <input type="checkbox" checked={rememberOwner} onChange={e => setRememberOwner(e.target.checked)} />
                <span>Remember my ID on this personal device (owners only). You will still enter your PIN.</span>
              </label>
            )}
            {lockedNow && <p className="text-center text-xs font-bold tracking-wide" style={{ color: "#FF5733" }}>🔒 TOO MANY WRONG ATTEMPTS — WAIT {lockSecs}S</p>}

            <button
              type="submit"
              disabled={pin.length < 4 || !staffId.trim() || lockedNow}
              className="w-full py-3 rounded-lg text-sm font-bold tracking-widest transition-all active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed"
              style={{ background: "#FF90E8", color: "#000", border: "2px solid #000" }}
            >
              {lockedNow ? `LOCKED ${lockSecs}S` : "LOGIN →"}
            </button>
          </form>
          {seeding && <p className="text-xs mt-8" style={{ color: "#6B6B6B" }}>Setting up initial data...</p>}
        </div>
      ) : (
        // ── TILE GRID (logged in — only tiles this staff member can access) ──
        <div className="flex flex-col items-center w-full">
          {/* LOG OUT button — fixed top-right */}
          <div className="fixed top-4 right-4 flex items-center gap-3" style={{ zIndex: 50 }}>
            <span className="text-xs font-bold tracking-wide" style={{ color: "#6B6B6B" }}>
              👋 {currentStaff?.name?.toUpperCase() || "WELCOME"}
            </span>
            <button
              onClick={() => logout()}
              className="text-xs font-bold tracking-widest px-4 py-2 rounded-lg transition-all active:scale-95"
              style={{ background: "#fff", border: "2px solid #000", color: "#000" }}
            >
              LOG OUT
            </button>
          </div>
          {/* Horizontal divider under the H.O.D header */}
          <div style={{ width: "100%", maxWidth: 480, borderTop: "2px solid #000", marginBottom: 32 }} />

          {/* Pentagon 2-3-2 grid — only visible tiles rendered */}
          {(() => {
            const byKey = Object.fromEntries(
              TILES.filter(t => visibleKeys.includes(t.key)).map(t => [t.key, t])
            ) as Record<ModeKey, PendingMode | undefined>;

            // 🆕 2026-07-12 — responsive tile sizing. Desktop/tablet keeps the
            // original 156/176px tiles; phones (≤600px) shrink to 104/118px so
            // the widest 3-tile row (3×104 + 2×12 gap = 336px) fits a 360px
            // Android / 390px iPhone screen with padding to spare.
            const tileW = (isBoss: boolean) => (isNarrow ? (isBoss ? 118 : 104) : (isBoss ? 176 : 156));
            const tileH = (isBoss: boolean) => (isNarrow ? (isBoss ? 134 : 120) : (isBoss ? 196 : 176));
            const orbSize = (isBoss: boolean) => (isNarrow ? (isBoss ? 58 : 50) : (isBoss ? 86 : 76));

            const renderTile = (k: ModeKey) => {
              const m = byKey[k];
              if (!m) return null;
              const isBoss = k === "boss";
              return (
                <button
                  key={k}
                  onClick={() => handleTileTap(m)}
                  className={`tile-card flex flex-col items-center justify-center rounded-2xl ${isBoss ? "tile-card-boss" : ""} ${isNarrow ? "gap-2" : "gap-3"}`}
                  style={{
                    width: tileW(isBoss),
                    height: tileH(isBoss),
                    background: "#fff",
                    border: `${isBoss ? "3px" : "2px"} solid #000`,
                    cursor: "pointer",
                  }}
                >
                  <AnimatedOrb mode={k} size={orbSize(isBoss)} highlight={isBoss} />
                  <span
                    className={`${isNarrow ? "text-[9px] tracking-[0.12em]" : "text-[11px] tracking-[0.18em]"} font-bold uppercase`}
                    style={{ color: "#000" }}
                  >
                    {m.label}
                  </span>
                </button>
              );
            };

            // Fixed pentagon row order; skip tiles that aren't visible
            // 🆕 2026-07-12 — "events" added (row 3, next to captain/kds) so the
            // new EVENTS tile actually renders for admins + eventsAccess staff.
            const ROW_KEYS: ModeKey[][] = [
              ["door", "bar"],
              ["menu", "boss", "messaging"],
              ["captain", "kds", "events"],
              ["hodApp"],
            ];
            const rows = ROW_KEYS
              .map(row => row.filter(k => visibleKeys.includes(k)))
              .filter(row => row.length > 0);

            return (
              <div className={`flex flex-col items-center ${isNarrow ? "gap-3" : "gap-5"}`}>
                {rows.map((row, ri) => (
                  <div key={ri} className={`flex items-center justify-center flex-wrap ${isNarrow ? "gap-3" : "gap-6"}`}>
                    {row.map(k => renderTile(k))}
                  </div>
                ))}
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}

// ─── Helper: role check against a StaffMember's role/roles WITHOUT depending
// on a logged-in currentStaff (we may be checking the result of a fresh
// loginByStaffId before any context state has settled).
function hasRoleOnStaff(role: StaffRole, roles: StaffRole[] | undefined, allowed: StaffRole[]): boolean {
  const mine = new Set<StaffRole>(roles && roles.length > 0 ? roles : [role]);
  if (mine.has("admin")) return true;  // admin = universal
  return allowed.some((r) => mine.has(r));
}
