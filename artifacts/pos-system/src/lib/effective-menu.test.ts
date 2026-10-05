import { test } from "node:test";
import assert from "node:assert/strict";
import { buildEffectiveMenu } from "./effective-menu.ts";
import { HOD_MENU_ITEMS } from "./hod-menu.ts";

test("new published categories retain their names, prices and availability", () => {
  const items = buildEffectiveMenu({ liquor: { tabId: "liquor", categories: [{
    cat: "BEER FESTIVAL", items: [
      { n: "HEINEKEN BUCKET OF 5", p: 1500, t: "drink", alc: true },
      { n: "CORONA BUCKET OF 10", p: 3600, t: "drink", alc: true, oos: true },
    ],
  }] } });
  const beer = items.find(i => i.name === "HEINEKEN BUCKET OF 5")!;
  assert.equal(beer.category, "liquor-beer-festival");
  assert.equal(beer.price, 1500);
  assert.equal(beer.group, "spirits");
  assert.equal(beer.isAlcohol, true);
  assert.equal(items.find(i => i.name === "CORONA BUCKET OF 10")!.available, false);
});

test("existing item identities and classification remain stable", () => {
  const base = HOD_MENU_ITEMS.find(i => i.isAlcohol)!;
  const items = buildEffectiveMenu({ liquor: { tabId: "liquor", categories: [{
    cat: "Existing drinks", items: [{ n: base.name, p: 1234, t: "drink", alc: true }],
  }] } });
  const item = items.find(i => i.name === base.name)!;
  assert.equal(item.id, base.id);
  assert.equal(item.category, base.category);
  assert.equal(item.price, 1234);
});
