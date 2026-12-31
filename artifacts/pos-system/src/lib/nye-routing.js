export function isConti(name) {
  const conti = [
    "French Fries – Salted",
    "French Fries – Peri Peri",
    "Corn Cheese Bites",
    "Hot & Spicy Chicken Wings",
    "Butter Garlic Prawns & Broccoli",
    "Grilled Chicken Mushroom Pepper Sauce",
    "Watermelon Ricotta Salad",
    "Arrabbiata Penne – Veg",
    "Arrabbiata Penne – Chicken",
    "Alfredo Penne – Veg",
    "Alfredo Penne – Chicken",
    "Italian Veggie Pizza",
    "BBQ Chicken Pizza",
    "Pesto Seafood Pizza",
    "Peri Peri Chicken Skewer",
  ];
  return conti.includes(name);
}

// Applies only at NYE order entry. Never infer NYE from an old round's dish name.
export function routeNyeLine(item, rows, published) {
  if (!item) return item;
  if (item.nyePrep) {
    return {
      ...item,
      nyePrep: item.nyePrep.map((line) =>
        line.n === "French Fries"
          ? { ...line, nyeKitchen: "rt_kitchen" }
          : line,
      ),
    };
  }
  if (item.t !== "food") return item;
  if (isConti(item.n)) return { ...item, nyeKitchen: "rt_kitchen" };
  if (item.nyeKitchen) return item;
  // Resolve only known aliases against published food, never a fuzzy name or a photo.
  // The terminal checks the live general-menu flag at KOT time, after cache warmup.
  const source = rows.find((r) => r.n === item.n)?.source;
  if (!source || source === item.n) return item;
  const slug = (n) =>
    String(n || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  const key = slug(source);
  return published.some((i) => i.menuTab === "food" && slug(i.n) === key)
    ? { ...item, nyeRouteSource: source }
    : item;
}
