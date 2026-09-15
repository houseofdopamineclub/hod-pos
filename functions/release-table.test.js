"use strict";

// Offline-only tests for the actual releaseUnusedAllocatedTable handler.
// The loader stubs Firebase Functions/Admin; no endpoint, Firestore project,
// browser, order, payment, or network request is used.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function makeSnapshot(id, value) {
  return {
    id,
    exists: value !== undefined,
    data: () => value,
    ref: null,
  };
}

function makeDb(seed = {}, options = {}) {
  const collections = new Map();
  for (const [name, docs] of Object.entries(seed)) {
    collections.set(name, new Map(Object.entries(docs).map(([id, value]) => [id, { ...value }])));
  }
  const ensure = (name) => {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name);
  };
  const snapFor = (name, id) => {
    const value = ensure(name).get(id);
    const snap = makeSnapshot(id, value);
    snap.ref = refFor(name, id);
    return snap;
  };
  const refFor = (name, id) => ({
    collectionName: name,
    id,
    path: `${name}/${id}`,
    get: async () => snapFor(name, id),
  });
  const queryFor = (name, filters = [], max = Infinity) => ({
    collectionName: name,
    filters,
    max,
    where(field, op, value) {
      assert.equal(op, "==");
      return queryFor(name, [...filters, [field, value]], max);
    },
    limit(value) {
      return queryFor(name, filters, value);
    },
  });
  const readQuery = (query) => {
    const docs = [];
    for (const [id, value] of ensure(query.collectionName)) {
      if (query.filters.every(([field, valueWanted]) => value[field] === valueWanted)) {
        const snap = makeSnapshot(id, value);
        snap.ref = refFor(query.collectionName, id);
        docs.push(snap);
      }
    }
    return { empty: docs.length === 0, docs: docs.slice(0, query.max) };
  };
  const db = {
    collections,
    collection(name) {
      return {
        doc(id) { return refFor(name, id); },
        where(field, op, value) { return queryFor(name, [[field, value]]); },
      };
    },
    async runTransaction(callback) {
      // Firestore retries a transaction when a document read by the callback
      // changes before commit. This deterministic hook performs one such
      // interleaving and deliberately discards the first attempt's writes.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const writes = [];
        const tx = {
          async get(target) {
            if (target && target.collectionName && target.filters) return readQuery(target);
            return target.get();
          },
          set(ref, value, options) { writes.push({ op: "set", ref, value, options }); },
          create(ref, value) {
            if (ensure(ref.collectionName).has(ref.id)) {
              const error = new Error("already exists");
              error.code = 6;
              throw error;
            }
            writes.push({ op: "create", ref, value });
          },
          update(ref, value) { writes.push({ op: "update", ref, value }); },
          delete(ref) { writes.push({ op: "delete", ref }); },
        };
        const result = await callback(tx);
        if (attempt === 0 && options.conflictBeforeCommit) {
          const conflict = options.conflictBeforeCommit;
          const docs = ensure(conflict.collectionName);
          const current = docs.get(conflict.id);
          docs.set(conflict.id, conflict.mutate({ ...(current || {}) }));
          continue;
        }
        for (const write of writes) {
          const docs = ensure(write.ref.collectionName);
          if (write.op === "delete") docs.delete(write.ref.id);
          else if (write.op === "update") docs.set(write.ref.id, { ...(docs.get(write.ref.id) || {}), ...write.value });
          else if (write.op === "set" && write.options && write.options.merge) {
            docs.set(write.ref.id, { ...(docs.get(write.ref.id) || {}), ...write.value });
          } else docs.set(write.ref.id, { ...write.value });
        }
        return result;
      }
    },
  };
  return db;
}

