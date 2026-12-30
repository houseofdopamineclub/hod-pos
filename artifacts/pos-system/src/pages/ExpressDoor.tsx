import ExpressDelivery from "./ExpressDelivery";
import { useEffect, useRef, useState } from "react";
import { auth } from "@/lib/firebase";
type Row = {
  link?: string; accepted?: boolean;
  id: string;
  ref: string;
  kind: string;
  tableId?: string;
  guests: number;
  total: number;
  balance?: number;
  code?: string;
  sameChat?: boolean;
  expires: number;
  claimed: boolean;
  name?: string;
  phone?: string;
  delivery?: string;
  at?: number;
  created: number;
  items?: Row[];
};
export type TableDraft = {
  date: string;
  arrivalTime: string;
  tableId: string;
  floor: string;
  floorLabel: string;
  notes: string;
  unlock: boolean;
  amenities: unknown[];
  amenitiesPaymentMode: string;
  girls: number;
  boys: number;
  amenitiesTotal: number;
  amenitiesLabel: string;
};
export type ExpressSubmit = (input: Record<string, unknown>) => Promise<void>;
async function api(op: string, id = "", params = {}): Promise<Row> {
  const user = auth.currentUser;
  if (!user) throw Error("Sign in with your Door account.");
  const res = await fetch(
    "https://asia-south1-hod-tickets.cloudfunctions.net/expressDoor",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${await user.getIdToken()}`,
      },
      body: JSON.stringify({ op, id, format: 2, ...params }),
      signal: AbortSignal.timeout(25000),
    },
  );
  const data = await res.json().catch(() => null);
  if (!res.ok || !data)
    throw Error(
      data?.error ||
        "Express unavailable. Verify pending records before retrying.",
    );
  return data;
}
export function useExpress() {
  const [mode, setMode] = useState<"walk" | "table" | "queue" | "claim" | "">(
    "",
  );
  const [draft, setDraft] = useState<TableDraft>();
  const [row, setRow] = useState<Row>();
  const key = useRef("");
  const saving = useRef(false);
  function close() {
    if (saving.current) return;
    setRow(undefined);
    setDraft(undefined);
    setMode("");
    key.current = "";
  }
  const submit: ExpressSubmit = async (input) => {
    if (saving.current) return;
    saving.current = true;
    key.current ||= crypto.randomUUID();
    try {
      const r = await api("create", key.current, { input });
      setRow(r);
      setMode("claim");
    } finally {
      saving.current = false;
    }
  };
  return {
    mode,
    draft,
    close,
    setDraft,
    submit,
    buttons: (
      <div className="grid grid-cols-2 gap-2 mb-3 text-black text-xs font-black uppercase">
        <button
          className="border-2 border-black rounded-md bg-[#A8EAD9] py-3 uppercase"
          onClick={() => setMode("walk")}
        >
          Express Walk-In
        </button>
        <button
          className="border-2 border-black rounded-md bg-[#A8EAD9] py-3 uppercase"
          onClick={() => setMode("table")}
        >
          Express Table
        </button>
        <button
          className="col-span-2 underline py-1"
          onClick={() => setMode("queue")}
        >
          Express · Pending claims & delivery issues
        </button>
      </div>
    ),
    dialog:
      mode === "queue" || mode === "claim" ? (
        <Claim initial={row} close={close} />
      ) : null,
  };
}
const button =
  "border-2 rounded-md border-black px-3 py-2 font-bold text-sm disabled:opacity-50";
function Claim({ initial, close }: { initial?: Row; close: () => void }) {
  const [route, setRoute] = useState<boolean>();
  const [probe, setProbe] = useState<{ url: string; expires: number }>();
  async function verifyRoute() {
    lock(true);
    err("");
    try {
      const challenge = await api("probe");
      if (!challenge.code) throw Error("Update the Express backend first.");
      const link =
        "https://wa.me/919353687198?text=" + encodeURIComponent(challenge.code);
      const q = await import("qrcode");
      setProbe({
        url: await q.toDataURL(link, { width: 280, margin: 3 }),
        expires: challenge.expires,
      });
    } catch (e) {
      err((e as Error).message);
    } finally {
      lock(false);
    }
  }
  const [r, set] = useState(initial),
    [list, setList] = useState<Row[]>([]),
    [error, err] = useState(""),
    [busy, lock] = useState(false),
    [image, img] = useState(""),
    [manual, show] = useState(false),
    [name, n] = useState(""),
    [phone, p] = useState(""),
    [now, tick] = useState(Date.now());
  useEffect(() => {
    let live = true;
    img("");
    if (r?.code && !r.claimed)
      import("qrcode")
        .then((q) =>
          q.toDataURL(
            (r.sameChat
              ? "https://wa.me/919353687198?text="
              : "https://wa.me/919686444906?text=") +
              encodeURIComponent(r.code!),
            { width: 360, margin: 3 },
          ),
        )
        .then((url) => {
          if (live) img(url);
        })
        .catch(() => err("QR failed. Regenerate or complete manually."));
    return () => {
      live = false;
    };
  }, [r?.code, r?.claimed]);
  useEffect(() => {
    if (busy || (r?.claimed && r.delivery !== "sending")) return;
    let active = true;
    let timer: number;
    async function poll() {
      try {
        const next = await api(r ? "status" : "pending", r?.id);
        if (!active) return;
        if (!r) {
          setList(next.items || []);
          setRoute(next.sameChat);
          if (next.sameChat) setProbe(undefined);
        } else if (
          next.claimed !== r.claimed ||
          next.delivery !== r.delivery ||
          next.expires !== r.expires
        )
          set(next);
        err((old) => (old.startsWith("Unable to refresh") ? "" : old));
        if (active)
          timer = window.setTimeout(
            poll,
            r || (probe && probe.expires > Date.now()) ? 2500 : 12000,
          );
      } catch {
        if (active) {
          err("Unable to refresh. Check the connection.");
          timer = window.setTimeout(poll, 5000);
        }
      }
    }
    void poll();
    const clock = setInterval(() => tick(Date.now()), 1000);
    return () => {
      active = false;
      clearTimeout(timer);
      clearInterval(clock);
    };
  }, [r, busy, probe]);
  async function run(op: string, id: string, usePrevious = false) {
    if (busy) return;
    lock(true);
    err("");
    try {
      const digits = phone.replace(/\D/g, "");
      set(
        await api(op, id, {
          usePrevious,
          name,
          phone: digits.length === 10 ? "91" + digits : digits,
        }),
      );
      show(false);
    } catch (e) {
      err((e as Error).message);
    } finally {
      lock(false);
    }
  }
  return (
    <div className="fixed inset-0 z-[10000] bg-black/70 flex items-center justify-center p-3 text-black">
      <div
        role="dialog"
        aria-label="Express check-in"
        className="w-full max-w-md border-2 border-black bg-[#F4F4F0] rounded-lg p-4 space-y-3 max-h-[94dvh] overflow-auto text-center"
      >
        <div className="flex justify-between items-center font-black uppercase">
          Express check-in
          <button className={button} disabled={busy} onClick={close}>
            Close
          </button>
        </div>
        {error && (
          <p role="alert" className="text-red-800">
            {error}
          </p>
        )}
        {!r ? (
          <>
            <div
              className="rounded-md border-2 border-black bg-white p-3 text-sm"
              role="status"
            >
              {route ? (
                <b>Verified · Express QR → 93536 87198</b>
              ) : route === false ? (
                <>
                  <p>Express QR currently uses 96864 44906.</p>
                  {probe && probe.expires > now ? (
                    <>
                      <img
                        className="mx-auto w-48"
                        src={probe.url}
                        alt="Test incoming WhatsApp on 93536 87198"
                      />
                      <p>
                        Staff test: scan and press Send to 93536 87198. Wait
                        here for Verified. No cover or payment.
                      </p>
                    </>
                  ) : (
                    <>
                      {probe && <p>Not verified. Previous route retained.</p>}
                      <button
                        disabled={busy}
                        onClick={verifyRoute}
                        className={button + " mt-2 bg-[#A8EAD9]"}
                      >
                        Test 93536 87198
                      </button>
                    </>
                  )}
                </>
              ) : (
                "Checking Express number…"
              )}
            </div>
            <b>Pending claims & delivery issues</b>
            {!list.length && !error && <p>No records shown</p>}
            {list.map((x) => (
              <button
                disabled={busy}
                key={x.id}
                className={button + " bg-white w-full"}
                onClick={() => run(x.claimed ? "status" : "rotate", x.id)}
              >
                {x.ref} · {x.tableId || x.kind} · ₹{x.total} · {x.guests} pax
                <br />
                {new Date(x.created).toLocaleString("en-IN")} ·{" "}
                {x.claimed ? "Delivery issue" : "Issue new QR"}
              </button>
            ))}
          </>
        ) : (
          <>
            <div className="bg-white rounded-md border-2 border-black p-3 font-bold">
              {r.ref} · {r.tableId || r.kind} · {r.guests} guests
              {r.total > 0 && (
                <div className="text-xl">
                  Paid ₹{r.total.toLocaleString("en-IN")} · Wallet ₹
                  {r.balance?.toLocaleString("en-IN")}
                </div>
              )}
            </div>
            {r.claimed ? (
              <>
                <b>
                  Linked to {r.name} · {r.phone}
                </b>
                <p className="text-sm">Automatic WhatsApp: {r.delivery === "submitted" ? "submitted · delivery unconfirmed" : r.delivery}</p>
                {r.phone && ["cover","table","onlyentry"].includes(r.kind) && <ExpressDelivery key={r.id} id={r.id} phone={r.phone} reference={r.ref} request={api} />}
                {(r.delivery === "failed" ||
                  (r.delivery === "sending" && now - (r.at || 0) > 60000)) && (
                  <button
                    className={button}
                    disabled={busy}
                    onClick={() => run("retry", r.id)}
                  >
                    Retry delivery only
                  </button>
                )}
                <button
                  className={button + " block w-full bg-[#FF90E8]"}
                  onClick={close}
                >
                  Done
                </button>
              </>
            ) : (
              <>
                {image && r.expires > now ? (
                  <>
                    <b>
                      Scan and press Send on WhatsApp ·{" "}
                      {r.sameChat ? "93536 87198" : "96864 44906"}
                    </b>
                    <p className="text-sm">
                      HOD uses your WhatsApp name and number for this visit and
                      will send your confirmation on WhatsApp. This does not
                      subscribe you to promotions.
                    </p>
                    <img
                      src={image}
                      className="mx-auto w-64"
                      alt="Scan to claim this check-in"
                    />
                    <p>
                      Waiting for guest · {Math.ceil((r.expires - now) / 1000)}s
                    </p>
                  </>
                ) : (
                  <p>
                    {r.expires <= now
                      ? "QR expired. Payment is saved."
                      : "Waiting for a valid QR"}
                  </p>
                )}
                <button
                  disabled={busy}
                  className={button}
                  onClick={() => run("rotate", r.id)}
                >
                  Regenerate QR
                </button>{" "}
                {r.sameChat && (
                  <button
                    disabled={busy}
                    className={button}
                    onClick={() => run("rotate", r.id, true)}
                  >
                    New QR via 96864 44906
                  </button>
                )}
                <button className={button} onClick={() => show(!manual)}>
                  Complete manually
                </button>
                {manual && (
                  <form
                    className="grid gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run("manual", r.id);
                    }}
                  >
                    <input
                      required
                      className={button}
                      placeholder="Guest name"
                      value={name}
                      onChange={(e) => n(e.target.value)}
                    />
                    <input
                      required
                      className={button}
                      placeholder="Phone"
                      type="tel"
                      value={phone}
                      onChange={(e) => p(e.target.value)}
                    />
                    <button
                      disabled={busy}
                      className={button + " bg-[#FF90E8]"}
                    >
                      Confirm {phone} · No new charge
                    </button>
                  </form>
                )}
                <p className="text-xs">
                  Show only to this guest. Closing keeps the record in Pending.
                  Do not collect payment again.
                </p>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
