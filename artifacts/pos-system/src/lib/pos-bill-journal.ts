// ════════════════════════════════════════════════════════════════════════
// 🆕 2026-08-01 — posKOTs BILL DOC WRITE-AHEAD JOURNAL
// Night of 2026-07-31 proved a second hole (after the 2026-07-22 record
// loss that bill-journal.ts fixed): the GST register reads the posKOTs
// kind:"bill" DOC written by printBill(), and that write was a single
// fire-and-forget addDoc. On a congested night the wallet debit + serial
// record could land while the invoice doc itself silently died → wallet
// money "redeemed" with no invoice anywhere (₹6,761 gap on 31 Jul,
// covers HODENT504142 / HODENT519080 / HODENT153418).
//
// FIX — same write-ahead pattern as bill-journal.ts, but for the doc:
//   1. printBill builds the full JSON payload, mints a DETERMINISTIC doc id
//      (pb_<ts>_<rand>) and journals {docId, payload, createdAtIso} in
//      localStorage BEFORE attempting the write.
//   2. The write is setDoc(doc("posKOTs", docId)) — NOT addDoc — so a
//      timed-out-but-committed attempt retried later can never create a
//      second invoice doc (idempotent by doc id).
//   3. Entry cleared ONLY on confirmed commit; a flusher retries every 30s,
//      on start, and on reconnect, forever.
//   4. createdAt is Timestamp.fromDate(<mint time>) so a doc recovered
//      hours later still lands in the correct GST night window (a
//      serverTimestamp on recovery would shift it into the next day).
//
// This module must import ONLY ./firebase (no firestore-hod) to avoid a
// require cycle — firestore-hod's printBill imports from here.
// ════════════════════════════════════════════════════════════════════════
import { collection, doc, getDoc, setDoc, runTransaction, Timestamp } from "firebase/firestore";
import { db } from "./firebase";

const LS_KEY = "hod.posBillJournal.v1";
const FLUSH_INTERVAL_MS = 30_000;

export interface JournaledPosBill {
  docId: string;
  /** JSON-serializable posKOTs payload WITHOUT createdAt (added at write time). */
  payload: Record<string, unknown>;
  createdAtIso: string;
  attempts: number;
  lastError?: string;
}

// In-memory fallback when localStorage is full/blocked (mirrors bill-journal).
let memFallback: JournaledPosBill[] = [];

function readJournal(): JournaledPosBill[] {
  let ls: JournaledPosBill[] = [];
  try {
    const raw = localStorage.getItem(LS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    ls = Array.isArray(arr) ? arr.filter((e) => e && e.docId && e.payload && e.createdAtIso) : [];
  } catch { ls = []; }
  if (memFallback.length === 0) return ls;
  const seen = new Set(ls.map((e) => e.docId));
  return [...ls, ...memFallback.filter((e) => !seen.has(e.docId))];
}

function writeJournal(list: JournaledPosBill[]): boolean {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(list.filter((e) => !memFallback.some((m) => m.docId === e.docId))));
    return true;
  } catch (e) {
    console.warn("[pos-bill-journal] persist failed", e);
    return false;
  }
}

export function pendingPosBillJournalCount(): number {
  return readJournal().length;
}