function loadModule(initialDb, caller) {
  const sourcePath = path.join(__dirname, "staff-auth.js");
  const source = fs.readFileSync(sourcePath, "utf8");
  const fieldValue = {
    serverTimestamp: () => ({ __serverTimestamp: true }),
    delete: () => ({ __delete: true }),
    arrayUnion: (...values) => ({ __arrayUnion: values }),
    increment: (value) => ({ __increment: value }),
  };
  const adminStub = {
    apps: [{}],
    firestore: () => initialDb,
    auth: () => ({ verifyIdToken: async () => caller }),
  };
  adminStub.firestore.FieldValue = fieldValue;
  adminStub.firestore.Timestamp = {
    fromDate: (date) => ({ toMillis: () => date.getTime() }),
    fromMillis: (value) => ({ toMillis: () => value }),
  };
  const functionsStub = {
    region: () => functionsStub,
    runWith: () => functionsStub,
    https: { onRequest: (handler) => handler },
    firestore: {
      document: () => ({
        onWrite: (handler) => handler,
        onUpdate: (handler) => handler,
      }),
    },
    logger: { info() {}, error() {} },
  };
  const module = { exports: {} };
  const context = {
    module,
    exports: module.exports,
    __dirname: path.dirname(sourcePath),
    __filename: sourcePath,
    require(request) {
      if (request === "firebase-functions") return functionsStub;
      if (request === "firebase-admin") return adminStub;
      return require(request);
    },
    console,
    Buffer,
    Date,
    Math,
    Number,
    Object,
    JSON,
    Set,
    String,
    process,
  };
  vm.runInNewContext(`(function (require, module, exports, __dirname, __filename) {${source}\n})`,
    context, { filename: sourcePath })(context.require, module, module.exports, context.__dirname, sourcePath);
  return { endpoint: module.exports.releaseUnusedAllocatedTable, db: initialDb };
}

function response() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    set(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; },
  };
}

const CALLER = {
  uid: "CAPTAIN-2",
  staffId: "CAPTAIN-2",
  staffName: "Releaser Captain",
  role: "captain",
  roles: ["captain"],
  authVersion: 4,
};

function reservation(overrides = {}) {
  return {
    tableId: "RT-01",
    floorLabel: "Rooftop",
    bookingRef: "BOOK-1",
    captainName: "Settling Captain",
    settledBy: "Settling Captain",
    tabTotal: 110,
    tabRounds: [{
      roundNum: 1,
      status: "served",
      placedAt: "2026-09-10T19:00:00.000Z",
      items: [{ n: "Cola", p: 100, qty: 1 }],
      roundTotal: 110,
    }],
    paymentStatus: "paid",
    paymentMode: "cash",
    amountPaid: 110,
    paidAt: "2026-09-10T20:00:00.000Z",
    billPrintCount: 1,
    ...overrides,
  };
}

function finalBill(reservationId, tenders, overrides = {}) {
  return {
    kind: "bill",
    reservationId,
    billNumber: "HOD/2026-27/00123",
    createdAt: "2026-09-10T20:00:05.000Z",
    items: [{ n: "Cola", p: 100, qty: 1 }],
    amounts: { total: 110 },
    tenders,
    isDuplicate: false,
    prePayment: false,
    ...overrides,
  };
}

function buildHandler(db, caller = CALLER) {
  return loadModule(db, caller).endpoint;
}

async function invoke(db, body, caller = CALLER) {
  const handler = buildHandler(db, caller);
  const res = response();
  await handler({ method: "POST", headers: { authorization: "Bearer offline-test-token" }, body }, res);
  return res;
}

function seedSettled(paymentMode, tenders, extra = {}) {
  const resv = reservation({ paymentMode, ...extra });
  return makeDb({
    posStaff: { [CALLER.staffId]: { name: CALLER.staffName, canSettle: true, authVersion: 4 } },
    tableReservations: { RESV1: resv },
    posKOTs: { BILL1: finalBill("RESV1", tenders) },
  });
}

async function testAuthFailure() {
  const db = makeDb();
  const res = await invoke(db, { reservationDocId: "RESV1" }, null);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.reason, "forbidden");
}

