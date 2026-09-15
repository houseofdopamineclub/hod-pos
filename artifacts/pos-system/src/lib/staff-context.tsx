import { createContext, useContext, useState, useCallback, useEffect, useRef, type ReactNode } from "react";
import type { StaffMember, StaffRole } from "./types";
import { subscribeToStaff, logAudit, healOwnerStaffDoc } from "./firestore";
// 🆕 2026-07-07 Path A — server-side login (VITE_STAFF_AUTH=1). Flag off →
// none of these are ever called and the legacy roster-compare path is
// byte-identical.
import {
  STAFF_AUTH_ENABLED,
  serverStaffLogin,
  serverPinOnlyManagerLogin,
  serverVerifyPin,
  type ServerLoginResult,
} from "./staff-auth";
import { auth, authReady, resetToAnonymous } from "./firebase";
import { onAuthStateChanged } from "firebase/auth";
import { clearAllInboxPerformanceCaches } from "./inbox-performance-cache";

// 🆕 2026-05-25 (Khushi) — Per-staff login v2:
//   • 10-hour absolute session (was 9hr) — auto-logout 10h after first login.
//   • 25-min idle lock — re-PIN required if no activity (NOT full logout, so
//     the absolute 10hr clock keeps ticking and the user just unlocks fast).
//   • Multi-role support via `roles[]` on StaffMember (e.g. Tejas R = door +
//     captain + bar). Multi-role users see a Mode Picker after PIN entry.
//   • activeMode persisted across browser close so a captain stays on the
//     captain side after closing the tablet.
//   • Fail-open: any localStorage failure (private mode / quota) still allows
//     login in-memory.
const SESSION_KEY = "hod_staff_session";
const SESSION_TTL_MS = 10 * 60 * 60 * 1000;          // 🆕 10 hours absolute (Khushi 2026-05-25)
// 🆕 2026-06-05 v3.227 (Khushi) — SECURITY: 15-min inactivity OR tab-away →
// FULL LOGOUT (was a 25-min re-PIN "lock"). Staff must log back in with
// Employee ID + PIN. Both the idle timer and a visibilitychange check enforce
// this so a tablet left unattended or backgrounded can't be picked up later.
const IDLE_LOGOUT_MS = 15 * 60 * 1000;               // 🆕 15 min idle/away → logout

type PersistedSession = {
  staffId: string;
  expiresAt: number;
  activeMode?: StaffRole | null;
};

function readSession(): PersistedSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as PersistedSession;
    if (!s.staffId || !s.expiresAt) return null;
    if (Date.now() >= s.expiresAt) { localStorage.removeItem(SESSION_KEY); return null; }
    return s;
  } catch { return null; }
}

function writeSession(staffId: string, expiresAt: number, activeMode: StaffRole | null) {
  try { localStorage.setItem(SESSION_KEY, JSON.stringify({ staffId, expiresAt, activeMode })); } catch {}
}

function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch {}
}

// Optional, synthetic development identity. There is deliberately no literal
// credential: local developers must supply VITE_DEV_STAFF_PIN in a non-prod
// environment. Vite replaces the whole branch with [] in production.
const DEV_STAFF_PIN = import.meta.env.DEV ? import.meta.env.VITE_DEV_STAFF_PIN : undefined;
const FALLBACK_STAFF: StaffMember[] =
  import.meta.env.DEV && /^\d{4,6}$/.test(DEV_STAFF_PIN || "")
    ? [{ id: "DEV001", name: "Development Admin", pin: DEV_STAFF_PIN, role: "admin", active: true } as StaffMember]
    : [];

/** 🚪 Exposed for the "Seed Staff" button in AdminPage. */
export const DOOR_STAFF_SEED: StaffMember[] = FALLBACK_STAFF;

/** Helper — collapse roles[] OR role to a Set for O(1) membership checks. */
function rolesOf(s: StaffMember): Set<StaffRole> {
  const list = s.roles && s.roles.length > 0 ? s.roles : [s.role];
  return new Set(list);
}

