import { doc, getDocFromServer } from "firebase/firestore";
import { db } from "./firebase";
import type { AuditRound } from "./audit-round-evidence";

/** Exact party documents only, never customer name or physical table guesses. */
export async function loadAuditRounds(ref: string): Promise<AuditRound[]> {
  if (!ref || ref.includes("/")) return [];
  const id = ref.replace(/^hist:/, "");
  if (/^(HODENT|HODTIC|WALKIN-)/.test(id)) {
    const snap = await getDocFromServer(doc(db, "covers", id));
    return snap.exists() && Array.isArray(snap.data().tabRounds) ? snap.data().tabRounds : [];
  }
  const current = await getDocFromServer(doc(db, "tableReservations", id));
  if (current.exists() && Array.isArray(current.data().tabRounds)) return current.data().tabRounds;
  const archived = await getDocFromServer(doc(db, "tableHistory", id));
  return archived.exists() && Array.isArray(archived.data().tabRounds) ? archived.data().tabRounds : [];
}
