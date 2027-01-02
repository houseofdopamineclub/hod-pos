import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  subscribeToVenueMenuTab,
  saveVenueMenuTab,
  logAudit,
  setMenuOverride,
  subscribeToMenuOverrides,
  menuOverrideKey,
} from "@/lib/firestore";
import {
  VENUE_MENU_TAB_LABELS,
  VENUE_MENU_TAB_ORDER,
  defaultVenueMenuTab,
  type VenueMenuTabId,
  type VenueMenuCategory,
  type VenueMenuItem,
  type VenueMenuTab,
} from "@/lib/venue-menu";
import { sha256 } from "@/lib/firestore-hod";
import { checkManagerPin } from "@/lib/manager-pin";
import { createNyeMenu } from "@/lib/nye-menu.js";
const packages = createNyeMenu().packages;
const isPackage = (name:string) => packages.some(p => p.n === name);
import { HOD_MENU_ITEMS } from "@/lib/hod-menu";
import type { StaffMember, MenuOverride } from "@/lib/types";
import { centeredTextPrompt, centeredConfirm } from "@/lib/centered-ui";
import MenuPhotoDialog from "@/components/menu-photos/MenuPhotoDialog";
import BulkPhotoReview from "@/components/menu-photos/BulkPhotoReview";
import PeakPricePanel from "@/components/PeakPricePanel";
import { getCachedPeakPricing } from "@/lib/firestore";
import { isPeakActive } from "@/lib/peak-pricing";
import { serverNow } from "@/lib/server-clock";
import {
  withPhoto, withoutPhoto, locateItem, newPhotoId, sameJson,
  decideRemoteSnapshot, snapshotPhotoTarget, resolvePhotoTarget, type PhotoTargetSnapshot,
} from "@/lib/menu-photo-model";

// Same ROTATING manager PIN gate used elsewhere in AdminPage (owner-settable,
// lib/manager-pin.ts).
// 🆕 2026-07-02 (Khushi: "pushing LOTS of items to rooftop — PIN per item is
// painful, and kill the browser prompt") — the window.prompt PIN is replaced by
// a Gumroad-styled in-app modal (see PinModal below), and a correct PIN now
// UNLOCKS this page's PIN gates for 5 minutes so bulk toggling (rooftop
// routing, OOS sweeps) asks ONCE. Every individual change still writes its own
// audit log entry — the session only skips re-typing, never the audit trail.
const PIN_UNLOCK_MS = 5 * 60_000;

interface Props {
  currentStaff: StaffMember | null;
}

// 🆕 2026-06-08 v3.240 — FULL Gumroad light restyle (cream/white, bold 2px black
// borders, pink #FF90E8 / orange #FF5733 / teal #23A094 accents, bold uppercase)
// so MENU mode matches Door & Captain. ALL logic/handlers are unchanged — only
// the inline styles changed.
const INK = "#000";
const PINK = "#FF90E8";
const ORANGE = "#FF5733";
const TEAL = "#23A094";
const RED = "#E11900";