interface StaffContextValue {
  currentStaff: StaffMember | null;
  allStaff: StaffMember[];
  /** Legacy: log in by PIN only (used by AdminPage). Kept for back-compat. */
  login: (pin: string, preferMode?: StaffRole | null) => boolean;
  /**
   * Preferred: log in by exact staffId + PIN. Returns the matched staff on
   * success so the caller can decide if a mode-picker is needed.
   */
  loginByStaffId: (staffId: string, pin: string, preferMode?: StaffRole | null) => StaffMember | null;
  /**
   * 🆕 Path A (VITE_STAFF_AUTH=1) — server-verified login. The PIN is checked
   * by the staffLogin cloud function (hashed, throttled) and the tablet signs
   * in with a per-staff custom token. Returns the failure reason so the UI
   * can show server lockout timers.
   */
  loginByStaffIdServer: (staffId: string, pin: string, preferMode?: StaffRole | null) => Promise<ServerLoginResult>;
  /** 🆕 Path A — Boss-tile PIN-only server login (manager/admin staff only). */
  loginPinOnlyServer: (pin: string, preferMode?: StaffRole | null) => Promise<ServerLoginResult>;
  logout: () => void;
  isLoggedIn: boolean;
  /**
   * True if the current staff has ANY of the requested roles.
   * `admin` role implicitly satisfies every check (full access).
   */
  hasRole: (...roles: StaffRole[]) => boolean;
  verifyManagerPin: (pin: string) => StaffMember | null;
  /** ms remaining in current session (null when logged out). */
  sessionExpiresAt: number | null;

  // 🆕 2026-05-25 — Mode picker for multi-role users.
  /** The mode the user has chosen for this session, e.g. "captain". */
  activeMode: StaffRole | null;
  setActiveMode: (mode: StaffRole | null) => void;
  /** Number of distinct mode-roles this user has (door/captain/bar). */
  /** True iff staff has >1 mode roles and hasn't picked one yet. */
  needsModePicker: boolean;

  // 🆕 2026-05-25 — Idle re-PIN lock (does NOT reset 10hr absolute session).
  /** True when the screen is idle-locked and currentStaff must re-enter PIN. */
  isIdleLocked: boolean;
  /** Attempt to clear idle lock by re-entering currentStaff's PIN. */
  unlockIdle: (pin: string) => boolean;
  /** 🆕 Path A — server-verified idle unlock (VITE_STAFF_AUTH=1). */
  unlockIdleServer: (pin: string) => Promise<boolean>;
}

const StaffContext = createContext<StaffContextValue | null>(null);

/** Only door/captain/bar count as "modes" for picker purposes. Admin is full-access. */
const MODE_ROLES: StaffRole[] = ["hostess", "captain", "bartender"];

// 🆕 2026-06-05 v3.229 (Khushi) — When a staffer logs in via LoginPage they have
// ALREADY tapped a specific mode tile, so we honour that choice as the session's
// activeMode → the app-level ModePickerOverlay ("PICK YOUR MODE") never fires a
// redundant second pick. We only honour a preferred mode the staffer is actually
// allowed (their role, an admin's universal access, or the admin/boss tile for a
// manager). Otherwise we fall back to the legacy auto: single-mode users get
// their one mode; true multi-mode users (no explicit pick) still see the picker.
function resolveActiveMode(found: StaffMember, preferMode: StaffRole | null): StaffRole | null {
  const mine = rolesOf(found);
  const canBe = (m: StaffRole | null): m is StaffRole =>
    !!m && (
      mine.has(m) ||
      mine.has("admin") ||
      ((m === "admin" || m === "manager") && mine.has("manager"))
    );
  if (canBe(preferMode)) return preferMode;
  const modeRoles = Array.from(mine).filter((r) => MODE_ROLES.includes(r));
  return modeRoles.length === 1 ? modeRoles[0] : null;
}