async function testTenderMatrix() {
  const cases = [
    ["cash", [{ method: "CASH", amount: 110 }]],
    ["card", [{ method: "CARD", amount: 110 }]],
    ["upi", [{ method: "UPI", amount: 110 }]],
    ["split:cash+card+upi", [
      { method: "cash", amount: 40 },
      { method: "card", amount: 30 },
      { method: "upi", amount: 40 },
    ], { paymentSplits: [
      { method: "cash", amount: 40 },
      { method: "card", amount: 30 },
      { method: "upi", amount: 40 },
    ] }],
  ];
  for (const [mode, tenders, extra] of cases) {
    const db = seedSettled(mode, tenders, {
      ...extra,
      // A confirmed final invoice settles fulfillment even when POS has not
      // yet advanced the round's display status beyond preparing.
      tabRounds: [{
        roundNum: 1,
        status: "preparing",
        placedAt: "2026-09-10T19:00:00.000Z",
        items: [{ n: "Cola", p: 100, qty: 1 }],
        roundTotal: 110,
      }],
    });
    const res = await invoke(db, { reservationDocId: "RESV1" });
    assert.equal(res.statusCode, 200, `${mode}: ${JSON.stringify(res.body)}`);
    assert.equal(db.collections.get("tableHistory").get("RESV1").amountPaid, 110);
    assert.equal(db.collections.get("tableHistory").get("RESV1").paymentMode, mode);
    assert.equal(db.collections.get("tableHistory").get("RESV1").captainName, "Settling Captain");
    assert.equal(db.collections.get("tableHistory").get("RESV1").releasedBy, "Releaser Captain");
  }
}

async function testUnsupportedServerTendersAreRejected() {
  const cases = [
    ["wallet+zomato", "zomato"],
    ["wallet+eazydiner", "eazydiner"],
    ["owner-special", "owner-special"],
    ["split:cash", "zomato"],
    ["split:cash", "wallet"],
  ];
  for (const [mode, method] of cases) {
    const tenders = [{ method, amount: 110 }];
    const db = seedSettled(mode, tenders, { paymentSplits: tenders });
    const res = await invoke(db, { reservationDocId: "RESV1" });
    assert.equal(res.statusCode, 409, `${mode}/${method}: ${JSON.stringify(res.body)}`);
    assert.equal(db.collections.get("tableReservations").has("RESV1"), true);
    assert.equal(db.collections.get("tableHistory")?.has("RESV1") || false, false);
    assert.equal(db.collections.get("posSettlementEvidence")?.size || 0, 0);
  }
}

async function testWalletTenderMatrix() {
  const db = seedSettled("wallet+split:cash+upi", [
    { method: "WALLET", amount: 50 },
    { method: "CASH", amount: 20 },
    { method: "UPI", amount: 40 },
  ], {
    walletPaidAmount: 50,
    walletRedemptions: [{ walletRef: "W1", amount: 50, redeemedAt: "2026-09-10T19:45:00.000Z" }],
    paymentSplits: [{ method: "cash", amount: 20 }, { method: "upi", amount: 40 }],
    tabRounds: [{
      roundNum: 1,
      status: "preparing",
      placedAt: "2026-09-10T19:00:00.000Z",
      items: [{ n: "Cola", p: 100, qty: 1 }],
      roundTotal: 110,
    }],
  });
  const res = await invoke(db, { reservationDocId: "RESV1" });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const archive = db.collections.get("tableHistory").get("RESV1");
  assert.deepEqual(archive.paymentSplits, [{ method: "cash", amount: 20 }, { method: "upi", amount: 40 }]);
  assert.equal(archive.walletPaidAmount, 50);
}

async function testAttributionArchiveAndEvidence() {
  const db = seedSettled("cash", [{ method: "CASH", amount: 110 }], {
    captainName: "Original Captain",
    settledBy: "Original Captain",
  });
  const res = await invoke(db, { reservationDocId: "RESV1" });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const archive = db.collections.get("tableHistory").get("RESV1");
  const evidence = db.collections.get("posSettlementEvidence").get(archive.settlementEvidenceId);
  assert.equal(archive.captainName, "Original Captain");
  assert.equal(archive.originalCaptainName, "Original Captain");
  assert.equal(archive.releasedBy, "Releaser Captain");
  assert.equal(archive.releasedByStaffId, CALLER.staffId);
  assert(evidence, "settlement evidence must be archived");
  assert.equal(evidence.captainName, "Original Captain");
  assert.equal(evidence.settledBy, "Original Captain");
  assert.equal(evidence.releasedBy, "Releaser Captain");
  assert.equal(evidence.releasedByStaffId, CALLER.staffId);
  assert.equal(evidence.sourceTableReservationPath, "tableReservations/RESV1");
  assert.equal(evidence.finalBillPath, "posKOTs/BILL1");
}

