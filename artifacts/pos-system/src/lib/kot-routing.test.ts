import assert from "node:assert/strict";
import { drinkDestinationForFloor } from "./kot-routing.ts";

assert.equal(drinkDestinationForFloor("rooftop", true), "rt_bar");
assert.equal(drinkDestinationForFloor("rooftop", false), "ff_bar");
assert.equal(drinkDestinationForFloor("first", true), "ff_bar");
assert.equal(drinkDestinationForFloor("first", false), "ff_bar");
assert.equal(drinkDestinationForFloor("ground", true), "gf_bar");
assert.equal(drinkDestinationForFloor("ground", false), "gf_bar");
assert.equal(drinkDestinationForFloor(null, true), "ff_bar");

console.log("KOT routing tests passed");