export function StaffProvider({ children }: { children: ReactNode }) {
  const [currentStaff, setCurrentStaff] = useState<StaffMember | null>(null);
  const [sessionExpiresAt, setSessionExpiresAt] = useState<number | null>(null);
  const [activeMode, setActiveModeState] = useState<StaffRole | null>(null);
  const [firestoreStaff, setFirestoreStaff] = useState<StaffMember[]>([]);
  const [firestoreFailed, setFirestoreFailed] = useState(false);
  const [isIdleLocked, setIsIdleLocked] = useState(false);
  const [, setFirebaseSessionUid] = useState<string | null>(auth.currentUser?.uid || null);
  const fallbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const firebaseSessionUidRef = useRef<string | null>(auth.currentUser?.uid || null);
  // 🆕 v3.227 — latest staff in a ref so logout()/idle timers can read WHO is
  // logged in without re-creating their identity on every staff change.
  const currentStaffRef = useRef<StaffMember | null>(null);
  const logoutRef = useRef<() => void>(() => {});
  useEffect(() => { currentStaffRef.current = currentStaff; }, [currentStaff]);

  // Inbox data is private to a Firebase staff session, not merely to the
  // roster's staff id. Observe the session at provider scope so logout still
  // clears inbox caches after MessagingMode has unmounted.
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      const nextUid = user?.uid || null;
      if (
        firebaseSessionUidRef.current !== null &&
        firebaseSessionUidRef.current !== nextUid
      ) {
        clearAllInboxPerformanceCaches();
      }
      firebaseSessionUidRef.current = nextUid;
      // Keep consumers subscribed to the provider's context in sync with a
      // Firebase UID transition even when the roster staff id is unchanged.
      setFirebaseSessionUid(nextUid);
    });
    return unsubscribe;
  }, []);
  const auditAuth = useCallback((action: string, s: StaffMember | null, extra?: Record<string, unknown>) => {
    if (!s) return;
    logAudit({ action, staffId: s.id || "", staffName: s.name, staffRole: s.role, details: { ...(extra || {}) } }).catch(() => {});
  }, []);

  // 🩹 2026-07-04 (Boss PIN live bug) — heal an orphaned {pin}-only OWNER111
  // doc AT APP BOOT on every tablet, not just when the Boss→Staff card mounts:
  // subscribeToStaff orderBy("name") can't see a doc without `name`, so a
  // half-written rotation can leave an obsolete development seed live. One tiny read per
  // boot; fail-open inside the helper.
  useEffect(() => {
    if (!STAFF_AUTH_ENABLED) healOwnerStaffDoc("OWNER111").catch(() => {});
  }, []);

  useEffect(() => {
    // Strict production rules expose the full roster only to management.
    // Login/restoration use server-minted claims and do not need a roster read.
    if (STAFF_AUTH_ENABLED) {
      const roles = currentStaff ? rolesOf(currentStaff) : new Set<StaffRole>();
      if (!currentStaff || (!roles.has("admin") && !roles.has("manager"))) {
        setFirestoreStaff([]);
        setFirestoreFailed(true);
        return;
      }
    }
    let receivedData = false;
    fallbackTimer.current = setTimeout(() => {
      if (!receivedData) setFirestoreFailed(true);
    }, 3000);

    const unsub = subscribeToStaff((staff) => {
      receivedData = true;
      if (fallbackTimer.current) clearTimeout(fallbackTimer.current);
      setFirestoreStaff(staff);
      if (staff.length > 0) setFirestoreFailed(false);
    }, () => {
      if (fallbackTimer.current) clearTimeout(fallbackTimer.current);
      setFirestoreFailed(true);
    });
    return () => {
      unsub();
      if (fallbackTimer.current) clearTimeout(fallbackTimer.current);
    };
  // Re-subscribe after a management login; operational roles intentionally
  // never request the PII-bearing staff roster.
  }, [currentStaff]);

  // 🆕 2026-05-25 — MERGE Firestore staff with FALLBACK_STAFF roster.
  // Firestore wins on duplicate IDs (admin overrides take effect when Khushi
  // rotates a PIN), but the new HOD### roster ALWAYS exists even if Firestore
  // is empty/slow on a fresh tablet (fail-open per replit.md).
  const allStaff = (() => {
    if (firestoreStaff.length === 0 && !firestoreFailed) return [];  // still loading
    const byId = new Map<string, StaffMember>();
    for (const s of FALLBACK_STAFF) if (s.id) byId.set(s.id, s);
    // 🆕 2026-06-05 v3.228 — FIELD-merge Firestore over the seed roster (was a
    // full replace). Editing a seed staffer (e.g. an active-toggle or a role
    // change) writes only the changed keys to posStaff; a full replace would
    // drop the unwritten name/pin/active and break that staffer's login. Merging
    // keeps the fallback fields and overrides only what Firestore actually wrote.
    for (const s of firestoreStaff) {
      if (!s.id) continue;
      const base = byId.get(s.id);
      const merged = base ? { ...base, ...s } : { ...s };
      // If the Staff-Auth migration cleared the plaintext pin from Firestore
      // (pin → ""), keep the fallback seed pin so the dev preview stays usable.
      // On production (VITE_STAFF_AUTH=1) this field is never used for auth —
      // only the cloud-function hashed check matters there.
      if (base?.pin && !merged.pin) merged.pin = base.pin;
      // 🩹 2026-07-13 GHOST-STAFF FIX — incompleteFields marks fields the raw
      // Firestore doc lacked (see subscribeToStaff). For SEEDED staffers a
      // partial doc is normal (field-merge fills the gaps) → drop the marker.
      // For NON-seed rows it means a genuine ghost/malformed doc: normalize to
      // the SERVER's login semantics so the portal shows the truth —
      // staffLogin treats a missing `active` as ACTIVE and defaults the role.
      if (base) {
        delete merged.incompleteFields;
      } else if (merged.incompleteFields) {
        if (typeof (merged as { active?: unknown }).active !== "boolean") merged.active = true;
        if (!merged.role) merged.role = "hostess";
      }
      byId.set(s.id, merged);
    }
    return Array.from(byId.values());
  })();

  // Restore persisted presentation state. In production the Firebase custom
  // token (including its server-minted claims), never localStorage, supplies
  // identity and roles. activeMode remains a UI preference only.
  useEffect(() => {
    if (currentStaff) return;
    const s = readSession();
    if (!s) return;
    if (STAFF_AUTH_ENABLED) {
      let cancelled = false;
      void authReady.then(async () => {
        const user = auth.currentUser;
        if (!user || user.uid !== s.staffId) { clearSession(); return; }
        const token = await user.getIdTokenResult();
        const c = token.claims;
        if (cancelled) return;
        if (c.staffId !== s.staffId || typeof c.role !== "string" || typeof c.staffName !== "string") {
          clearSession();
          return;
        }
        const restored = {
          id: s.staffId,
          name: c.staffName,
          pin: "",
          role: c.role,
          roles: Array.isArray(c.roles) ? c.roles : undefined,
          active: true,
          canSettle: c.canSettle === true,
          canRedeem: c.canRedeem === true,
          canWalletScan: c.canRedeem === true,
          kdsAccess: typeof c.kdsAccess === "string" ? c.kdsAccess : undefined,
          menuAccess: c.menuAccess === true,
          eventsAccess: c.eventsAccess === true,
          canSettleBillDue: c.canSettleBillDue === true,
        } as StaffMember;
        setCurrentStaff(restored);
        setSessionExpiresAt(s.expiresAt);
        setActiveModeState(s.activeMode ?? null);
      }).catch(() => clearSession());
      return () => { cancelled = true; };
    }
    if (allStaff.length === 0) return;
    const found = allStaff.find((m) => m.id === s.staffId && m.active);
    if (found) {
      setCurrentStaff(found);
      setSessionExpiresAt(s.expiresAt);
      setActiveModeState(s.activeMode ?? null);
    } else {
      clearSession();
    }
    return undefined;
  }, [allStaff, currentStaff]);

  // 🆕 2026-07-03 (live bug: staffer set to BAR-only KDS but tablet still
  // showed kitchen chips) — currentStaff was a ONE-TIME snapshot from login /
  // session-restore; a Boss→Staff edit made AFTER that (kdsAccess, role,
  // canSettle…) never reached an already-logged-in tablet until re-login.
  // Keep the logged-in staffer synced with the LIVE roster: same id + still
  // active → refresh the object when its fields actually changed. Deliberately
  // does NOT log anyone out (missing/inactive row mid-shift = leave session
  // alone, fail-open — deactivation still blocks the NEXT login/restore).
  useEffect(() => {
    if (STAFF_AUTH_ENABLED) return;
    if (!currentStaff?.id || allStaff.length === 0) return;
    const live = allStaff.find((m) => m.id === currentStaff.id);
    if (!live || live.active === false) return;
    try {
      if (JSON.stringify(live) !== JSON.stringify(currentStaff)) setCurrentStaff(live);
    } catch { /* fail-open — keep the existing snapshot */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allStaff, currentStaff]);

  // Absolute 10-hr watchdog — boot out when window expires, even mid-session.
  useEffect(() => {
    if (!sessionExpiresAt) return;
    const ms = sessionExpiresAt - Date.now();
    if (ms <= 0) { clearAllInboxPerformanceCaches(); setCurrentStaff(null); setSessionExpiresAt(null); setActiveModeState(null); clearSession(); return; }
    const t = setTimeout(() => {
      clearAllInboxPerformanceCaches();
      setCurrentStaff(null);
      setSessionExpiresAt(null);
      setActiveModeState(null);
      setIsIdleLocked(false);
      clearSession();
    }, ms);
    return () => clearTimeout(t);
  }, [sessionExpiresAt]);

  // 🆕 2026-06-05 v3.227 — Idle/away FULL LOGOUT after 15 min (was a re-PIN
  // lock). Activity = pointer/keyboard/touch. A visibilitychange guard also
  // logs out if the tab was hidden/backgrounded past the window (covers
  // background-throttled timers — when the tablet returns we re-check elapsed).
  useEffect(() => {
    if (!currentStaff) return;
    let lastActive = Date.now();
    const resetIdle = () => {
      lastActive = Date.now();
      if (idleTimer.current) clearTimeout(idleTimer.current);
      idleTimer.current = setTimeout(() => logoutRef.current(), IDLE_LOGOUT_MS);
    };
    resetIdle();
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastActive >= IDLE_LOGOUT_MS) logoutRef.current();
      else resetIdle();
    };
    const events: Array<keyof WindowEventMap> = ["mousedown", "keydown", "touchstart", "pointerdown"];
    events.forEach((ev) => window.addEventListener(ev, resetIdle, { passive: true }));
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      events.forEach((ev) => window.removeEventListener(ev, resetIdle));
      document.removeEventListener("visibilitychange", onVisibility);
      if (idleTimer.current) clearTimeout(idleTimer.current);
    };
  }, [currentStaff]);

  const login = useCallback((pin: string, preferMode: StaffRole | null = null): boolean => {
    const found = allStaff.find((s) => s.pin === pin && s.active);
    if (found) {
      setCurrentStaff(found);
      if (found.id) {
        const exp = Date.now() + SESSION_TTL_MS;
        const chosen = resolveActiveMode(found, preferMode);
        writeSession(found.id, exp, chosen);
        setSessionExpiresAt(exp);
        setActiveModeState(chosen);
      }
      auditAuth("login", found, { via: "pin" });
      return true;
    }
    return false;
  }, [allStaff, auditAuth]);

  const loginByStaffId = useCallback((staffId: string, pin: string, preferMode: StaffRole | null = null): StaffMember | null => {
    const found = allStaff.find((s) => s.id === staffId && s.pin === pin && s.active);
    if (found) {
      setCurrentStaff(found);
      const exp = Date.now() + SESSION_TTL_MS;
      const chosen = resolveActiveMode(found, preferMode);
      writeSession(staffId, exp, chosen);
      setSessionExpiresAt(exp);
      setActiveModeState(chosen);
      setIsIdleLocked(false);
      auditAuth("login", found, { via: "id-pin" });
      return found;
    }
    return null;
  }, [allStaff, auditAuth]);

  // 🆕 Path A — shared session-commit for the server login paths.
  const commitServerLogin = useCallback((found: StaffMember, preferMode: StaffRole | null, via: string): void => {
    setCurrentStaff(found);
    const exp = Date.now() + SESSION_TTL_MS;
    const chosen = resolveActiveMode(found, preferMode);
    if (found.id) writeSession(found.id, exp, chosen);
    setSessionExpiresAt(exp);
    setActiveModeState(chosen);
    setIsIdleLocked(false);
    auditAuth("login", found, { via });
  }, [auditAuth]);

  const loginByStaffIdServer = useCallback(async (staffId: string, pin: string, preferMode: StaffRole | null = null): Promise<ServerLoginResult> => {
    const res = await serverStaffLogin(staffId.trim().toUpperCase(), pin);
    if (res.ok && res.staff) commitServerLogin(res.staff, preferMode, "server-id-pin");
    return res;
  }, [commitServerLogin]);

  const loginPinOnlyServer = useCallback(async (pin: string, preferMode: StaffRole | null = null): Promise<ServerLoginResult> => {
    const res = await serverPinOnlyManagerLogin(pin);
    if (res.ok && res.staff) commitServerLogin(res.staff, preferMode, "server-pin-only");
    return res;
  }, [commitServerLogin]);

  const setActiveMode = useCallback((mode: StaffRole | null) => {
    setActiveModeState(mode);
    if (currentStaff?.id && sessionExpiresAt) {
      writeSession(currentStaff.id, sessionExpiresAt, mode);
    }
  }, [currentStaff, sessionExpiresAt]);

  const logout = useCallback(() => {
    auditAuth("logout", currentStaffRef.current);
    clearAllInboxPerformanceCaches();
    setCurrentStaff(null);
    setSessionExpiresAt(null);
    setActiveModeState(null);
    setIsIdleLocked(false);
    clearSession();
    // 🔴 2026-05-25 (code review fix) — also nuke ALL legacy per-page session
    // keys that Captain/Bar/Door pages still read on mount. Without this,
    // a 5-wrong-PIN idle-lock logout (or any logout) would leave the
    // mode-page dashboards reachable because their local state was hydrated
    // from sessionStorage. Belt-and-suspenders security.
    try {
      const keys = [
        "hod_captain_auth", "hod_captain_name", "hod_cap_fails", "hod_cap_lock",
        "hod_bar_staff", "hod_bar_fails", "hod_bar_lock",
        "hod_door_auth", "hod_door_name", "hod_door_fails", "hod_door_lock",
      ];
      for (const k of keys) sessionStorage.removeItem(k);
    } catch {}
    // 🆕 Path A — drop the per-staff custom-token Firebase session and fall
    // back to anonymous so public reads keep working on the login screen.
    if (STAFF_AUTH_ENABLED) resetToAnonymous().catch(() => {});
  }, [auditAuth]);
  logoutRef.current = logout;

  const hasRole = useCallback((...roles: StaffRole[]): boolean => {
    if (!currentStaff) return false;
    const mine = rolesOf(currentStaff);
    if (mine.has("admin")) return true;  // admin = universal access
    return roles.some((r) => mine.has(r));
  }, [currentStaff]);

  const verifyManagerPin = useCallback((pin: string): StaffMember | null => {
    const found = allStaff.find((s) => {
      if (!s.active || s.pin !== pin) return false;
      const mine = rolesOf(s);
      return mine.has("manager") || mine.has("admin");
    });
    return found || null;
  }, [allStaff]);

  const unlockIdle = useCallback((pin: string): boolean => {
    if (!currentStaff) return false;
    if (currentStaff.pin === pin) {
      setIsIdleLocked(false);
      return true;
    }
    return false;
  }, [currentStaff]);

  // 🆕 Path A — idle unlock verified by the server (roster no longer carries
  // PINs under VITE_STAFF_AUTH=1).
  const unlockIdleServer = useCallback(async (pin: string): Promise<boolean> => {
    if (!currentStaff?.id) return false;
    const res = await serverVerifyPin(currentStaff.id, pin);
    if (res.ok) { setIsIdleLocked(false); return true; }
    return false;
  }, [currentStaff]);

  // Derived values for mode picker.
  // 🔄 2026-05-25 (Khushi fix) — Picker fires ONLY when the user has 2+
  // EXPLICIT mode roles (hostess/captain/bartender). Admin universality is
  // NOT auto-expanded into all-3-modes anymore — owners/admins should land
  // straight on /admin (via LoginPage auto-route) instead of being forced to
  // pick a floor mode they don't actually work.
  const modeRolesForCurrent: StaffRole[] = currentStaff
    ? Array.from(rolesOf(currentStaff)).filter((r) => MODE_ROLES.includes(r))
    : [];
  const needsModePicker = !!currentStaff && modeRolesForCurrent.length > 1 && activeMode === null;

  return (
    <StaffContext.Provider
      value={{
        currentStaff,
        allStaff,
        login,
        loginByStaffId,
        loginByStaffIdServer,
        loginPinOnlyServer,
        logout,
        isLoggedIn: !!currentStaff,
        hasRole,
        verifyManagerPin,
        sessionExpiresAt,
        activeMode,
        setActiveMode,
        needsModePicker,
        isIdleLocked,
        unlockIdle,
        unlockIdleServer,
      }}
    >
      {children}
    </StaffContext.Provider>
  );
}

export function useStaff(): StaffContextValue {
  const ctx = useContext(StaffContext);
  if (!ctx) throw new Error("useStaff must be used within StaffProvider");
  return ctx;
}