export function mintPosBillDocId(): string {
  return `pb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** 🆕 2026-08-01 (TVIP7 self-order incident) — KOT docs ride the SAME journal.
 *  A ~2-min rules-deny/network window on 31 Jul swallowed a self-order bar KOT
 *  forever (addDoc rejected → nothing retried → no chit, ever). KOT payloads
 *  now use durableWritePosBill with a pk_ doc id: journal-first, idempotent
 *  setDoc, 30s/on-online retries — a blocked KOT prints minutes late instead
 *  of never. Distinct prefix keeps pb_/pk_ docs distinguishable in audits. */
export function mintPosKotDocId(): string {
  return `pk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Journal the payload durably. Returns true when it survives a reload. */
function journalPosBill(rec: JournaledPosBill): boolean {
  const list = readJournal().filter((e) => e.docId !== rec.docId);
  memFallback = memFallback.filter((e) => e.docId !== rec.docId);
  const durable = writeJournal([...list, rec]);
  if (durable) {
    try {
      if (readJournal().some((e) => e.docId === rec.docId)) return true;
    } catch { /* fall through */ }
  }
  memFallback.push(rec);
  return false;
}

function clearJournaledPosBill(docId: string): void {
  memFallback = memFallback.filter((e) => e.docId !== docId);
  writeJournal(readJournal().filter((e) => e.docId !== docId));
}

async function commitPosBill(rec: JournaledPosBill): Promise<void> {
  if (rec.docId.startsWith("pk_")) {
    // Create-once, including the INITIAL send. Never reset a printer's claim.
    await runTransaction(db, async tx => {
      const ref = doc(db, "posKOTs", rec.docId);
      if ((await tx.get(ref)).exists()) return;
      tx.set(ref, { ...rec.payload, createdAt: Timestamp.fromDate(new Date(rec.createdAtIso)),
        journalRecovered: rec.attempts > 0 ? rec.attempts : null });
    });
    return;
  }
  await setDoc(doc(collection(db, "posKOTs"), rec.docId), {
    ...rec.payload,
    // Original mint time — keeps the invoice in the right GST night window
    // even when the doc only lands on a retry hours later.
    createdAt: Timestamp.fromDate(new Date(rec.createdAtIso)),
    // Audit breadcrumb: >0 attempts means this doc was recovered by the journal.
    journalRecovered: rec.attempts > 0 ? rec.attempts : null,
  });
}

/**
 * Durable posKOTs bill write. Journals first, then attempts the commit.
 * Returns:
 *   written   — the doc is confirmed in Firestore now
 *   journaled — the intent is durably on-device and WILL land via the flusher
 * Callers should treat (written || journaled) as success; only both-false is
 * a genuine loss requiring a loud staff warning.
 */
export async function durableWritePosBill(payload: Record<string, unknown>, docId?: string, createdAtIso?: string): Promise<{ written: boolean; journaled: boolean; docId: string }> {
  const id = docId || mintPosBillDocId();
  // createdAtIso override: ONLY duplicates use it (reprint fidelity — the
  // printed Date line must stay the original night). Real invoices always
  // stamp NOW so the GST window is never gamed.
  const rec: JournaledPosBill = { docId: id, payload, createdAtIso: createdAtIso || new Date().toISOString(), attempts: 0 };
  const journaled = journalPosBill(rec);
  startPosBillJournalFlusher(); // lazy — any page that prints bills gets retries
  try {
    await commitPosBill(rec);
    clearJournaledPosBill(id);
    return { written: true, journaled, docId: id };
  } catch (e) {
    console.warn("[pos-bill-journal] initial write failed — journal will retry", e);
    return { written: false, journaled, docId: id };
  }
}

let flushing = false;
export async function flushPosBillJournal(): Promise<void> {
  if (flushing) return;
  const list = readJournal();
  if (list.length === 0) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  flushing = true;
  try {
    for (const rec of list) {
      const attempt: JournaledPosBill = { ...rec, attempts: (rec.attempts || 0) + 1 };
      try {
        // 🆕 2026-08-01 (review) — RETRIES must be existence-aware. If the
        // original write actually COMMITTED but the client saw an error
        // (flaky-network ambiguity), a blind setDoc retry would reset
        // prints.status back to "pending" on a doc the print PC may have
        // already claimed/printed → DOUBLE CHIT. Doc exists → the intent is
        // fulfilled; clear the journal entry and touch nothing.
        // getDoc failing (still offline) throws into the catch → retried later.
        const existing = await getDoc(doc(collection(db, "posKOTs"), rec.docId));
        if (existing.exists()) {
          clearJournaledPosBill(rec.docId);
          console.info("[pos-bill-journal] doc already committed — journal entry cleared", rec.docId);
          continue;
        }
        await commitPosBill(attempt);
        clearJournaledPosBill(rec.docId);
        console.info("[pos-bill-journal] recovered bill doc", rec.docId);
      } catch (e) {
        const msg = (e as Error)?.message || String(e);
        const memIdx = memFallback.findIndex((x) => x.docId === rec.docId);
        if (memIdx >= 0) {
          memFallback[memIdx] = { ...memFallback[memIdx], attempts: attempt.attempts, lastError: msg.slice(0, 200) };
        } else {
          const cur = readJournal();
          const idx = cur.findIndex((x) => x.docId === rec.docId);
          if (idx >= 0) {
            cur[idx] = { ...cur[idx], attempts: attempt.attempts, lastError: msg.slice(0, 200) };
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
export function startPosBillJournalFlusher(): void {
  if (flusherStarted) return;
  flusherStarted = true;
  void flushPosBillJournal();
  setInterval(() => { void flushPosBillJournal(); }, FLUSH_INTERVAL_MS);
  try {
    window.addEventListener("online", () => { void flushPosBillJournal(); });
  } catch { /* non-browser env */ }
}
