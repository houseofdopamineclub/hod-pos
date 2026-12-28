import type { Loyalty, PromoWorkspace } from "@/lib/club-promo";
const btn = "rounded border-2 border-black px-2 py-1.5 text-xs font-bold";
export function LoyaltyPanel({
  value,
  set,
  ws,
}: {
  value?: Loyalty;
  set: (v?: Loyalty) => void;
  ws: PromoWorkspace;
}) {
  const v = value || {};
  const update = (delta: Loyalty) => set({ ...v, ...delta });
  const h = ws.index.coverage;
  return (
    <section className="border-2 border-black p-3 bg-[#F4F4F0] space-y-3 text-sm">
      <div className="flex justify-between items-center gap-2 flex-wrap">
        <b>Visits & spending</b>
        <button
          className={btn + " bg-[#F2C744]"}
          onClick={() =>
            set({ nye: true, any: true, visits: 2, top: 1000, table: 25000 })
          }
        >
          NYE priority audience
        </button>
      </div>
      {!h ? (
        <p role="status">
          {ws.index.loyaltyVersion
            ? "Refresh customer list to calculate attended nights and spend."
            : "Audience update required on the server. Do not launch until updated."}
        </p>
      ) : (
        <p className="text-xs">
          {h.status} · {h.attended.toLocaleString("en-IN")} guests with
          attendance · {h.restored} archived rows · {h.duplicates} overlapping
          records · {h.conflicts} differences (venue records preferred). Totals
          reflect available history only.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {["One-time", "Repeat 2+", "Regular 3+", "Loyal 5+", "VIP 10+"].map(
          (l, i) => {
            const n = [1, 2, 3, 5, 10][i];
            const active = i === 0 ? v.one : v.visits === n;
            return (
              <button
                key={l}
                aria-pressed={!!active}
                className={btn + (active ? " bg-[#FF90E8]" : " bg-white")}
                onClick={() =>
                  update({
                    one: i === 0 && !active,
                    visits: i === 0 || active ? 0 : n,
                  })
                }
              >
                {l}
              </button>
            );
          },
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {["High ₹25k+", "Premium ₹50k+", "Elite ₹1L+"].map((label, i) => {
          const x = [25000, 50000, 100000][i];
          return (
            <button
              key={x}
              className={btn + (v.total === x ? " bg-[#FF90E8]" : " bg-white")}
              onClick={() => update({ total: v.total === x ? 0 : x })}
            >
              {label}
            </button>
          );
        })}
      </div>
      <div className="grid grid-cols-2 gap-2 text-xs font-bold">
        <label>
          Highest total spend
          <select
            className={btn + " bg-white w-full mt-1"}
            value={v.top || 0}
            onChange={(e) => update({ top: +e.target.value })}
          >
            {[0, 100, 250, 500, 1000].map((x) => (
              <option key={x} value={x}>
                {x ? "Top " + x : "Any rank"}
              </option>
            ))}
          </select>
        </label>
        {(
          [
            ["visits", "Minimum nights"],
            ["total", "Total paid ₹"],
            ["single", "Single bill ₹"],
            ["average", "Average per night ₹"],
            ["table", "Single table bill ₹"],
            ["inactive", "Inactive days"],
          ] as const
        ).map(([k, label]) => (
          <label key={k}>
            {label}
            <input
              className={btn + " block bg-white mt-1 w-full"}
              type="number"
              min={0}
              placeholder="No minimum"
              value={v[k] || ""}
              onChange={(e) =>
                update({
                  [k]: Math.max(0, +e.target.value),
                  ...(k === "visits" ? { one: false } : {}),
                })
              }
            />
          </label>
        ))}
      </div>
      <label className="block">
        <input
          type="checkbox"
          checked={!!v.tableGuest}
          onChange={(e) => update({ tableGuest: e.target.checked })}
        />{" "}
        Previous table guests
      </label>
      <label className="block">
        <input
          type="checkbox"
          checked={!!v.nye}
          onChange={(e) => update({ nye: e.target.checked })}
        />{" "}
        NYE · exclude Dec 31 bookings and stop after Dec 31 IST
      </label>
      {value && (
        <>
          <div className="flex gap-2 flex-wrap">
            {[true, false].map((any) => (
              <button
                key={String(any)}
                className={
                  btn +
                  ((v.any !== false) === any
                    ? " bg-black text-white"
                    : " bg-white")
                }
                onClick={() => update({ any })}
              >
                Match {any ? "ANY" : "ALL"}
              </button>
            ))}
            <button className={btn + " ml-auto bg-white"} onClick={() => set()}>
              Clear filters
            </button>
          </div>
          <p className="text-xs">
            Select at least one visit or spend rule. Groups, dates and event
            below narrow this audience. Only guests with marketing permission
            are eligible.
          </p>
          <label className="text-xs block">
            Additional verified WhatsApp marketing opt-ins (optional, one phone
            per line)
            <textarea
              className="block w-full bg-white border border-black p-2 mt-1"
              value={v.allowed || ""}
              onChange={(e) => update({ allowed: e.target.value })}
            />
          </label>
        </>
      )}
    </section>
  );
}