async function testSafetyBlocks() {
  const unsettled = makeDb({
    posStaff: { [CALLER.staffId]: { canSettle: true, authVersion: 4 } },
    tableReservations: { RESV1: reservation({ paidAt: undefined, paymentMode: undefined }) },
    posKOTs: { BILL1: finalBill("RESV1", [{ method: "CASH", amount: 110 }]) },
  });
  let res = await invoke(unsettled, { reservationDocId: "RESV1" });
  assert.equal(res.statusCode, 409);
  assert.equal(unsettled.collections.get("tableReservations").has("RESV1"), true);

  const preparingAdditionalItems = seedSettled("cash", [{ method: "CASH", amount: 110 }], {
    tabRounds: [
      reservation().tabRounds[0],
      {
        roundNum: 2,
        status: "preparing",
        items: [{ n: "New order", p: 20, qty: 1 }],
        roundTotal: 20,
      },
    ],
  });
  res = await invoke(preparingAdditionalItems, { reservationDocId: "RESV1" });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.reason, "order_changed");

  const preparingStaleBill = seedSettled("cash", [{ method: "CASH", amount: 110 }], {
    billStale: true,
    tabRounds: [
      reservation().tabRounds[0],
      {
        roundNum: 2,
        status: "preparing",
        items: [{ n: "New order", p: 20, qty: 1 }],
        roundTotal: 20,
      },
    ],
  });
  res = await invoke(preparingStaleBill, { reservationDocId: "RESV1" });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.reason, "bill_stale");

  const servedAdditionalItems = seedSettled("cash", [{ method: "CASH", amount: 110 }], {
    tabRounds: [
      reservation().tabRounds[0],
      {
        roundNum: 2,
        status: "served",
        items: [{ n: "New order", p: 20, qty: 1 }],
        roundTotal: 20,
      },
    ],
  });
  res = await invoke(servedAdditionalItems, { reservationDocId: "RESV1" });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.reason, "order_changed");

  const incomplete = makeDb({
    posStaff: { [CALLER.staffId]: { canSettle: true, authVersion: 4 } },
    tableReservations: { RESV1: reservation() },
  });
  res = await invoke(incomplete, { reservationDocId: "RESV1" });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.reason, "final_bill_pending");

  const wrongSession = makeDb({
    posStaff: { [CALLER.staffId]: { canSettle: true, authVersion: 4 } },
    tableReservations: { RESV1: reservation({ bookingRef: "BOOK-CURRENT" }) },
    posKOTs: {
      BILL1: finalBill("RESV1", [{ method: "CASH", amount: 110 }], { bookingRef: "BOOK-OTHER" }),
    },
  });
  res = await invoke(wrongSession, { reservationDocId: "RESV1" });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.reason, "final_bill_pending");
}

async function testBillQuerySaturationFailsClosed() {
  const bills = {};
  for (let index = 0; index < 500; index += 1) {
    bills[`BILL${index}`] = finalBill("RESV1", [{ method: "CASH", amount: 110 }], {
      billNumber: `HOD/2026-27/${String(index).padStart(5, "0")}`,
    });
  }
  const db = makeDb({
    posStaff: { [CALLER.staffId]: { canSettle: true, authVersion: 4 } },
    tableReservations: { RESV1: reservation() },
    posKOTs: bills,
  });
  const res = await invoke(db, { reservationDocId: "RESV1" });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.reason, "bill_evidence_overflow");
  assert.equal(db.collections.get("tableReservations").has("RESV1"), true);
}

