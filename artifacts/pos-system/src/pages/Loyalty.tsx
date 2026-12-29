import type { Loyalty, PromoWorkspace } from "@/lib/club-promo";

const audiences: { label: string; rule?: Loyalty }[] = [
  { label: "All eligible customers" },
  { label: "One-time · 1 visit", rule: { one: true } },
  { label: "Repeat · 2+ visits", rule: { visits: 2 } },
  { label: "Regular · 3+ visits", rule: { visits: 3 } },
  { label: "Loyal · 5+ visits", rule: { visits: 5 } },
  { label: "VIP · 10+ visits", rule: { visits: 10 } },
  { label: "Highest billers · Top 1,000", rule: { top: 1000 } },
  {
    label: "NYE priority",
    rule: { nye: true, any: true, visits: 2, top: 1000 },
  },
];

export function LoyaltyPanel({
  ws,
  value,
  set,
}: {
  ws: PromoWorkspace;
  value?: Loyalty;
  set: (rule?: Loyalty) => void;
}) {
  return (
    <div className="space-y-1">
      <label
        className="block text-[11px] font-black uppercase"
        htmlFor="club-audience"
      >
        Customer filter
      </label>
      <select
        id="club-audience"
        className="w-full rounded-md border-2 border-black bg-white p-2 text-sm font-bold"
        value={audiences.findIndex((a) => a.rule === value)}
        onChange={(e) => set(audiences[Number(e.target.value)].rule)}
      >
        {audiences.map(({ label }, i) => (
          <option value={i} key={label}>
            {label}
          </option>
        ))}
      </select>
      {value?.nye && (
        <p className="text-xs">
          2+ visits or top 1,000 spenders. Skips guests already booked for NYE
          and ends on 31 Dec 2026 (IST).
        </p>
      )}
      {value && !ws.index.coverage && (
        <p className="text-xs font-bold">
          Refresh customer list to load visits and spending.
        </p>
      )}
    </div>
  );
}
