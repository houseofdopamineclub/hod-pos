// ════════════════════════════════════════════════════════════════════════
// 🆕 2026-07-23 — BILL RECORD WRITE-AHEAD JOURNAL
// Owner: "GST is compliance — invoices must be 100% accurate, PRINT KOT+BILL
// must be 100% even if network is down." Night of 2026-07-22 proved the hole:
// two bar rounds (₹879 + ₹840) debited the wallet and printed paper, but the
// background recordWalletBillPrint silently failed → the invoices never
// existed in the GST register.
//
// FIX — write-ahead journal in localStorage:
//   1. BEFORE the bill record txn is attempted, the full record args are
//      journaled on-device with a unique printId.
//   2. The entry is removed ONLY when recordWalletBillPrint confirms commit.
//   3. A background flusher retries every pending entry every 30s, on app
//      start, and the moment the device comes back online — forever, until
//      each one lands. Entries survive reloads, crashes and offline hours.
//   4. printId makes retries IDEMPOTENT: the record txn returns the existing
//      log row instead of appending twice, so a timed-out-but-committed
//      first attempt can never double-record (see recordWalletBillPrint).
//
// The paper print path is untouched — the chit still prints instantly.
// Nothing here changes any amount; it only guarantees the record LANDS.
// ════════════════════════════════════════════════════════════════════════
import { recordWalletBillPrint } from "./firestore-hod";

export interface JournaledBillRecord {
  /** Unique idempotency key — also stamped on the walletBillPrintLog row. */
  printId: string;
  coverId: string;
  entry: Parameters<typeof recordWalletBillPrint>[1];
  createdAt: string;
  attempts: number;
  lastError?: string;
}

const LS_KEY = "hod.billJournal.v1";
const FLUSH_INTERVAL_MS = 30_000;
/** Entries older than 7 days are kept but no longer block the badge count —
 *  they still retry (compliance first), we just never silently drop them. */

// 🆕 2026-07-23 (architect) — IN-MEMORY FALLBACK: if localStorage is full or
// blocked, entries live here instead so the flusher STILL retries while the
// app stays open (only a full crash loses them — and the caller detects the
// non-durable journal via journalBillRecord()===false and waits loudly).
let memFallback: JournaledBillRecord[] = [];

function readJournal(): JournaledBillRecord[] {
  let ls: JournaledBillRecord[] = [];
  try {
    const raw = localStorage.getItem(LS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    ls = Array.isArray(arr) ? arr.filter((e) => e && e.printId && e.coverId && e.entry) : [];
  } catch { ls = []; }
  if (memFallback.length === 0) return ls;
  const seen = new Set(ls.map((e) => e.printId));
  return [...ls, ...memFallback.filter((e) => !seen.has(e.printId))];
}

/** Returns true when the list is DURABLY persisted (localStorage OK). */
function writeJournal(list: JournaledBillRecord[]): boolean {
  let durable = true;
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(list.filter((e) => !memFallback.some((m) => m.printId === e.printId))));
  } catch (e) {
    durable = false;
    console.warn("[bill-journal] persist failed", e);
  }
  notify();
  return durable;
}

type Listener = (pendingCount: number) => void;
const listeners = new Set<Listener>();
function notify(): void {
  const n = readJournal().length;
  listeners.forEach((fn) => {
    try { fn(n); } catch { /* listener errors never break the journal */ }
  });
}

/** Subscribe to the pending-entry count (for the red ⚠ badge). Returns unsubscribe. */
export function subscribeBillJournal(fn: Listener): () => void {
  listeners.add(fn);
  try { fn(readJournal().length); } catch { /* ignore */ }
  return () => { listeners.delete(fn); };
}

export function pendingBillJournalCount(): number {
  return readJournal().length;
}

export function mintPrintId(): string {
  return `bj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Write-ahead: journal the record BEFORE attempting the txn.
 *  Returns true when the entry is DURABLY persisted (survives a reload).
 *  false = localStorage failed → entry retries from memory only while the
 *  app is open; the caller should then WAIT for the record txn loudly. */
export function journalBillRecord(printId: string, coverId: string, entry: Parameters<typeof recordWalletBillPrint>[1]): boolean {
  const rec: JournaledBillRecord = { printId, coverId, entry: { ...entry, printId }, createdAt: new Date().toISOString(), attempts: 0 };
  const list = readJournal().filter((e) => e.printId !== printId);
  memFallback = memFallback.filter((e) => e.printId !== printId);
  const durable = writeJournal([...list, rec]);
  if (durable) {
    // Confirm it actually round-trips (quota errors can be silent on some WebViews).
    try {
      const back = readJournal();
      if (back.some((e) => e.printId === printId)) return true;
    } catch { /* fall through to memory */ }
  }
  memFallback.push(rec);
  notify();
  return false;
}

/** Remove after a CONFIRMED commit. */
export function clearJournaledBill(printId: string): void {
  memFallback = memFallback.filter((e) => e.printId !== printId);
  const list = readJournal();
  writeJournal(list.filter((e) => e.printId !== printId));
}

let flushing = false;
/** Retry every pending entry once (oldest first). Safe to call repeatedly. */
export async function flushBillJournal(): Promise<void> {
  if (flushing) return;
  const list = readJournal();
  if (list.length === 0) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  flushing = true;
  try {
    for (const rec of list) {
      try {
        await recordWalletBillPrint(rec.coverId, { ...rec.entry, printId: rec.printId });
        clearJournaledBill(rec.printId);
        console.info("[bill-journal] recovered bill record", rec.printId, "cover", rec.coverId);
      } catch (e) {
        const msg = (e as Error)?.message || String(e);
        // "Wallet not found" = cover doc deleted (should never happen for real
        // covers) — keep the entry anyway; it is compliance evidence either way.
        const memIdx = memFallback.findIndex((x) => x.printId === rec.printId);
        if (memIdx >= 0) {
          memFallback[memIdx] = { ...memFallback[memIdx], attempts: (memFallback[memIdx].attempts || 0) + 1, lastError: msg.slice(0, 200) };
          notify();
        } else {
          const cur = readJournal();
          const idx = cur.findIndex((x) => x.printId === rec.printId);
          if (idx >= 0) {
            cur[idx] = { ...cur[idx], attempts: (cur[idx].attempts || 0) + 1, lastError: msg.slice(0, 200) };
            writeJournal(cur);
          }
        }
      }
    }
  } finally {
    flushing = false;
  }
}

let flusherStarted = false;
/** Idempotent: start the 30s retry loop + online-event hook (call on app mount). */
export function startBillJournalFlusher(): void {
  if (flusherStarted) return;
  flusherStarted = true;
  void flushBillJournal();
  setInterval(() => { void flushBillJournal(); }, FLUSH_INTERVAL_MS);
  try {
    window.addEventListener("online", () => { void flushBillJournal(); });
  } catch { /* non-browser env */ }
}
