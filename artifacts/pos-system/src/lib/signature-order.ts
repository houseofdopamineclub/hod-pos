import type { HodOrderItem } from "./firestore-hod";
import { createNyeMenu } from "./nye-menu.js";

// Reserve the package names even if an old menu placed them in another category.
export const isSignatureName = (name: string) =>
  /^signature[\s_-]+combo(?:\b|[1-4])/i.test((name || "").trim());

export const comboCorrection =
  "Remove the incomplete item and use SIGNATURE COMBO to choose the drinks and included starters.";

const catalog = createNyeMenu();
const eventRecipes = catalog.rows.filter(row => row.groups);
const regularRecipes = [...eventRecipes].sort((a,b) => a.p - b.p);

// Saved rounds keep their order-time price and route. Don't consult today's
// stock or reprice a reprint. Reuse the chooser's own recipe validation.
export function incompleteCombo(item: HodOrderItem): boolean {
  if (!isSignatureName(item.n)) return false;
  const title = item.n.split(" / ")[0];
  const match = /^Signature Combo ₹[\d,]+(?: \(#([1-4])\))?$/.exec(title);
  if (!match || item.t !== "drink") return true;
  if (!Array.isArray(item.nyePrep) || item.nyePrep.length !== 4 ||
      !["floor","rt_bar","ff_bar"].includes(item.nyeBar || "")) return true;
  // NYE numbered edited prices in catalogue order; the regular menu uses
  // ascending package price. Historical tickets can have either numbering.
  const i = Number(match[1]) - 1;
  const candidates = match[1] ? [regularRecipes[i], eventRecipes[i]]
    : eventRecipes.filter(row => row.n === title);
  return !candidates.some(recipe => {
    const expected = catalog.resolve([{...recipe,n:title}], item.n);
    return expected?.nyePrep?.every(p => item.nyePrep?.some(actual => actual?.n === p.n));
  });
}
