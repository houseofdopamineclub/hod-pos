import { useState, useRef } from "react";
import { incompleteCombo } from "@/lib/signature-order";
import { auth } from "@/lib/firebase";
import {
  markRoundActivated,
  printKOT,
  tableFloorForId,
  type HodTabRound,
  type HodOrderItem,
  type HodTableCallRequest,
} from "@/lib/firestore-hod";

type Visit = {
  guestId: string;
  name: string;
  tableId: string;
  createdAt: string;
};
type Review = Visit & {
  phone: string;
  email: string;
  items: HodOrderItem[];
  seats: { id: string; name: string; time: string }[];
};
type Receipt = {
  status: string;
  round: HodTabRound & { roundKey: string };
  docId: string;
  bookingRef: string;
  staff: string;
  tableId: string;
  customerName: string;
  customerPhone: string;
  floorLabel: string;
};
async function call<T>(op: string, id = "", extra = {}): Promise<T> {
  const u = auth.currentUser;
  if (!u) throw Error("Sign in with your captain account.");
  const res = await fetch(
    "https://asia-south1-hod-tickets.cloudfunctions.net/diningQr",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${await u.getIdToken()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ op, id, ...extra }),
      signal: AbortSignal.timeout(48000),
    },
  );
  const data = await res.json().catch(() => null);
  if (!res.ok || !data)
    throw Error(
      data?.error ||
        (res.status === 403
          ? "Sign in again as a captain."
          : "Unable to verify. Check the table before retrying."),
    );
  return data;
}
const outline = {
  border: "2px solid #17121b",
  borderRadius: 9,
  padding: 10,
  color: "#17121b",
  background: "#fff",
  fontWeight: 750,
} as const;
export function DiningVisits() {
  const [visits, setVisits] = useState<Visit[]>([]),
    [msg, setMsg] = useState("");
  return (
    <details
      style={outline}
      onToggle={(e) => {
        if (e.currentTarget.open) {
          setMsg("Loading…");
          call<{ visits: Visit[] }>("visits")
            .then((r) => {
              setVisits(r.visits);
              setMsg(r.visits.length ? "" : "No guests yet.");
            })
            .catch((e) => setMsg(e.message));
        }
      }}
    >
      <summary style={{ cursor: "pointer" }}>Tonight’s dining guests</summary>
      {msg}
      {visits.map((v) => (
        <div
          key={v.guestId}
          style={{ padding: 8, borderTop: "1px solid #ddd" }}
        >
          {v.tableId} · {v.name} · {v.guestId} ·{" "}
          {new Date(v.createdAt).toLocaleTimeString("en-IN", {
            hour: "2-digit",
            minute: "2-digit",
            timeZone: "Asia/Kolkata",
          })}
        </div>
      ))}
    </details>
  );
}
export function DiningRequest({
  row,
  watch,
  today,
}: {
  row: HodTableCallRequest;
  watch: (
    p: Promise<string | null>,
    num: number,
    table: string,
    name?: string,
  ) => void;
  today: boolean;
}) {
  const [info, setInfo] = useState<Review>(),
    [err, setErr] = useState(""),
    [busy, setBusy] = useState(false),
    [target, setTarget] = useState(""),
    [pax, setPax] = useState("");
  const lock = useRef(false);
  const order = row.type === "place_order",
    id = row.id.slice(5);
  async function run(op: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setErr("");
    try {
      if (op === "review") {
        const r = await call<Review>(op, id);
        setInfo(r);
        setTarget(r.seats.length ? "" : "new");
        return;
      }
      if (op === "approve" && info?.items.some(incompleteCombo)) {
        setErr("Incomplete Signature Combo. Ask the guest to choose the drinks again before approval.");
        return;
      }
      const response = await call<Receipt>(op, id, {
        target,
        pax: Number(pax),
      });
      if (response.status !== "approved") return;
      const {
        round,
        docId,
        tableId,
        staff,
        bookingRef,
        customerName,
        customerPhone,
        floorLabel,
      } = response;
      try {
        const result = await markRoundActivated(
          docId,
          round.roundNum - 1,
          staff,
          bookingRef,
          true,
          round,
        );
        if (result.alreadyActivated) return;
        const p = printKOT({
          tableId,
          staff,
          bookingRef,
          customerName,
          customerPhone,
          floorLabel,
          reservationId: docId,
          tabletFloor: tableFloorForId(tableId),
          roundNum: round.roundNum,
          items: round.items,
          roundTotal: round.roundTotal,
          roundNote: round.note,
          punchedBy: staff,
          punchedAt: round.placedAt,
        });
        watch(p, round.roundNum, tableId, customerName);
        if (!(await p)) throw Error();
      } catch {
        window.alert(
          `${tableId}: order saved. KOT not confirmed. Check the printer and round ${round.roundNum} on the table. Do not add the order again.`,
        );
      }
    } catch (e) {
      const text = e instanceof Error ? e.message : "Please retry.";
      setErr(text);
      if (op === "approve")
        window.alert(
          `${row.tableId}: ${text} Check the table and KOT before retrying.`,
        );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const subtotal = info?.items.reduce((s, i) => s + i.qty * i.p, 0) || 0;
  return (
    <article
      style={{ ...outline, background: "#fff9ef", display: "grid", gap: 10 }}
    >
      <strong>
        {order ? "ORDER REQUEST" : "CALL WAITER"} · {row.tableId} ·{" "}
        {row.customerName}
      </strong>
      <small>
        {new Date(row.createdAt).toLocaleTimeString("en-IN", {
          timeZone: "Asia/Kolkata",
        })}
      </small>
      {!today ? (
        <p>Switch to tonight to handle this request.</p>
      ) : !info ? (
        <button
          style={{ ...outline, background: "#ffda52" }}
          disabled={busy}
          onClick={() => run("review")}
        >
          {busy ? "Checking…" : order ? "Review order" : "View waiter call"}
        </button>
      ) : (
        <>
          <div>
            {info.name} · {info.phone} {info.email}
          </div>
          {order && (
            <>
              {info.items.map((it, i) => (
                <div key={i} style={{ fontWeight: 550 }}>
                  {it.qty} × {it.n} · ₹{it.qty * it.p}
                </div>
              ))}
              <b>Subtotal ₹{subtotal.toLocaleString("en-IN")}</b>
              {info.seats.length ? (
                <label>
                  Confirm the bill for {row.tableId}
                  <select
                    style={{ ...outline, width: "100%" }}
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                  >
                    <option value="">Select the seated party</option>
                    {info.seats.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} · {s.time} · {s.id}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <label>
                  Open {row.tableId} for {info.name} · Guests{" "}
                  <input
                    style={{ ...outline, width: 80 }}
                    type="number"
                    min={1}
                    max={100}
                    value={pax}
                    onChange={(e) => setPax(e.target.value)}
                  />
                </label>
              )}
              <button
                style={{ ...outline, background: "#ff90e8" }}
                disabled={busy || !target || (target === "new" && !Number(pax))}
                onClick={() => run("approve")}
              >
                {busy ? "Checking…" : `Approve & print KOT · ${row.tableId}`}
              </button>
              <button
                style={outline}
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm(
                      "Decline this request without billing or printing?",
                    )
                  )
                    run("decline");
                }}
              >
                Decline order
              </button>
            </>
          )}
          {!order && (
            <button
              style={{ ...outline, background: "#8be6c5" }}
              disabled={busy}
              onClick={() => run("ack")}
            >
              Acknowledge · On my way
            </button>
          )}
        </>
      )}
      {err && (
        <div role="alert" style={{ color: "#9a1313" }}>
          {err}
        </div>
      )}
    </article>
  );
}

export async function alertName(id: string) {
  return (await call<{ name: string }>("alertName", id.slice(5))).name;
}