async function testMarkerValidationAndCollision() {
  for (const bookingRef of ["BOOK/SLASH", "x".repeat(301)]) {
    const db = makeDb({
      posStaff: { [CALLER.staffId]: { canSettle: true, authVersion: 4 } },
      tableReservations: { RESV1: { tableId: "RT-01", bookingRef } },
    });
    const res = await invoke(db, { reservationDocId: "RESV1" });
    assert.equal(res.statusCode, 200, `${bookingRef}: ${JSON.stringify(res.body)}`);
    assert.equal(db.collections.get("releasedReservations").has("RESV1"), true);
    assert.equal(db.collections.get("releasedReservations").has(bookingRef), false);
  }

  const collision = makeDb({
    posStaff: { [CALLER.staffId]: { canSettle: true, authVersion: 4 } },
    tableReservations: { RESV1: { tableId: "RT-01", bookingRef: "BOOK-COLLIDE" } },
    releasedReservations: { "BOOK-COLLIDE": { reservationDocId: "OTHER-RESERVATION" } },
  });
  const res = await invoke(collision, { reservationDocId: "RESV1" });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.reason, "marker_collision");
  assert.equal(collision.collections.get("tableReservations").has("RESV1"), true);
}

async function testTransactionRetrySeesNewRound() {
  const db = makeDb({
    posStaff: { [CALLER.staffId]: { canSettle: true, authVersion: 4 } },
    tableReservations: { RESV1: reservation() },
    posKOTs: { BILL1: finalBill("RESV1", [{ method: "CASH", amount: 110 }]) },
  }, {
    conflictBeforeCommit: {
      collectionName: "tableReservations",
      id: "RESV1",
      mutate(value) {
        return {
          ...value,
          tabRounds: [...(value.tabRounds || []), {
            roundNum: 2,
            status: "served",
            items: [{ n: "New order", p: 20, qty: 1 }],
            roundTotal: 20,
          }],
        };
      },
    },
  });
  const res = await invoke(db, { reservationDocId: "RESV1" });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.reason, "order_changed");
  assert.equal(db.collections.get("tableReservations").has("RESV1"), true);
  assert.equal(db.collections.get("tableHistory")?.size || 0, 0);
}

async function testRetryIsIdempotentAndDeterministic() {
  const db = seedSettled("cash", [{ method: "CASH", amount: 110 }]);
  const first = await invoke(db, { reservationDocId: "RESV1" });
  const second = await invoke(db, { reservationDocId: "RESV1" });
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.deepEqual(second.body, first.body);
  assert.equal(db.collections.get("tableHistory").size, 1);
  assert.equal(db.collections.get("posSettlementEvidence").size, 1);
  assert.equal(db.collections.get("releasedReservations").size, 1);
}

async function testUnusedAndVoided() {
  const unused = makeDb({
    posStaff: { [CALLER.staffId]: { canSettle: true, authVersion: 4 } },
    tableReservations: { RESV1: { tableId: "RT-01", bookingRef: "BOOK-1" } },
  });
  let res = await invoke(unused, { reservationDocId: "RESV1" });
  assert.equal(res.statusCode, 200);

  const voided = makeDb({
    posStaff: { [CALLER.staffId]: { canSettle: true, authVersion: 4 } },
    tableReservations: { RESV1: {
      tableId: "RT-01", bookingRef: "BOOK-1", status: "voided", tabTotal: 0,
      tabRounds: [], voidLog: [{ at: "2026-09-10T20:00:00Z", by: "Settling Captain" }],
    } },
    // Permanent original KOT evidence remains after the row was corrected to
    // zero; this is the legacy fully-voided success path.
    posKOTs: { OLD_KOT: { reservationId: "RESV1", roundNum: 1, items: [{ n: "Voided", qty: 1 }] } },
  });
  res = await invoke(voided, { reservationDocId: "RESV1" });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(voided.collections.get("tableHistory").get("RESV1").voidLog.length, 1);

  const zeroed = makeDb({
    posStaff: { [CALLER.staffId]: { canSettle: true, authVersion: 4 } },
    tableReservations: { RESV1: {
      tableId: "RT-01", bookingRef: "BOOK-ZERO", tabTotal: 0,
      tabRounds: [{ roundNum: 1, items: [{ n: "Removed", p: 50, qty: 0 }] }],
    } },
    // Older permanent KOT remains, while the live round was corrected to zero.
    posKOTs: { OLD_KOT: { reservationId: "RESV1", roundNum: 1, items: [{ n: "Removed", qty: 1 }] } },
  });
  res = await invoke(zeroed, { reservationDocId: "RESV1" });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
}