export default function MenuEditor({ currentStaff }: Props) {
  const [tabId, setTabId] = useState<VenueMenuTabId>("food");
  const [remote, setRemote] = useState<VenueMenuTab | null>(null);
  // Local working copy — edits live here until "Publish" writes them back.
  const [draft, _setDraftState] = useState<VenueMenuCategory[]>([]);
  // 🆕 Race guard — draftRef updates SYNCHRONOUSLY on every edit (so a remote
  // snapshot arriving in the same tick can't see a stale "clean" draft), and
  // baseline = the server version the draft was loaded from (never silently
  // replaced by a remote publish while the draft is dirty).
  const draftRef = useRef<VenueMenuCategory[]>([]);
  const baselineRef = useRef<VenueMenuCategory[]>([]);
  const baselineExistsRef = useRef(false);
  // Our own in-flight publish: its snapshot echo can land BEFORE saveVenueMenuTab
  // resolves, and must re-base (not be flagged as a foreign conflict).
  const pendingPublishRef = useRef<VenueMenuCategory[] | null>(null);
  const [baseline, setBaselineState] = useState<VenueMenuCategory[]>([]);
  const [conflict, setConflict] = useState<VenueMenuTab | "deleted" | null>(null);
  const setDraft = (u: VenueMenuCategory[] | ((d: VenueMenuCategory[]) => VenueMenuCategory[])) => {
    const next = typeof u === "function" ? u(draftRef.current) : u;
    draftRef.current = next;
    _setDraftState(next);
  };
  const adoptServer = (cats: VenueMenuCategory[], exists: boolean) => {
    baselineRef.current = deepClone(cats);
    baselineExistsRef.current = exists;
    setBaselineState(baselineRef.current);
    setDraft(deepClone(cats));
    setConflict(null);
  };
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string>("");
  const [loaded, setLoaded] = useState(false);
  // 🆕 2026-06-14 v3.288 — live posMenuOverrides, the AUTHORITATIVE out-of-stock
  // source every OTHER mode (Bar/Captain/customer) reads. The venueMenu `oos`
  // draft flag is in-memory until PUBLISH, so without merging this the editor
  // showed an item back "IN STOCK" on re-entry even though the override (and
  // every other mode) still had it OUT. Keyed by name-slug (menuItemId).
  const [overrides, setOverrides] = useState<Record<string, MenuOverride>>({});

  // 🆕 2026-07-02 — Gumroad-styled in-app Manager PIN modal (replaces the ugly
  // browser prompt) + a 5-minute unlock session so bulk work asks PIN once.
  const [pinReq, setPinReq] = useState<{ reason: string } | null>(null);
  const [pinVal, setPinVal] = useState("");
  const [pinErr, setPinErr] = useState("");
  const [pinBusy, setPinBusy] = useState(false);
  const pinResolveRef = useRef<((ok: boolean) => void) | null>(null);
  const pinUnlockedUntilRef = useRef(0);

  // 🆕 In-app Gumroad notice popup — replaces every raw browser alert() in
  // this page ("An embedded page says…" looked broken/ugly to Khushi).
  // Non-blocking (all former alerts were terminal or fire-and-forget).
  const [notice, setNotice] = useState<{ title: string; body: string; tone: "ok" | "warn" | "err" } | null>(null);
  const showNotice = (tone: "ok" | "warn" | "err", title: string, body: string) =>
    setNotice({ tone, title, body });

  // Unmount safety: resolve any pending PIN promise as "cancelled" so an
  // awaiting caller never hangs if the user navigates away mid-prompt.
  useEffect(() => () => {
    if (pinResolveRef.current) { pinResolveRef.current(false); pinResolveRef.current = null; }
  }, []);

  // 🆕 2026-07-02 (Khushi: "how do I select MULTIPLE items and push to rooftop?")
  // — SELECT mode on FOOD/LIQUOR/NAB: tick many items, then one tap (+ one PIN,
  // covered by the 5-min session) updates their rooftop kitchen/bar routing.
  const [selectMode, setSelectMode] = useState(false);
  const [selectedNames, setSelectedNames] = useState<Set<string>>(new Set());
  const [bulkRtBusy, setBulkRtBusy] = useState(false);
  // Menu photos — both flows write DRAFT photo fields only; Publish stays the authority.
  const [photoFor, setPhotoFor] = useState<{ snap: PhotoTargetSnapshot; item: VenueMenuItem; cat: string } | null>(null);
  const [bulkPhotosOpen, setBulkPhotosOpen] = useState(false);

  const toggleSelected = (name: string) => {
    setSelectedNames((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name); else next.add(name);
      return next;
    });
  };

  const exitSelectMode = () => { setSelectMode(false); setSelectedNames(new Set()); };

  const bulkSetRooftop = async (goingRt: boolean) => {
    if (bulkRtBusy) return;
    const isDrinkRouting = tabId === "liquor" || tabId === "nab";
    const names = Array.from(selectedNames);
    if (names.length === 0) { showNotice("warn", "NOTHING SELECTED", "Select at least one item first — tap the checkboxes."); return; }
    if (!(await requireManagerPin(
      `${goingRt
        ? (isDrinkRouting ? "ENABLE ROOFTOP BAR" : "ROUTE TO ROOFTOP KITCHEN")
        : (isDrinkRouting ? "ROUTE BACK TO FIRST FLOOR BAR" : "ROUTE BACK TO MAIN KITCHEN")
      }: ${names.length} ITEM${names.length > 1 ? "S" : ""}`
    ))) return;
    setBulkRtBusy(true);
    let ok = 0, fail = 0, skipped = 0;
    const failedNames: string[] = [];
    for (const name of names) {
      const already = isDrinkRouting
        ? (overrides[menuOverrideKey(name)]?.rtBar ?? isPackage(name))
        : !!overrides[menuOverrideKey(name)]?.rtKitchen;
      if (already === goingRt) { skipped++; continue; }
      try {
        await setMenuOverride(name, {
          ...(isDrinkRouting ? { rtBar: goingRt } : { rtKitchen: goingRt }),
          updatedBy: currentStaff?.name || "menu-editor",
        });
        if (currentStaff) {
          await logAudit({
            action: isDrinkRouting
              ? (goingRt ? "menu_route_rooftop_bar" : "menu_route_default_bar")
              : (goingRt ? "menu_route_rooftop_kitchen" : "menu_route_main_kitchen"),
            staffId: currentStaff.id || "",
            staffName: currentStaff.name,
            staffRole: currentStaff.role,
            details: { itemName: name, source: "menu_editor_bulk" },
          });
        }
        ok++;
      } catch {
        fail++; failedNames.push(name);
      }
    }
    setBulkRtBusy(false);
    const dest = goingRt ? "ROOFTOP" : (isDrinkRouting ? "FIRST FLOOR" : "MAIN");
    if (fail > 0) {
      // Fail-open: keep only the failed ones selected so a retry is one tap.
      setSelectedNames(new Set(failedNames));
      showNotice("warn", `${fail} FAILED — TAP AGAIN TO RETRY`,
        `${ok} moved to ${dest}, ${skipped} already there.\n\nFailed:\n${failedNames.join(", ")}\n\nThey stay selected — tap the button again to retry.`);
    } else {
      showNotice("ok", `${ok} ITEM${ok !== 1 ? "S" : ""} → ${dest} ${isDrinkRouting ? "BAR" : "KITCHEN"}`,
        `${skipped ? `${skipped} already there. ` : ""}Live on all tablets in under 2 seconds — no Publish needed.`);
      exitSelectMode();
    }
  };

  const requireManagerPin = (reason: string): Promise<boolean> => {
    if (Date.now() < pinUnlockedUntilRef.current) return Promise.resolve(true);
    // If a stale request is somehow still open, cancel it before starting anew.
    if (pinResolveRef.current) { pinResolveRef.current(false); pinResolveRef.current = null; }
    setPinVal(""); setPinErr(""); setPinBusy(false);
    setPinReq({ reason });
    return new Promise<boolean>((res) => { pinResolveRef.current = res; });
  };

  const closePinModal = (ok: boolean) => {
    const res = pinResolveRef.current;
    pinResolveRef.current = null;
    setPinReq(null); setPinVal(""); setPinErr(""); setPinBusy(false);
    if (res) res(ok);
  };

  const submitPin = async () => {
    if (pinBusy) return;
    const entered = pinVal.trim();
    if (!entered) { setPinErr("ENTER THE 4-DIGIT PIN."); return; }
    setPinBusy(true);
    try {
      if (!(await checkManagerPin(entered))) { setPinErr("❌ WRONG MANAGER PIN — TRY AGAIN."); setPinVal(""); setPinBusy(false); return; }
      pinUnlockedUntilRef.current = Date.now() + PIN_UNLOCK_MS;
      closePinModal(true);
    } catch {
      setPinErr("⚠ PIN CHECK FAILED — TRY AGAIN.");
      setPinBusy(false);
    }
  };

  // Subscribe to current tab. Whenever the remote doc changes we reset the
  // draft to it — the editor explicitly does NOT try to merge concurrent
  // edits (rare here, single-manager workflow) and instead trusts last write.
  useEffect(() => {
    setLoaded(false);
    setMessage("");
    let first = true;
    const unsub = subscribeToVenueMenuTab(tabId, (t) => {
      setRemote(t);
      const incoming = t ? (t.categories || []) : defaultVenueMenuTab(tabId).categories;
      if (first) { first = false; adoptServer(incoming, !!t); setLoaded(true); return; }
      if (t && pendingPublishRef.current && sameJson(incoming, pendingPublishRef.current)) {
        baselineRef.current = deepClone(incoming); baselineExistsRef.current = true;
        setBaselineState(baselineRef.current); setConflict(null);
        return;
      }
      const decision = decideRemoteSnapshot(draftRef.current, baselineRef.current, incoming);
      if (decision === "adopt") adoptServer(incoming, !!t);
      else if (decision === "conflict") setConflict(t || "deleted");
      else { baselineExistsRef.current = !!t || baselineExistsRef.current; setConflict(null); }
    });
    return unsub;
  }, [tabId]);

  // Authoritative OOS feed — independent of the per-tab venueMenu draft so the
  // displayed IN STOCK / OUT badge always reflects what Bar/Captain see.
  useEffect(() => subscribeToMenuOverrides(setOverrides), []);

  // 🆕 2026-06-18 v3.311 (Khushi) — FALSE "unsaved changes" prompt fix. The
  // baseline must mirror exactly what `draft` is loaded from: the remote doc
  // when it exists, otherwise the SEEDED DEFAULT for the tab. Previously this
  // compared against `[]` whenever a tab had never been published (remote ===
  // null), so the seeded-default draft always looked "dirty" and switching
  // away from NAB/SMOKE (and any other unpublished tab) always triggered the
  // "Discard them and switch tabs?" confirm even with zero edits. Now `dirty`
  // is true ONLY when the user has genuinely changed the draft.
  const dirty = loaded && !sameJson(draft, baseline);

  // ── Mutators ─────────────────────────────────────────────────────────
  const updateItem = (ci: number, ii: number, patch: Partial<VenueMenuItem>) => {
    setDraft((d) => {
      const next = deepClone(d);
      next[ci].items[ii] = { ...next[ci].items[ii], ...patch };
      return next;
    });
  };
  const applyPhotoByKey = (key: string, url: string, fit: "cover" | "contain"): boolean => {
    const loc = locateItem(draftRef.current, key);
    if (!loc) return false;
    setDraft((d) => {
      const next = deepClone(d);
      next[loc.ci].items[loc.ii] = withPhoto(next[loc.ci].items[loc.ii], url, fit, newPhotoId);
      return next;
    });
    return true;
  };
  // Single-item dialog: re-resolve by category+name and reject if the item was
  // renamed/repriced/re-photographed/removed while the dialog/upload was open.
  const applyPhotoToSnapshot = (snap: PhotoTargetSnapshot, mutate: (it: VenueMenuItem) => VenueMenuItem): boolean => {
    const loc = resolvePhotoTarget(draftRef.current, snap);
    if (!loc) {
      showNotice("warn", "PHOTO NOT APPLIED", `"${snap.n}" changed or was removed while the photo dialog was open, so nothing was attached. Reopen the photo button on the correct row.`);
      return false;
    }
    setDraft((d) => {
      const next = deepClone(d);
      next[loc.ci].items[loc.ii] = mutate(next[loc.ci].items[loc.ii]);
      return next;
    });
    return true;
  };
  const deleteItem = async (ci: number, ii: number) => {
    const item = draft[ci].items[ii];
    if (!(await centeredConfirm("DELETE ITEM", `Delete "${item.n}" from ${draft[ci].cat}?`, "YES", "CANCEL", true))) return;
    setDraft((d) => {
      const next = deepClone(d);
      next[ci].items.splice(ii, 1);
      return next;
    });
  };
  const addItem = (ci: number) => {
    const isFood = tabId === "food";
    const isDrink = tabId === "liquor" || tabId === "nab";
    setDraft((d) => {
      const next = deepClone(d);
      next[ci].items.push({
        n: "New item",
        p: 0,
        t: isFood ? "food" : "drink",
        alc: tabId === "liquor",
        ...(isFood ? { v: true } : {}),
        ...(isDrink ? {} : {}),
      });
      return next;
    });
  };
  const renameCategory = async (ci: number) => {
    const next = await centeredTextPrompt("RENAME CATEGORY", "Rename category", { brutalist: true, defaultValue: draft[ci].cat });
    if (next === null) return;
    const trimmed = next.trim();
    if (!trimmed) return;
    setDraft((d) => {
      const out = deepClone(d);
      out[ci].cat = trimmed;
      return out;
    });
  };
  const deleteCategory = async (ci: number) => {
    if (!(await centeredConfirm("DELETE CATEGORY", `Delete entire category "${draft[ci].cat}" and its ${draft[ci].items.length} items?`, "YES", "CANCEL", true))) return;
    setDraft((d) => {
      const out = deepClone(d);
      out.splice(ci, 1);
      return out;
    });
  };
  const addCategory = async () => {
    const name = await centeredTextPrompt("NEW CATEGORY", "New category name (e.g. Cigarettes, Hookah, Mocktails)", { brutalist: true });
    if (!name) return;
    if (/^signature\s+combos?$/i.test(name.trim())) {
      if (tabId !== "liquor") { showNotice("warn", "OPEN LIQUOR", "Select Liquor, then Add Category → Signature Combo."); return; }
      const found = draft.find(c => c.cat.trim().toLowerCase() === "signature combo");
      const missing = packages.filter(p => !found?.items.some(i => i.n === p.n));
      setSearch("Signature Combo");
      if (!missing.length) { showNotice("warn", "ALREADY ADDED", "All four packages are already listed."); return; }
      const category = {cat:"Signature Combo",items:[...(found?.items || []), ...missing.map(p=>({...p}))]};
      setDraft(d => found ? d.map(c=> c===found ? category : c) : [category,...d]);
      return;
    }
    setDraft((d) => [...d, { cat: name.trim(), items: [] }]);
  };
  const restoreDefaults = async () => {
    if (!(await centeredConfirm(
      "RESTORE DEFAULTS",
      `Restore the default ${VENUE_MENU_TAB_LABELS[tabId]} menu? This wipes the current draft and seeds it from the canonical hardcoded list. You still have to Publish to push it live.`,
      "YES", "CANCEL", true
    ))) return;
    setDraft(deepClone(defaultVenueMenuTab(tabId).categories));
  };

  const publish = async () => {
    if (conflict) { showNotice("err", "PUBLISH BLOCKED — MENU CHANGED", "Another device published this tab after you started editing. Use the banner: DISCARD MY DRAFT & LOAD LATEST, then redo your edits. Your draft is kept until you choose."); return; }
    const itemCount = draft.reduce((n, c) => n + c.items.length, 0);
    // Sanity: catch obviously bad prices BEFORE the manager-PIN prompt.
    for (const c of draft) {
      for (const it of c.items) {
        if (isPackage(it.n) && (tabId !== "liquor" || c.cat !== "Signature Combo" || !Number.isSafeInteger(it.p) || it.p < 1 || c.items.filter(i=>i.n===it.n).length!==1)) {
          showNotice("err", "CHECK SIGNATURE COMBO", "Keep each package in Liquor → Signature Combo with a positive whole-rupee price, listed once."); return;
        }
        if (!it.n.trim()) { showNotice("err", "CAN'T PUBLISH", `Item with empty name in "${c.cat}". Fix or delete it.`); return; }
        if (!isFinite(it.p) || it.p < 0) { showNotice("err", "CAN'T PUBLISH", `"${it.n}" has an invalid price (${it.p}).`); return; }
      }
    }
    if (!(await requireManagerPin(
      `PUBLISH ${VENUE_MENU_TAB_LABELS[tabId]} menu — ${draft.length} categories, ${itemCount} items, live to hodclub.in immediately.`
    ))) return;
    setSaving(true);
    setMessage("");
    // 🆕 2026-07-17 (owner: MENU LOG) — per-item DIFF vs the live server copy so
    // the audit row says WHAT changed, not just counts. Keyed by "category|name";
    // a rename shows as DEL + ADD (indistinguishable from delete+add by design).
    // Capped at 60 entries so one giant restore can't blow the 1MB doc limit.
    const changes: string[] = [];
    try {
      const base = new Map<string, number>();
      const basePhoto = new Map<string, string>();
      for (const c of (baselineExistsRef.current ? baselineRef.current : [])) for (const it of c.items) { base.set(`${c.cat}|${it.n}`, it.p); basePhoto.set(`${c.cat}|${it.n}`, it.imageUrl || ""); }
      const seen = new Set<string>();
      for (const c of draft) for (const it of c.items) {
        const k = `${c.cat}|${it.n}`;
        seen.add(k);
        if (!base.has(k)) changes.push(`ADD ${it.n} ₹${it.p} (${c.cat})`);
        else if (base.get(k) !== it.p) changes.push(`PRICE ${it.n}: ₹${base.get(k)} → ₹${it.p} (${c.cat})`);
        if (base.has(k) && (basePhoto.get(k) || "") !== (it.imageUrl || "")) changes.push(`PHOTO ${it.imageUrl ? (basePhoto.get(k) ? "REPLACED" : "ADDED") : "REMOVED"} ${it.n} (${c.cat})`);
      }
      for (const [k, p] of base) if (!seen.has(k)) {
        const [cat, n] = [k.slice(0, k.indexOf("|")), k.slice(k.indexOf("|") + 1)];
        changes.push(`DEL ${n} ₹${p} (${cat})`);
      }
    } catch { /* diff is best-effort — publish must never fail because of it */ }
    try {
      const publishing = deepClone(draftRef.current);
      pendingPublishRef.current = publishing;
      await saveVenueMenuTab(tabId, publishing, currentStaff?.name || "admin", {
        expectedCategories: baselineExistsRef.current ? baselineRef.current : null,
      });
      baselineRef.current = publishing;
      baselineExistsRef.current = true;
      setBaselineState(publishing);
      if (currentStaff) {
        await logAudit({
          action: "venue_menu_published",
          staffId: currentStaff.id || "",
          staffName: currentStaff.name,
          staffRole: currentStaff.role,
          details: {
            tabId, categoryCount: draft.length, itemCount,
            changeCount: changes.length,
            changes: changes.slice(0, 60),
            ...(changes.length > 60 ? { changesTruncated: true } : {}),
          },
        });
      }
      setMessage(`✅ Published ${itemCount} items to ${VENUE_MENU_TAB_LABELS[tabId]} — live on hodclub.in.`);
    } catch (e: any) {
      if (e?.code === "menu-conflict") {
        setConflict(remote || "deleted");
        setMessage("❌ Not published — this tab changed on another device. Your draft is kept. Discard & load latest, then redo edits.");
      } else setMessage(`❌ Publish failed: ${e?.message || e}`);
    }
    pendingPublishRef.current = null;
    setSaving(false);
  };

  // 🆕 2026-06-16 (Khushi) — BULK DISCOUNT moved here from Boss → OOS/Discount tab.
  // Applies one %/clear to ALL menu items across EVERY tab — identical behaviour to
  // the old AdminPage bulk button (scope = the entire HOD_MENU_ITEMS list). OOS items
  // auto-skip; writes posMenuOverrides → live-syncs to Captain, Bar & hodclub.in.
  const setBulkDiscount = async () => {
    const targetItems = HOD_MENU_ITEMS.filter(i => !isPackage(i.name));
    const scopeLabel = `ALL ${targetItems.length} menu items`;
    const input = await centeredTextPrompt(
      "BULK DISCOUNT",
      `💰 BULK DISCOUNT — apply to ${scopeLabel}\n\n` +
      `Enter percent like "10%" or "20%" (max 50%).\n` +
      `Empty / "0" / "clear" to REMOVE discount from all these items.\n\n` +
      `⚠ This OVERWRITES any existing per-item discounts on these items.`,
      { brutalist: true, defaultValue: "10%" }
    );
    if (input === null) return;
    const trimmed = input.trim().toLowerCase();
    let discountPercent: number | undefined;
    let clearing = false;
    if (trimmed === "" || trimmed === "0" || trimmed === "clear") {
      clearing = true;
    } else {
      const raw = trimmed.endsWith("%") ? trimmed.slice(0, -1) : trimmed;
      const n = parseFloat(raw);
      if (!isFinite(n) || n <= 0) { showNotice("err", "INVALID PERCENT", "Enter a number like 20 or 20%."); return; }
      if (n > 50) { showNotice("err", "CAPPED AT 50%", "Bulk discount can't exceed 50%."); return; }
      discountPercent = Math.round(n * 100) / 100;
      // 🆕 2026-12-09 (owner) — Happy Hour (bulk discount) and PEAK PRICE never
      // run together. Clearing is always allowed.
      if (isPeakActive(getCachedPeakPricing(), serverNow())) {
        showNotice("err", "PEAK PRICE IS RUNNING", "A bulk discount can't start while peak price is running. Switch PEAK PRICE off first (top of this page).");
        return;
      }
    }
    const reason = await centeredTextPrompt(
      "DISCOUNT REASON",
      `📝 REASON FOR THIS BULK ${clearing ? "CLEAR" : "DISCOUNT"}?\n` +
      `(E.g. HAPPY HOUR 6-9PM, FRIDAY SPECIAL, FESTIVAL, MGMT CALL)`,
      { brutalist: true, defaultValue: clearing ? "BULK CLEAR" : "HAPPY HOUR" }
    );
    if (reason === null) return;
    if (!(await requireManagerPin(
      `BULK ${clearing ? "CLEAR DISCOUNT" : `SET ${discountPercent}% DISCOUNT`} on ${scopeLabel}`
    ))) return;
    let ok = 0, fail = 0, skipped = 0;
    for (const item of targetItems) {
      const key = menuOverrideKey(item.name);
      const current = overrides[key];
      if (current?.outOfStock) { skipped++; continue; }
      try {
        await setMenuOverride(item.name, {
          outOfStock: current?.outOfStock || false,
          discountPercent: clearing ? 0 : discountPercent,
          discountAmount: 0,
          discountReason: clearing ? "" : (reason.trim() || "BULK DISCOUNT"),
          updatedBy: currentStaff?.name || "admin",
        });
        ok++;
      } catch (e) {
        console.error("[bulk discount] failed for", item.name, e);
        fail++;
      }
    }
    if (currentStaff) {
      await logAudit({
        action: "menu_discount_set",
        staffId: currentStaff.id || "", staffName: currentStaff.name, staffRole: currentStaff.role,
        details: {
          bulk: true, scope: "all",
          discountPercent: clearing ? 0 : discountPercent,
          reason: reason.trim(), itemCount: ok, failCount: fail, oosSkipped: skipped,
        },
      });
    }
    showNotice(fail > 0 ? "warn" : "ok",
      `BULK ${clearing ? "CLEAR" : "DISCOUNT"} DONE`,
      `• Applied: ${ok} items\n` +
      `• Skipped (out of stock): ${skipped}\n` +
      (fail > 0 ? `• ⚠ Failed: ${fail} — run it again to retry\n` : "") +
      `\nLive-syncing to Captain, Bar & hodclub.in now.`);
  };

  // ── Filter for the search box ────────────────────────────────────────
  const q = search.trim().toLowerCase();
  const visible = q
    ? draft
        .map((c) => ({ ...c, items: c.items.filter((it) => it.n.toLowerCase().includes(q) || c.cat.toLowerCase().includes(q)) }))
        .filter((c) => c.items.length > 0)
    : draft;

  // Belt-and-braces role gate (declared AFTER all hooks so React's hook order
  // stays stable across renders). Parent MenuMode/AdminPage already enforces
  // access at the page level — this is a defence-in-depth fallback if the role
  // ever changes mid-session.
  // 🆕 2026-07-12 (Khushi FIX) — honour the per-staff "Menu access" toggle AND
  // the multi-role roles[] array (previously only the primary `role` string was
  // checked, so a bartender+captain with menuAccess=true was wrongly blocked).
  const allowedMenu = (() => {
    if (!currentStaff) return true; // parent gates handle the not-logged-in case
    const rs = currentStaff.roles && currentStaff.roles.length > 0 ? currentStaff.roles : [currentStaff.role];
    return rs.includes("admin") || rs.includes("manager") || !!currentStaff.menuAccess;
  })();
  if (!allowedMenu) {
    return (
      <div className="p-6 text-center rounded-lg" style={{ background: "#fff", border: `2px solid ${INK}`, color: RED, fontWeight: 800 }}>
        🔒 Menu Editor is restricted to admin / manager roles or staff with Menu access.
      </div>
    );
  }

  return (
    <div>
      {/* 🆕 2026-12-09 (owner) — PEAK PRICE settings */}
      <PeakPricePanel currentStaff={currentStaff} overrides={overrides} requireManagerPin={requireManagerPin} showNotice={showNotice} />
      {/* Tab selector */}
      <div className="flex gap-2 mb-3 flex-wrap">
        {VENUE_MENU_TAB_ORDER.map((t) => (
          <button
            key={t}
            onClick={async () => {
              if (dirty && !(await centeredConfirm("UNSAVED CHANGES", "You have unsaved changes. Discard them and switch tabs?", "YES", "CANCEL", true))) return;
              // Selections never carry across tabs; food and drink routing use
              // different override fields and must not be mixed.
              exitSelectMode();
              setTabId(t);
            }}
            className="px-4 py-2 rounded-lg text-sm"
            style={{
              background: tabId === t ? INK : "#fff",
              color: tabId === t ? "#fff" : INK,
              border: `2px solid ${INK}`,
              fontWeight: 900,
              letterSpacing: 0.4,
              textTransform: "uppercase",
            }}>
            {VENUE_MENU_TAB_LABELS[t]}
          </button>
        ))}
      </div>

      {/* Action bar */}
      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <input
          type="text"
          placeholder="Search items / categories..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="px-3 py-2 rounded text-sm flex-1 min-w-[200px]"
          style={{ background: "#fff", border: `2px solid ${INK}`, color: INK, fontWeight: 600 }}
        />
        <button
          onClick={addCategory}
          className="px-3 py-2 rounded text-xs"
          style={{ background: PINK, border: `2px solid ${INK}`, color: INK, fontWeight: 900, letterSpacing: 0.3, textTransform: "uppercase" }}>
          + Add Category
        </button>
        <button
          onClick={restoreDefaults}
          className="px-3 py-2 rounded text-xs"
          style={{ background: "#fff", color: INK, border: `2px solid ${INK}`, fontWeight: 800, letterSpacing: 0.3, textTransform: "uppercase" }}>
          ↺ Restore Defaults
        </button>
        <button
          onClick={setBulkDiscount}
          className="px-3 py-2 rounded text-xs"
          style={{ background: "#F2C744", color: INK, border: `2px solid ${INK}`, fontWeight: 900, letterSpacing: 0.3, textTransform: "uppercase" }}>
          💰 Bulk Discount — All {HOD_MENU_ITEMS.length} Items
        </button>
        {(tabId === "food" || tabId === "liquor" || tabId === "nab") && (
          <button
            onClick={() => (selectMode ? exitSelectMode() : setSelectMode(true))}
            className="px-3 py-2 rounded text-xs"
            style={{
              background: selectMode ? INK : PINK,
              color: selectMode ? "#fff" : INK,
              border: `2px solid ${INK}`,
              fontWeight: 900, letterSpacing: 0.3, textTransform: "uppercase",
            }}>
            {selectMode
              ? "✕ Exit Select"
              : tabId === "food" ? "☑ Select Items → Rooftop" : "☑ Select Drinks → RT Bar"}
          </button>
        )}
        <button
          data-testid="button-bulk-photos"
          onClick={() => setBulkPhotosOpen(true)}
          disabled={!loaded || saving}
          className="px-3 py-2 rounded text-xs"
          title="Bulk ZIP photo upload — matches items on THIS tab only"
          style={{ background: "#fff", color: INK, border: `2px solid ${INK}`, fontWeight: 900, letterSpacing: 0.3, textTransform: "uppercase", minHeight: 36 }}>
          Bulk Photos (ZIP) — {VENUE_MENU_TAB_LABELS[tabId]} tab only
        </button>
        <button
          onClick={publish}
          disabled={!dirty || saving || !!conflict}
          className="px-4 py-2 rounded text-sm"
          style={{
            background: dirty && !saving ? TEAL : "#E8E8E2",
            color: dirty && !saving ? "#fff" : "#9A9A93",
            border: `2px solid ${dirty && !saving ? INK : "#CFCFC8"}`,
            fontWeight: 900,
            letterSpacing: 0.4,
            textTransform: "uppercase",
            cursor: dirty && !saving ? "pointer" : "not-allowed",
          }}>
          {saving ? "Publishing..." : dirty ? "💾 PUBLISH" : "✓ Saved"}
        </button>
      </div>

      <div className="text-xs mb-3" style={{ color: "#3D3D3D", fontWeight: 600 }}>
        💡 Edits stay local until you tap PUBLISH. Manager PIN required.
        Live on hodclub.in within seconds of publish (Firestore listener).
        {remote?.updatedBy && (
          <span> · Last published by <b style={{ color: INK }}>{remote.updatedBy}</b>.</span>
        )}
        {!remote && loaded && (
          <span style={{ color: ORANGE, fontWeight: 800 }}> · This tab has never been published — current view is the seeded default.</span>
        )}
      </div>

      {/* 🆕 Bulk rooftop action bar — sticky while selecting */}
      {selectMode && (tabId === "food" || tabId === "liquor" || tabId === "nab") && (
        <div className="sticky top-0 z-10 flex items-center gap-2 mb-3 p-3 rounded-lg flex-wrap"
          style={{ background: "#FFFDF5", border: `3px solid ${INK}`, boxShadow: `4px 4px 0 ${INK}` }}>
          <span style={{ fontWeight: 900, color: INK, fontSize: 14, textTransform: "uppercase" }}>
            ☑ {selectedNames.size} selected
          </span>
          <button
            onClick={() => void bulkSetRooftop(true)}
            disabled={bulkRtBusy || selectedNames.size === 0}
            className="px-4 py-2 rounded text-xs"
            style={{
              background: selectedNames.size === 0 || bulkRtBusy ? "#E8E8E2" : PINK,
              color: selectedNames.size === 0 || bulkRtBusy ? "#9A9A93" : INK,
              border: `2px solid ${selectedNames.size === 0 || bulkRtBusy ? "#CFCFC8" : INK}`,
              fontWeight: 900, textTransform: "uppercase",
            }}>
            {bulkRtBusy
              ? "Saving…"
              : tabId === "food"
                ? `🍕 Push ${selectedNames.size} to Rooftop`
                : `🍹 Route ${selectedNames.size} to RT Bar`}
          </button>
          <button
            onClick={() => void bulkSetRooftop(false)}
            disabled={bulkRtBusy || selectedNames.size === 0}
            className="px-4 py-2 rounded text-xs"
            style={{
              background: "#fff",
              color: selectedNames.size === 0 || bulkRtBusy ? "#9A9A93" : INK,
              border: `2px solid ${selectedNames.size === 0 || bulkRtBusy ? "#CFCFC8" : INK}`,
              fontWeight: 900, textTransform: "uppercase",
            }}>
            {tabId === "food" ? "🍳 Back to Main" : "🍸 Back to FF Bar"}
          </button>
          <span className="text-xs" style={{ color: "#3D3D3D", fontWeight: 700 }}>
            Tap the checkboxes below, then one tap moves them all. One PIN covers 5 min.
          </span>
        </div>
      )}

      {conflict && (
        <div data-testid="banner-menu-conflict" className="mb-3 p-3 rounded-lg flex items-center gap-2 flex-wrap"
          style={{ background: "#FFF3C4", border: `3px solid ${INK}`, boxShadow: `4px 4px 0 ${INK}` }}>
          <div className="flex-1" style={{ minWidth: 220, color: INK }}>
            <div style={{ fontWeight: 900, textTransform: "uppercase", fontSize: 13 }}>Menu changed on another device — publish blocked</div>
            <div className="text-xs" style={{ fontWeight: 700, color: "#3D3D3D" }}>
              {conflict === "deleted" ? "This tab's live menu was removed" : `${conflict.updatedBy || "Someone"} published ${VENUE_MENU_TAB_LABELS[tabId]}`} after you started editing.
              Your unsaved draft (including photos) is kept on screen. To publish, discard it, load the latest menu, and redo your changes — uploaded photos can be re-attached from the same files/ZIP.
            </div>
          </div>
          <button data-testid="button-conflict-reload"
            onClick={async () => {
              if (!(await centeredConfirm("DISCARD DRAFT", "Discard your unsaved edits on this tab and load the latest published menu?", "DISCARD & LOAD", "CANCEL", true))) return;
              const t = conflict === "deleted" ? null : conflict;
              adoptServer(t ? (t.categories || []) : defaultVenueMenuTab(tabId).categories, !!t);
              setMessage("");
            }}
            className="px-4 py-2 rounded text-xs"
            style={{ background: ORANGE, color: INK, border: `2px solid ${INK}`, fontWeight: 900, textTransform: "uppercase", minHeight: 44 }}>
            Discard my draft & load latest
          </button>
        </div>
      )}

      {/* Categories + items */}
      {!loaded && <div style={{ color: "#3D3D3D", fontWeight: 700 }}>Loading…</div>}
      {loaded && visible.length === 0 && (
        <div className="p-6 text-center rounded-lg" style={{ background: "#fff", border: `2px solid ${INK}`, color: "#3D3D3D", fontWeight: 700 }}>
          {q ? "No items match your search." : "No categories yet — tap + Add Category."}
        </div>
      )}
      <div className="space-y-4 max-h-[65vh] overflow-y-auto">
        {visible.map((cat) => {
          // Map filtered category back to its real index in the draft so
          // mutators target the correct row even when search hides others.
          const realCi = draft.findIndex((c) => c.cat === cat.cat);
          return (
            <div key={cat.cat + realCi} className="rounded-lg p-3" style={{ background: "#fff", border: `2px solid ${INK}` }}>
              <div className="flex items-center gap-2 mb-2">
                <h3 className="text-sm flex-1" style={{ color: INK, fontWeight: 900, letterSpacing: 0.3, textTransform: "uppercase" }}>{cat.cat}</h3>
                <span className="text-xs" style={{ color: "#6B6B63", fontWeight: 700 }}>{cat.items.length} items</span>
                <button hidden={cat.cat === "Signature Combo"} onClick={() => renameCategory(realCi)} className="text-xs px-2 py-1 rounded"
                  style={{ background: "#fff", color: INK, border: `2px solid ${INK}`, fontWeight: 800 }}>Rename</button>
                <button onClick={() => deleteCategory(realCi)} className="text-xs px-2 py-1 rounded"
                  style={{ background: ORANGE, color: INK, border: `2px solid ${INK}`, fontWeight: 800 }}>Delete</button>
                <button hidden={cat.cat === "Signature Combo"} onClick={() => addItem(realCi)} className="text-xs px-2 py-1 rounded"
                  style={{ background: TEAL, color: "#fff", border: `2px solid ${INK}`, fontWeight: 800 }}>+ Item</button>
              </div>
              <div className="space-y-1">
                {cat.cat === "Signature Combo" && <p style={{color:INK}} className="text-xs font-bold mb-2">Fixed prices · No automatic hike or discount · RT/FF controls affect rooftop tables only</p>}
                {cat.items.map((item) => {
                  // Same trick as above for item index inside the unfiltered draft.
                  const realIi = draft[realCi]?.items.findIndex((x) => x === draft[realCi].items.find((y) => y.n === item.n && y.p === item.p)) ?? -1;
                  // Fallback: find by reference identity via index in the visible cat.
                  const ii = draft[realCi]?.items.indexOf(item) ?? realIi;
                  // Effective OOS = authoritative override if one exists for this
                  // item name, else the local draft flag. This makes the badge
                  // survive leaving + re-entering the editor (the bug Khushi hit).
                  const liveOos = overrides[menuOverrideKey(item.n)]?.outOfStock;
                  const effOos = liveOos !== undefined ? liveOos : !!item.oos;
                  return (
                    // ⚠️ Key MUST be stable while typing. It used to be `ii + item.n`,
                    // but `item.n` changes on every keystroke in the name field, which
                    // changed the key → React remounted the <input> → focus was lost
                    // after each character (Khushi's "type one letter then click" bug).
                    // Key by position only (category + draft index) — stable per render.
                    <div key={`${realCi}-${ii}`} className="flex items-center gap-2 px-2 py-1 rounded"
                      style={{
                        background: selectMode && selectedNames.has(item.n) ? "#FFE9FA" : "#FBFBF9",
                        border: selectMode && selectedNames.has(item.n) ? `2px solid ${INK}` : `1px solid ${INK}`,
                        opacity: effOos ? 0.5 : 1,
                      }}>
                      {selectMode && (tabId === "food" || tabId === "liquor" || tabId === "nab") && (
                        <input
                          type="checkbox"
                          checked={selectedNames.has(item.n)}
                          onChange={() => toggleSelected(item.n)}
                          disabled={bulkRtBusy}
                          style={{ width: 22, height: 22, accentColor: PINK, cursor: "pointer", flexShrink: 0 }}
                          title="Select for bulk rooftop routing"
                        />
                      )}
                      <button
                        data-testid={`button-item-photo-${realCi}-${ii}`}
                        onClick={() => { const it = draft[realCi]?.items[ii]; if (it) setPhotoFor({ snap: snapshotPhotoTarget(draft[realCi].cat, it), item: deepClone(it), cat: draft[realCi].cat }); }}
                        disabled={selectMode}
                        title={item.imageUrl ? "Change / remove photo (draft)" : "Add photo (draft)"}
                        className="rounded flex items-center justify-center"
                        style={{ width: 44, height: 44, flexShrink: 0, overflow: "hidden", background: item.imageUrl ? "#fff" : "#FFF0FB", border: `2px ${item.imageUrl ? "solid" : "dashed"} ${INK}`, color: INK, fontWeight: 900, fontSize: 10, lineHeight: 1.05, textTransform: "uppercase", padding: 0 }}>
                        {item.imageUrl
                          ? <img src={item.imageUrl} alt="" width={40} height={40} loading="lazy" decoding="async"
                              onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
                              style={{ width: 40, height: 40, objectFit: item.imageFit || "cover", background: "#fff" }} />
                          : <span>+<br />Photo</span>}
                      </button>
                      <input
                        value={item.n}
                        // 🔒 Name editing is LOCKED while select mode is on — the bulk
                        // rooftop selection is keyed by item name, so a rename mid-
                        // selection would silently target the OLD name's override doc
                        // (wrong routing). Tap ✕ Exit Select to edit names again.
                        readOnly={selectMode || isPackage(item.n)}
                        onChange={(e) => { if (!selectMode) updateItem(realCi, ii, { n: e.target.value }); }}
                        className="flex-1 px-2 py-1 rounded text-sm"
                        style={{
                          background: selectMode ? "#F1F1EC" : "#fff",
                          border: `1px solid ${INK}`, color: INK, fontWeight: 600,
                          cursor: selectMode ? "default" : undefined,
                        }}
                        title={selectMode ? "Name editing locked while selecting — exit select mode to rename" : undefined}
                      />
                      <input
                        type="text"
                        value={isPackage(item.n) ? (item.n.endsWith("1") ? "3 cocktails + 2 mocktails" : "Bottle + mixers") : item.sub || ""}
                        readOnly={isPackage(item.n)}
                        placeholder="sub-cat (e.g. 30ml)"
                        onChange={(e) => updateItem(realCi, ii, { sub: e.target.value || undefined })}
                        className={isPackage(item.n) ? "w-44 px-2 py-1 rounded text-xs" : "w-32 px-2 py-1 rounded text-xs"}
                        style={{ background: "#fff", border: `1px solid ${INK}`, color: "#3D3D3D", fontWeight: 600 }}
                        title="Optional sub-category label (serving size, variant, etc.)"
                      />
                      <input
                        type="number"
                        min={0}
                        value={item.p}
                        onChange={(e) => updateItem(realCi, ii, { p: Number(e.target.value) })}
                        className="w-24 px-2 py-1 rounded text-sm text-right"
                        style={{ background: "#fff", border: `1px solid ${INK}`, color: INK, fontWeight: 700 }}
                      />
                      <span className="text-xs" style={{ color: INK, fontWeight: 800 }}>₹</span>
                      {tabId === "food" && (
                        <button
                          onClick={() => updateItem(realCi, ii, { v: !item.v })}
                          className="text-xs px-2 py-1 rounded"
                          style={{
                            background: item.v ? TEAL : ORANGE,
                            color: item.v ? "#fff" : INK,
                            border: `2px solid ${INK}`,
                            fontWeight: 900,
                            minWidth: 50,
                          }}
                          title="Veg / Non-veg flag">
                          {item.v ? "● VEG" : "● NV"}
                        </button>
                      )}
                      {tabId === "food" && (() => {
                        // 🆕 2026-07-02 (Khushi: "move the toggle to the MENU APP —
                        // that's the right place") — per-item MAIN vs ROOFTOP kitchen
                        // routing button, moved here from Boss → OOS/Discount. Reads/
                        // writes the SAME posMenuOverrides.rtKitchen the KOT router
                        // uses → syncs live to Captain/Bar/KDS in <2s, no Publish
                        // needed. Manager PIN + audit, same pattern as OOS. FOOD only —
                        // drinks always go to the bar. Display/routing-only, no money.
                        const isRt = !!overrides[menuOverrideKey(item.n)]?.rtKitchen;
                        return (
                          <button
                            onClick={async () => {
                              const goingRt = !isRt;
                              if (!(await requireManagerPin(
                                `${goingRt ? "ROUTE TO ROOFTOP KITCHEN" : "ROUTE BACK TO MAIN KITCHEN"}: ${item.n}`
                              ))) return;
                              try {
                                await setMenuOverride(item.n, {
                                  rtKitchen: goingRt,
                                  updatedBy: currentStaff?.name || "menu-editor",
                                });
                                if (currentStaff) {
                                  await logAudit({
                                    action: goingRt ? "menu_route_rooftop_kitchen" : "menu_route_main_kitchen",
                                    staffId: currentStaff.id || "",
                                    staffName: currentStaff.name,
                                    staffRole: currentStaff.role,
                                    details: { itemName: item.n, source: "menu_editor" },
                                  });
                                }
                              } catch (e: any) {
                                showNotice("err", "KITCHEN ROUTING NOT SAVED", `${e?.message || e}\n\nTry again.`);
                              }
                            }}
                            className="text-xs px-2 py-1 rounded"
                            style={{
                              background: isRt ? "#FF90E8" : "#fff",
                              color: INK,
                              border: `2px solid ${INK}`,
                              fontWeight: 900,
                              whiteSpace: "nowrap",
                            }}
                            title="Which kitchen this dish's KOT prints at (MAIN vs ROOFTOP)">
                            {isRt ? "🍕 ROOFTOP" : "🍳 MAIN"}
                          </button>
                        );
                      })()}
                      {(tabId === "liquor" || tabId === "nab") && (() => {
                        const isRtBar = (overrides[menuOverrideKey(item.n)]?.rtBar ?? isPackage(item.n));
                        return (
                          <button
                            onClick={async () => {
                              const goingRt = !isRtBar;
                              if (!(await requireManagerPin(
                                `${goingRt ? "ENABLE ROOFTOP BAR" : "REMOVE FROM ROOFTOP BAR"}: ${item.n}`
                              ))) return;
                              try {
                                await setMenuOverride(item.n, {
                                  rtBar: goingRt,
                                  updatedBy: currentStaff?.name || "menu-editor",
                                });
                                if (currentStaff) {
                                  await logAudit({
                                    action: goingRt ? "menu_route_rooftop_bar" : "menu_route_default_bar",
                                    staffId: currentStaff.id || "",
                                    staffName: currentStaff.name,
                                    staffRole: currentStaff.role,
                                    details: { itemName: item.n, source: "menu_editor" },
                                  });
                                }
                              } catch (e: any) {
                                showNotice("err", "BAR ROUTING NOT SAVED", `${e?.message || e}\n\nTry again.`);
                              }
                            }}
                            className="text-xs px-2 py-1 rounded"
                            style={{
                              background: isRtBar ? "#B5E5FB" : "#fff",
                              color: INK,
                              border: `2px solid ${INK}`,
                              fontWeight: 900,
                              whiteSpace: "nowrap",
                            }}
                            title="For rooftop tables only: route this drink to the rooftop bar instead of First Floor bar">
                            {isRtBar ? "🍸 RT BAR" : "🍸 FF BAR"}
                          </button>
                        );
                      })()}
                      <button
                        onClick={async () => {
                          // 🔴 2026-05-25 (Khushi GO-LIVE fix) — the OOS button used
                          // to ONLY flip a local draft flag that needed Publish to
                          // reach hodclub.in, and NEVER reached Bar/Captain (which
                          // read posMenuOverrides, not venueMenu). Now it does BOTH:
                          //   (1) flips local draft (so Publish still propagates to
                          //       customer wallet's structural list), AND
                          //   (2) instantly writes posMenuOverrides → Bar + Captain
                          //       see it in <2s, AND hodclub.in wallet sees it via
                          //       the posMenuOverrides live listener (re-enabled
                          //       same night with a per-doc limit safety cap).
                          // Manager PIN gated so a misclick can't 86 an item.
                          const goingOOS = !effOos;
                          if (!(await requireManagerPin(
                            `${goingOOS ? "MARK OUT OF STOCK" : "MARK BACK IN STOCK"}: ${item.n}`
                          ))) return;
                          updateItem(realCi, ii, { oos: goingOOS });
                          try {
                            await setMenuOverride(item.n, {
                              outOfStock: goingOOS,
                              updatedBy: currentStaff?.name || "menu-editor",
                            });
                            if (currentStaff) {
                              await logAudit({
                                action: goingOOS ? "menu_out_of_stock" : "menu_back_in_stock",
                                staffId: currentStaff.id || "",
                                staffName: currentStaff.name,
                                staffRole: currentStaff.role,
                                details: { itemName: item.n, source: "menu_editor" },
                              });
                            }
                          } catch (e: any) {
                            // 🛟 FALLBACK — local draft flip already applied, so
                            // Publish would still eventually push it. Surface error.
                            showNotice("warn", "OOS SAVED LOCALLY ONLY", `Sync to Bar/Captain failed: ${e?.message || e}\n\nTap PUBLISH to retry, or use the OOS/Discount tab.`);
                          }
                        }}
                        className="text-xs px-2 py-1 rounded"
                        style={{
                          background: effOos ? RED : "#fff",
                          color: effOos ? "#fff" : INK,
                          border: `2px solid ${INK}`,
                          fontWeight: 900,
                          minWidth: 90,
                        }}>
                        {effOos ? "OUT" : "IN STOCK"}
                      </button>
                      <button
                        onClick={() => deleteItem(realCi, ii)}
                        className="text-xs px-2 py-1 rounded"
                        style={{ background: ORANGE, color: INK, border: `2px solid ${INK}`, fontWeight: 900 }}>✕</button>
                    </div>
                  );
                })}
                {cat.items.length === 0 && (
                  <div className="text-xs italic px-2 py-2" style={{ color: "#6B6B63", fontWeight: 600 }}>
                    Empty category — add items or delete it.
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {message && (
        <div className="mt-3 px-3 py-2 rounded text-sm"
          style={{
            background: message.startsWith("✅") ? TEAL : RED,
            color: "#fff",
            border: `2px solid ${INK}`,
            fontWeight: 800,
          }}>
          {message}
        </div>
      )}

      {photoFor && (
        <MenuPhotoDialog
          item={photoFor.item}
          categoryName={photoFor.cat}
          onClose={() => setPhotoFor(null)}
          onApply={(url, fit) => { const { snap } = photoFor; setPhotoFor(null); applyPhotoToSnapshot(snap, (it) => withPhoto(it, url, fit, newPhotoId)); }}
          onRemove={() => { const { snap } = photoFor; setPhotoFor(null); applyPhotoToSnapshot(snap, withoutPhoto); }}
        />
      )}
      {bulkPhotosOpen && (
        <BulkPhotoReview
          tabLabel={VENUE_MENU_TAB_LABELS[tabId]}
          draft={draft}
          onClose={() => setBulkPhotosOpen(false)}
          onApplyOne={applyPhotoByKey}
        />
      )}

      {pinReq && createPortal(
        <div
          onClick={(e) => { if (e.target === e.currentTarget && !pinBusy) closePinModal(false); }}
          style={{
            position: "fixed", inset: 0, zIndex: 9999,
            background: "rgba(0,0,0,0.55)",
            display: "flex", alignItems: "center", justifyContent: "center",
            padding: 16,
          }}>
          <div style={{
            background: "#FFFDF5",
            border: `3px solid ${INK}`,
            borderRadius: 12,
            boxShadow: `6px 6px 0 ${INK}`,
            width: "100%", maxWidth: 380,
            padding: 20,
          }}>
            <div style={{ fontWeight: 900, fontSize: 18, textTransform: "uppercase", color: INK }}>
              🔒 Manager PIN required
            </div>
            <div className="mt-2 px-3 py-2 rounded" style={{
              background: PINK, border: `2px solid ${INK}`,
              fontWeight: 800, fontSize: 13, color: INK, textTransform: "uppercase",
            }}>
              {pinReq.reason}
            </div>
            <input
              autoFocus
              type="password"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={8}
              value={pinVal}
              disabled={pinBusy}
              onChange={(e) => { setPinVal(e.target.value.replace(/[^0-9]/g, "")); setPinErr(""); }}
              onKeyDown={(e) => { if (e.key === "Enter") void submitPin(); }}
              placeholder="••••"
              className="mt-3 w-full rounded"
              style={{
                border: `2px solid ${INK}`,
                padding: "12px 14px",
                fontSize: 26, fontWeight: 900, letterSpacing: 10,
                textAlign: "center", background: "#fff", color: INK,
              }}
            />
            {pinErr && (
              <div className="mt-2 px-3 py-2 rounded" style={{
                background: RED, color: "#fff", border: `2px solid ${INK}`,
                fontWeight: 800, fontSize: 12,
              }}>
                {pinErr}
              </div>
            )}
            <div className="mt-3 flex gap-2">
              <button
                onClick={() => closePinModal(false)}
                disabled={pinBusy}
                className="flex-1 py-3 rounded"
                style={{
                  background: "#fff", color: INK, border: `2px solid ${INK}`,
                  fontWeight: 900, textTransform: "uppercase",
                  opacity: pinBusy ? 0.5 : 1,
                }}>
                Cancel
              </button>
              <button
                onClick={() => void submitPin()}
                disabled={pinBusy}
                className="flex-1 py-3 rounded"
                style={{
                  background: TEAL, color: "#fff", border: `2px solid ${INK}`,
                  fontWeight: 900, textTransform: "uppercase",
                  boxShadow: `3px 3px 0 ${INK}`,
                  opacity: pinBusy ? 0.6 : 1,
                }}>
                {pinBusy ? "Checking…" : "Unlock"}
              </button>
            </div>
            <div className="mt-2 text-center" style={{ fontSize: 11, fontWeight: 700, color: "#555" }}>
              ✅ Correct PIN unlocks Menu Editor changes for 5 minutes — no re-typing per item.
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* 🆕 In-app notice popup — replaces raw browser alert() ("An embedded
          page says…" chrome header looked broken/ugly on the tablet). */}
      {notice && createPortal(
        <div
          onClick={(e) => { if (e.target === e.currentTarget) setNotice(null); }}
          style={{
            position: "fixed", inset: 0, zIndex: 9999,
            background: "rgba(0,0,0,0.55)",
            display: "flex", alignItems: "center", justifyContent: "center",
            padding: 16,
          }}>
          <div style={{
            background: "#FFFDF5",
            border: `3px solid ${INK}`,
            borderRadius: 12,
            boxShadow: `6px 6px 0 ${INK}`,
            width: "100%", maxWidth: 420,
            padding: 20,
          }}>
            <div className="px-3 py-2 rounded" style={{
              background: notice.tone === "ok" ? TEAL : notice.tone === "warn" ? "#F2C744" : ORANGE,
              color: notice.tone === "ok" ? "#fff" : INK,
              border: `2px solid ${INK}`,
              fontWeight: 900, fontSize: 15, textTransform: "uppercase",
            }}>
              {notice.tone === "ok" ? "✅ " : notice.tone === "warn" ? "⚠️ " : "❌ "}{notice.title}
            </div>
            <div className="mt-3" style={{
              color: INK, fontWeight: 600, fontSize: 14,
              whiteSpace: "pre-wrap", lineHeight: 1.45,
              maxHeight: "45vh", overflowY: "auto",
            }}>
              {notice.body}
            </div>
            <button
              autoFocus
              onClick={() => setNotice(null)}
              className="mt-4 w-full py-3 rounded"
              style={{
                background: INK, color: "#fff", border: `2px solid ${INK}`,
                fontWeight: 900, textTransform: "uppercase",
                boxShadow: `3px 3px 0 ${INK}`, letterSpacing: 0.5,
              }}>
              OK
            </button>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

function deepClone<T>(x: T): T {
  return JSON.parse(JSON.stringify(x));
}
