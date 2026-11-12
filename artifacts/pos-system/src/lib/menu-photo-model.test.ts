import { test } from "node:test";
import assert from "node:assert/strict";
import { matchPhotoFiles, validateReview, withPhoto, withoutPhoto, itemKey, locateItem } from "./menu-photo-model.ts";
import type { VenueMenuCategory } from "./venue-menu.ts";

// Local stand-in mirroring the documented rule: ignore extension, punctuation, case.
const norm = (s: string) => s.replace(/\.[a-z0-9]+$/i, "").toLowerCase().replace(/[^a-z0-9]+/g, "");

const cats: VenueMenuCategory[] = [
  { cat: "Starters", items: [
    { n: "Paneer Tikka", p: 420, t: "food", alc: false, v: true },
    { n: "Chilli Chicken", p: 480, t: "food", alc: false, v: false, imageUrl: "https://x/a.webp", imageFit: "cover", imageId: "id-1" },
  ] },
  { cat: "Mains", items: [
    { n: "Paneer-Tikka", p: 520, t: "food", alc: false, v: true },
    { n: "Dal Makhani", p: 360, t: "food", alc: false, v: true },
  ] },
];

test("exact unique match preselects, near-miss stays unmatched (no fuzzy)", () => {
  const rows = matchPhotoFiles([{ name: "DAL_MAKHANI.jpg" }, { name: "dal makhni.png" }], cats, norm);
  assert.equal(rows[0].status, "exact");
  assert.equal(rows[0].target, itemKey("Mains", "Dal Makhani"));
  assert.equal(rows[1].status, "unmatched");
  assert.equal(rows[1].target, null);
});

test("names normalizing to several items are ambiguous with no preselection", () => {
  const [r] = matchPhotoFiles([{ name: "paneer tikka.webp" }], cats, norm);
  assert.equal(r.status, "ambiguous");
  assert.equal(r.target, null);
  assert.equal(r.candidates.length, 2);
});

test("two files claiming one item are both downgraded to conflict", () => {
  const rows = matchPhotoFiles([{ name: "Dal Makhani.jpg" }, { name: "dal-makhani.png" }], cats, norm);
  assert.deepEqual(rows.map((r) => r.status), ["conflict", "conflict"]);
  assert.ok(rows.every((r) => r.target === null));
});

test("replacing an existing photo requires explicit opt-in; duplicates rejected", () => {
  const photoKeys = new Set([itemKey("Starters", "Chilli Chicken")]);
  const k = itemKey("Starters", "Chilli Chicken");
  assert.equal(validateReview([{ target: k, replace: false, fileName: "a.jpg" }], photoKeys).ok, false);
  assert.equal(validateReview([{ target: k, replace: true, fileName: "a.jpg" }], photoKeys).ok, true);
  const d = itemKey("Mains", "Dal Makhani");
  assert.equal(validateReview([{ target: d, replace: false, fileName: "a" }, { target: d, replace: false, fileName: "b" }], photoKeys).ok, false);
});

test("photo fields: imageId stable on replace, price untouched, remove deletes keys", () => {
  const item = cats[0].items[1];
  const next = withPhoto(item, "https://x/b.webp", "contain", () => "new-id");
  assert.equal(next.imageId, "id-1");
  assert.equal(next.p, 480);
  const fresh = withPhoto(cats[1].items[1], "https://x/c.webp", "cover", () => "new-id");
  assert.equal(fresh.imageId, "new-id");
  const cleared = withoutPhoto(next);
  assert.ok(!("imageUrl" in cleared) && !("imageFit" in cleared) && !("imageId" in cleared));
  assert.equal(cleared.n, "Chilli Chicken");
  const renamed = { ...next, n: "Chilli Chicken Dry" };
  assert.equal(renamed.imageId, "id-1");
});

test("locateItem resolves by category+name", () => {
  assert.deepEqual(locateItem(cats, itemKey("Mains", "Dal Makhani")), { ci: 1, ii: 1 });
  assert.equal(locateItem(cats, itemKey("Mains", "Nope")), null);
});

import { decideRemoteSnapshot, snapshotPhotoTarget, resolvePhotoTarget } from "./menu-photo-model.ts";

test("remote snapshot: clean draft adopts, dirty draft conflicts, echo ignored", () => {
  const base = cats;
  const remoteNew = [{ ...cats[0], items: [...cats[0].items, { n: "Fries", p: 199, t: "food" as const, alc: false }] }, cats[1]];
  const dirty = [cats[0], { ...cats[1], items: [withPhoto(cats[1].items[1], "https://x/d.webp", "cover", () => "z")] }];
  assert.equal(decideRemoteSnapshot(base, base, remoteNew), "adopt");
  assert.equal(decideRemoteSnapshot(dirty, base, remoteNew), "conflict");
  assert.equal(decideRemoteSnapshot(dirty, base, base), "ignore");
});

test("photo target rejected when item moved-out, renamed, repriced or re-photographed meanwhile", () => {
  const snap = snapshotPhotoTarget("Mains", cats[1].items[1]);
  assert.deepEqual(resolvePhotoTarget(cats, snap), { ci: 1, ii: 1 });
  // index shift (item inserted before) still resolves to the right item
  const shifted = [cats[0], { ...cats[1], items: [{ n: "New", p: 1, t: "food" as const, alc: false }, ...cats[1].items] }];
  assert.deepEqual(resolvePhotoTarget(shifted, snap), { ci: 1, ii: 2 });
  const renamed = [cats[0], { ...cats[1], items: [cats[1].items[0], { ...cats[1].items[1], n: "Dal Fry" }] }];
  assert.equal(resolvePhotoTarget(renamed, snap), null);
  const repriced = [cats[0], { ...cats[1], items: [cats[1].items[0], { ...cats[1].items[1], p: 999 }] }];
  assert.equal(resolvePhotoTarget(repriced, snap), null);
  const rephoto = [cats[0], { ...cats[1], items: [cats[1].items[0], withPhoto(cats[1].items[1], "https://x/o.webp", "cover", () => "q")] }];
  assert.equal(resolvePhotoTarget(rephoto, snap), null);
});