async function testLegacyWalletOnlyNeedsNoInvoice() {
  const walletOnly = makeDb({
    posStaff: { [CALLER.staffId]: { canSettle: true, authVersion: 4 } },
    tableReservations: { RESV1: {
      tableId: "RT-01", bookingRef: "BOOK-WALLET", tabTotal: 75,
      paymentStatus: "paid", paymentMode: "wallet", amountPaid: 75,
      paidAt: "2026-09-10T20:00:00.000Z", walletPaidAmount: 75,
      walletRedemptions: [{ walletRef: "W1", amount: 75 }],
      // Deliberately no posKOTs final invoice: legacy wallet-only release
      // remains valid and must not wait on fire-and-forget bill printing.
    } },
  });
  const res = await invoke(walletOnly, { reservationDocId: "RESV1" });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(walletOnly.collections.get("tableHistory").get("RESV1").releaseReason, "wallet-only-settled");
}

function testClientDispatchIsProtected() {
  const supportedMode = /^(?:wallet\+)?(?:cash|card|upi|split:(?:cash|card|upi)(?:\+(?:cash|card|upi))*)$/;
  for (const mode of ["cash", "card", "UPI", "split:cash+card+upi", "wallet+cash", " wallet+split:cash+upi "]) {
    assert.equal(supportedMode.test(mode.trim().toLowerCase()), true, `ordinary mode ${mode}`);
  }
  for (const mode of ["wallet", "wallet+zomato", "wallet+eazydiner", "zomato", "aggregator", "wallet+aggregator", "owner", "nccomp", "billdue"]) {
    assert.equal(supportedMode.test(mode.trim().toLowerCase()), false, `manager/aggregator mode ${mode}`);
  }
  for (const file of [
    path.join(__dirname, "../artifacts/pos-system/src/lib/firestore-hod.ts"),
  ]) {
    const source = fs.readFileSync(file, "utf8");
    const release = source.slice(source.indexOf("export async function releaseTable("), source.indexOf("\n// 🩹 v3.4", source.indexOf("export async function releaseTable(")));
    assert.match(release, /serverOrdinarySettlement/);
    assert.match(release, /supportedOrdinarySettlementMode/);
    assert.match(release, /String\(\(reservation as any\)\.paymentMode \|\| ""\)\.trim\(\)\.toLowerCase\(\)/);
    assert.match(release, /await serverReleaseUnusedAllocatedTable\(docId\)/);
    assert(release.indexOf("if (STAFF_AUTH_ENABLED &&") < release.indexOf("await addDoc(collection(db, TABLE_HISTORY_COL), archive"));
    assert.match(release, /await addDoc\(collection\(db, TABLE_HISTORY_COL\), archive\)/);
    assert.match(release, /await deleteDoc\(doc\(db, TABLE_RES_COL, docId\)\)/);
  }
}

async function main() {
  await testAuthFailure();
  await testTenderMatrix();
  await testUnsupportedServerTendersAreRejected();
  await testWalletTenderMatrix();
  await testAttributionArchiveAndEvidence();
  await testSafetyBlocks();
  await testBillQuerySaturationFailsClosed();
  await testMarkerValidationAndCollision();
  await testTransactionRetrySeesNewRound();
  await testRetryIsIdempotentAndDeterministic();
  await testUnusedAndVoided();
  await testLegacyWalletOnlyNeedsNoInvoice();
  testClientDispatchIsProtected();
  console.log("release-table offline tests: PASS");
}

if (require.main === module) main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

module.exports = { main };