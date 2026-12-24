import { useState } from "react";
import { auth } from "@/lib/firebase";
const labels: Record<string, string> = {
  club: "Club · Standing",
  vip: "VIP seating",
  backstage: "Backstage VIP",
  firstStand: "First · Standing",
  firstDining: "First · Dining",
  roofStand: "Rooftop · Standing",
  roofDining: "Rooftop · Dining",
};
type Data = {
  version: number;
  published: boolean;
  stock: Record<string, number | null>;
  remaining: number;
  review: string[];
};
export default function NyeInventory() {
  const [data, setData] = useState<Data>(),
    [values, set] = useState<Record<string, string>>({}),
    [busy, wait] = useState(false),
    [message, notice] = useState("");
  async function request(save = false, publish = false) {
    if (
      publish &&
      !confirm(
        "Publish 31 Dec and 1–3 Jan on hodclub.in? Verify the new site and Door Mode are live first. This will not submit to other platforms.",
      )
    )
      return;
    wait(true);
    notice("");
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw Error("Sign in as Boss.");
      const limits = Object.fromEntries(
        Object.keys(labels).map((k) => [
          k,
          values[k] === "" ? null : Number(values[k]),
        ]),
      );
      const r = await fetch(
        "https://asia-south1-hod-tickets.cloudfunctions.net/nyeBooking",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: save ? "save" : "admin",
            publish,
            capacity: Number(values.capacity),
            limits,
            version: data?.version,
          }),
        },
      );
      if (r.status === 403) throw Error("Boss access required.");
      const j = await r.json();
      if (!j.ok) throw Error(j.error);
      setData(j);
      set(
        Object.fromEntries(
          ["capacity", ...Object.keys(labels)].map((k) => [
            k,
            k === "capacity" ? String(j.capacity) : String(j.limits[k] ?? ""),
          ]),
        ),
      );
      notice(
        save
          ? publish
            ? "Website events published. Check both months in Listings."
            : "Inventory saved."
          : "",
      );
    } catch (e) {
      notice(e instanceof Error ? e.message : "Unable to load.");
    } finally {
      wait(false);
    }
  }
  return (
    <details
      className="bg-white text-black border-2 border-black rounded-lg p-3 mb-4"
      onToggle={(e) => {
        if (e.currentTarget.open && !data && !busy) void request();
      }}
    >
      <summary className="font-bold cursor-pointer">
        NYE 2027 · Website events &amp; inventory
      </summary>
      {data && (
        <form
          className="mt-3 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void request(
              true,
              (e.nativeEvent as SubmitEvent).submitter?.id === "publishNY",
            );
          }}
        >
          <p>
            31 Dec only · Enter total website allocations, including existing
            reservations. Reserve capacity separately for external tickets.
            Blank tables stay closed. 0 guests closes new sales.
          </p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {Object.entries({ capacity: "Website guests", ...labels }).map(
              ([k, label]) => (
                <label key={k} className="font-bold text-sm">
                  {label}
                  <input
                    type="number"
                    disabled={busy}
                    min={0}
                    max={10000}
                    required={k === "capacity"}
                    value={values[k] ?? ""}
                    placeholder="Closed"
                    className="w-full border-2 border-black p-2 rounded"
                    onChange={(e) => set({ ...values, [k]: e.target.value })}
                  />
                  <small>
                    {(k === "capacity" ? data.remaining : data.stock[k]) ?? "—"}{" "}
                    remaining
                  </small>
                </label>
              ),
            )}
          </div>
          {data.review.length > 0 && (
            <p role="alert">
              Captured payments needing review — check Razorpay before refunding
              or allocating: {data.review.join(", ")}
            </p>
          )}
          <div className="flex flex-wrap gap-3">
            <button className="bg-black text-white p-2 rounded" disabled={busy}>
              Save inventory
            </button>
            <button
              id="publishNY"
              className="bg-pink-300 p-2 rounded font-bold"
              disabled={busy}
            >
              {data.published ? "Refresh" : "Publish"} four website events +
              save
            </button>
            <button type="button" disabled={busy} onClick={() => request()}>
              Reload
            </button>
          </div>
          <p>
            Listings · 31 Dec: ₹1,500 ladies / ₹3,000 stag / ₹5,000 couple · 200
            each per supported platform (800 guests). Check capacity before
            submitting. No free NYE listings.
          </p>
        </form>
      )}
      <p role="status">{busy ? "Please wait…" : message}</p>
      {!data && !busy && <button onClick={() => request()}>Reload</button>}
    </details>
  );
}
