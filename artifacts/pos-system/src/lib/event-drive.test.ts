import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRequire } from "node:module";
import vm from "node:vm";
import { getDefaultPrices, applyDateEditToPrices, type PriceState } from "./event-drive-utils.ts";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const clientSource = readFileSync(new URL("./event-drive.ts", import.meta.url), "utf8");

test("getDefaultPrices calculations", () => {
  // 2023-10-15 is a Sunday
  assert.deepEqual(getDefaultPrices("2023-10-15"), { stagPrice: 999, couplePrice: 1499 });
  // 2023-10-16 is a Monday
  assert.deepEqual(getDefaultPrices("2023-10-16"), { stagPrice: 500, couplePrice: 999 });
  // 2023-10-17 is a Tuesday
  assert.deepEqual(getDefaultPrices("2023-10-17"), { stagPrice: 500, couplePrice: 999 });
  // 2023-10-20 is a Friday
  assert.deepEqual(getDefaultPrices("2023-10-20"), { stagPrice: 999, couplePrice: 1499 });
  // 2023-10-21 is a Saturday
  assert.deepEqual(getDefaultPrices("2023-10-21"), { stagPrice: 1499, couplePrice: 1999 });

  // Invalid dates
  assert.equal(getDefaultPrices(""), null);
  assert.equal(getDefaultPrices("invalid"), null);
  assert.equal(getDefaultPrices("2023-10-1"), null);
});

test("Date-edit manual price protection", () => {
  const initial: PriceState = { date: "", stagPrice: null, couplePrice: null };
  let state = applyDateEditToPrices(initial, "2023-10-15");
  assert.equal(state.stagPrice, 999);
  assert.equal(state.couplePrice, 1499);

  // Manual override stag price
  state.stagPrice = 1200;
  state.stagTouched = true;
  state = applyDateEditToPrices(state, "2023-10-16"); // Monday: couple default 999
  
  // stag should be untouched, couple should update
  assert.equal(state.stagPrice, 1200);
  assert.equal(state.couplePrice, 999);
});

test("Drive importer handles publish contracts: successful publish, partial response, invalid envelope", async () => {
  const requests: any[] = [];
  const module = { exports: {} };
  const compiled = ts.transpileModule(clientSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  
  vm.runInNewContext(compiled, {
    module, exports: module.exports, AbortController, setTimeout, clearTimeout,
    require: (name: string) => {
      if (name === "./firebase") return { auth: { currentUser: { getIdToken: async () => "token-123" } } };
      if (name === "./event-drive-utils") return { getDefaultPrices };
      return require(name);
    },
    fetch: async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      
      if (body.action === "publish") {
        if (body.items[0].sourceKey === "invalid") {
          return { ok: true, status: 200, json: async () => ({ ok: true, somethingElse: [] }) };
        }
        if (body.items[0].sourceKey === "partial") {
          return { ok: true, status: 200, json: async () => ({
            ok: true, results: [{ sourceKey: "partial", status: "error", error: "missing info" }]
          })};
        }
        return { ok: true, status: 200, json: async () => ({
          ok: true, results: [{ sourceKey: "s1", status: "published", eventId: "e1" }]
        })};
      }
      return { ok: false, status: 400 };
    },
  });
  
  const client = module.exports as typeof import("./event-drive");
  
  // 1. Successful publish
  const pub = await client.publishDriveItems([{ sourceKey: "s1", title: "T", dj: "DJ", date: "2023-10-15", stagPrice: 999, couplePrice: 1499 }]);
  assert.equal(pub.results[0].status, "published");
  
  // 2. Partial response (handled cleanly by contract)
  const pubPartial = await client.publishDriveItems([{ sourceKey: "partial", title: "T", dj: "DJ", date: "2023-10-15", stagPrice: 999, couplePrice: 1499 }]);
  assert.equal(pubPartial.results[0].status, "error");
  
  // 3. Invalid envelope (missing results array) throws Error
  await assert.rejects(
    client.publishDriveItems([{ sourceKey: "invalid", title: "T", dj: "DJ", date: "2023-10-15", stagPrice: 999, couplePrice: 1499 }]),
    /Invalid publish response/
  );
  
  assert.deepEqual(JSON.parse(JSON.stringify(requests.map(r => r.action))), ["publish", "publish", "publish"]);
});

test("API contracts without automatic publish retry", () => {
  assert.match(clientSource, /eventDriveImportAdmin/);
  assert.match(clientSource, /Bearer \$\{token\}/);
  assert.match(clientSource, /action: "list"/);
  assert.match(clientSource, /action: "extract"/);
  assert.match(clientSource, /action: "publish"/);
  
  assert.doesNotMatch(clientSource, /while\s*\(/);
  assert.doesNotMatch(clientSource, /for\s*\(/); 
  assert.match(clientSource, /throw new EventDriveApiError/);
});
