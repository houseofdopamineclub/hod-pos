import type { HodOrderItem } from "./firestore-hod";
import type { NyeRow } from "./nye-menu.js";

// Only explicit catalogue aliases, never substring matches between brands/flavours.
type Drink = NyeRow & { source?: string; base?: string };
type Line = HodOrderItem & { dest?: string };
const aliases: Record<string, string[]> = {
  Patrón: ["Patron Silver"],
  "Beluga Export": ["Beluga"],
  "Desmondji Agave 51": ["Desmondji 51"],
  "Roberto Cavalli Vodka": ["Roberto Cavali"],
  "Bacardi Carta Blanca": ["Bacardi White"],
  "Old Monk Dark": ["Old Monkk Dark"],
  "Stoli The Vodka": ["Stolichnaya Vodka"],
  "Jägerbomb (Shot)": ["Jager Bomb / Orange"],
  "Fireball (Shot)": ["Fireball Cinnamon Shot"],
};
const key = (n: string) =>
  n
    .normalize("NFD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
const stem = (n: string) =>
  n.replace(/\s*\(?(?:\d+\s*ml|glass|bottle)\)?\s*$/i, "").trim();

export function nyeBarMenu(
  rows: Drink[],
  published: { n: string; menuTab: string }[],
  flagged: (name: string) => boolean,
) {
  const drinks = rows.filter((r) => r.tab === 1 || r.tab === 3);
  const names = new Map<string, string[]>();
  const bySize = new Map<string, string[]>();
  for (const { n, menuTab } of published) {
    if (!n || !["liquor", "nab"].includes(menuTab)) continue;
    if (/\d+\s*ml\)?$/i.test(n.trim())) {
      const brand = key(stem(n.trim()));
      bySize.set(brand, [...(bySize.get(brand) || []), n]);
    }
    const k = key(n);
    names.set(k, [...(names.get(k) || []), n]);
  }
  function match(name: string) {
    const row = drinks.find((r) => r.n === name);
    const base = row?.base || name,
      source = row?.source || base;
    const stems = [
      ...new Set([stem(source), stem(base), ...(aliases[base] || [])]),
    ];
    const bottle = /\(bottle\)$/i.test(name);
    // Select the serving identity BEFORE reading any routing flag. A shared
    // 30ml photo/source must never be a bottle's fallback (or vice versa).
    const peg = /\(60 ml\)$/i.test(name);
    const paired = bottle && drinks.some((d) => d.n === base + " (60 ml)");
    const canonicalStem = aliases[base]?.[0] ?? stem(source);
    const fallback = paired
      ? canonicalStem + " (Bottle)"
      : peg && !/\d+\s*ml\)?$/i.test(source)
        ? canonicalStem + " (30ml)"
        : source;
    const candidates = paired
      ? [name, ...stems.map((s) => s + " (Bottle)")]
      : [
          name,
          source,
          ...(peg ? stems.map((s) => s + " (30ml)") : []),
          ...stems,
        ];
    for (const candidate of candidates) {
      const matches = names.get(key(candidate));
      if (!matches) continue;
      const exact = matches.find(
        (n) => n.trim().toLowerCase() === candidate.trim().toLowerCase(),
      );
      if (exact || matches.length === 1) return exact || matches[0];
      if (matches.every((n) => flagged(n) === flagged(matches[0])))
        return matches[0];
      return name;
    }
    // This includes cold tablets and snapshots that only contain the peg.
    if (bottle || peg) return fallback;
    // Only inherit a different serving size when there is no conflicting route.
    for (const brand of stems) {
      const sizes = bySize.get(key(brand));
      if (sizes?.length && sizes.every((n) => flagged(n) === flagged(sizes[0])))
        return sizes[0];
    }
    return fallback;
  }
  function choice(label: string, n: string) {
    const suffix =
      label === "Bottle"
        ? " (Bottle)"
        : label === "Cocktails"
          ? " (500 ml)"
          : "";
    return drinks.find((r) => r.n === n + suffix)?.n || n;
  }
  const rt = (n: string) => flagged(match(n));
  function route(it: Line): Line[] {
    if (it.dest || it.t === "food") return [it];
    // Called for rooftop tables only. Historical combo rounds have no stamp.
    if (it.nyeBar === "floor" && it.nyePrep) return [{...it,dest:"rt_bar"}];
    if (it.nyeBar === "rt_bar" || it.nyeBar === "ff_bar") return [{...it,dest:it.nyeBar}];
    if (!it.nyePrep || !it.n.startsWith("Signature Combo ₹")) {
      const row = drinks.find(
        (r) => r.n === it.n && (it.nyeFixed || it.cat === r.cat),
      );
      return row ? [{ ...it, dest: rt(row.n) ? "rt_bar" : "ff_bar" }] : [it];
    }
    // Split preparation only, after the four food portions have been expanded.
    const [title, first, second, starters, extra] = it.n.split(" / ");
    if (!starters?.startsWith("Starters: ")) return [it];
    const parts = new Map<string, string[]>();
    function add(n: string, text: string) {
      const dest = rt(n) ? "rt_bar" : "ff_bar";
      parts.set(dest, [...(parts.get(dest) || []), text]);
    }
    for (const group of [first, second]) {
      const [label, values] = group.split(": ");
      if (
        !values ||
        !["Bottle", "Mixers", "Cocktails", "Mocktails"].includes(label)
      )
        return [it];
      for (const n of values.split(" + "))
        add(
          choice(label, n),
          label + ": " + n + (label === "Bottle" && extra ? " + ice" : ""),
        );
    }
    if (extra) add("Water Bottle", "3 water bottles");
    if (parts.size === 1) return [{ ...it, dest: [...parts.keys()][0] }];
    return [...parts].map(([dest, lines], i) => ({
      ...it,
      dest,
      n: [title, ...lines].join(" / "),
      p: i === 0 ? it.p : 0,
    }));
  }
  return { match, choice, rt, route };
}
