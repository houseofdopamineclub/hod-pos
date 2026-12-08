"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const P = require("./policy");
const A = require("./audience");
const { createService } = require("./service");

function fakeDb() {
  const records = new Map(); let queue = Promise.resolve();
  const apply = (old, delta) => {
    const out = { ...(old || {}) };
    for (const [k, v] of Object.entries(delta)) out[k] = v && typeof v === "object" && "__inc" in v ? Number(out[k] || 0) + v.__inc : v;
    return out;
  };
  const snap = ref => ({ ref, id: ref.id, exists: records.has(ref.path), data: () => records.has(ref.path) ? structuredClone(records.get(ref.path)) : undefined });
  const doc = path => ({ path, id: path.split("/").pop(), get: async () => snap(doc(path)), collection: n => collection(path + "/" + n),
    create: async d => { assert.equal(records.has(path), false, "create on existing " + path); records.set(path, apply({}, d)); },
    set: async (d, o) => records.set(path, apply(o?.merge ? records.get(path) : {}, d)),
    update: async d => { if (!records.has(path)) throw Error("not found " + path); records.set(path, apply(records.get(path), d)); },
    delete: async () => records.delete(path) });
  function collection(path, filters = [], max = Infinity) {
    return { doc: id => doc(path + "/" + id), where: (k, op, v) => collection(path, [...filters, [k, op, v]], max), limit: n => collection(path, filters, n),
      get: async () => {
        const docs = [...records.keys()].filter(k => k.startsWith(path + "/") && !k.slice(path.length + 1).includes("/")).sort().map(doc).map(snap)
          .filter(s => filters.every(([k, op, v]) => op === "in" ? v.includes(s.data()[k]) : s.data()[k] === v)).slice(0, max);
        return { docs, empty: !docs.length, size: docs.length };
      } };
  }
  return { records, collection,
    batch() { const w = []; return { set: (r, d, o) => w.push(() => r.set(d, o)), commit: async () => { for (const f of w) await f(); } }; },
    runTransaction(fn) {
      const run = queue.then(async () => {
        const writes = []; let wrote = false;
        const result = await fn({ get: async r => { assert.equal(wrote, false); return snap(r); },
          set: (r, d, o) => { wrote = true; writes.push(() => r.set(d, o)); }, create: (r, d) => { wrote = true; writes.push(() => r.create(d)); },
          update: (r, d) => { wrote = true; writes.push(() => r.update(d)); }, delete: r => { wrote = true; writes.push(() => r.delete()); } });
        for (const w of writes) await w(); return result;
      }); queue = run.catch(() => {}); return run;
    } };
}

const AUTOMATION_ID = "1233090023228547";
function setup({ quality = "GREEN", sendError = null, hourIst = 14, phoneId = AUTOMATION_ID, sources = {} } = {}) {
  const db = fakeDb(), sends = [];
  let clock = Date.UTC(2026, 11, 7, hourIst - 5, 30);
  const fetchImpl = async (url, opt) => {
    const ok = data => ({ ok: true, status: 200, json: async () => data });
    if (url.includes("/phone_numbers")) return ok({ data: [
      { id: AUTOMATION_ID, display_phone_number: "+91 96864 44906", platform_type: "CLOUD_API", quality_rating: quality, status: "CONNECTED" },
      { id: P.OPERATIONAL_PHONE_ID, display_phone_number: "+91 93536 87198", platform_type: "CLOUD_API", quality_rating: "GREEN", status: "CONNECTED" }] });
    if (url.includes("/message_templates?name=")) {
      const name = decodeURIComponent(url.match(/name=([^&]+)/)[1]);
      const t = [...db.records.values()].find(r => r.name === name);
      return ok({ data: [{ id: "m1", name, language: "en", status: "APPROVED", category: "MARKETING", components: P.payload(t).components }] });
    }
    if (url.endsWith("/message_templates")) return ok({ id: "m1", status: "PENDING", category: "MARKETING" });
    if (url.endsWith("/messages")) {
      const body = JSON.parse(opt.body); sends.push({ url, body });
      if (sendError) return { ok: false, status: 400, json: async () => ({ error: { code: sendError } }) };
      return ok({ messages: [{ id: "wamid." + sends.length }] });
    }
    throw Error("unexpected " + url);
  };
  const admin = { firestore: { FieldValue: { serverTimestamp: () => 1 } } };
  async function* scan(source) { if (sources[source]) yield sources[source]; }
  const svc = createService({ db, admin, fetchImpl, now: () => clock, env: { WHATSAPP_TOKEN: "x", WHATSAPP_AUTOMATION_PHONE_ID: phoneId },
    inc: n => ({ __inc: n }), scan });
  return { db, svc, sends, setClock: v => { clock = v; }, caller: { uid: "boss1" } };
}
const SOURCES = {
  bookings: [
    { phoneNorm: "9000000001", name: "Priya S", entryType: "female", date: "2026-12-05", eventId: "ev_aaa", eventTitle: "ZIA NIGHT" },
    { phoneNorm: "9000000002", name: "Rahul", entryType: "stag", date: "2026-08-01", eventId: "ev_old" },
    { phoneNorm: "9000000003", name: "Couple", type: "couple", date: "2026-12-05", eventId: "ev_aaa" },
    { phoneNorm: "9000000009", name: "Cancelled", type: "stag", date: "2026-12-05", status: "cancelled" },
  ],
  tableHistory: [{ phone: "+91 90000 00004", customerName: "Table Guy", date: "2026-11-20" }],
  whatsappInboxConversations: [{ __id: "919000000005", lastInboundMetaTimestampMs: Date.UTC(2026, 11, 1) }, { __id: "919686444906", lastInboundMetaTimestampMs: 5 }],
};
async function approvedTemplate(svc, caller) {
  const { template } = await svc.saveTemplate({ draft: P.defaultDraft }, caller);
  await svc.submitTemplate({ templateId: template.id }, caller);
  return template.id;
}

test("template validation: marketing only, STOP footer always added, one name variable", () => {
  const t = P.validate(P.defaultDraft);
  assert.equal(t.category, "MARKETING");
  const pl = P.payload({ ...t, name: "hod_promo_x" });
  assert.equal(pl.components.find(c => c.type === "FOOTER").text, P.FOOTER);
  assert.throws(() => P.validate({ ...P.defaultDraft, body: "Hi {{1}} and {{2}} ok", examples: ["a", "b"] }), /template_invalid/);
  assert.equal(P.firstName("  priya sharma"), "Priya");
  assert.equal(P.firstName("9876"), "there");
});

test("audience filters: groups, last 30 days, event, pasted list; skips our own numbers and cancelled", async () => {
  const { svc, caller } = setup({ sources: SOURCES });
  const r = await svc.refreshIndex(caller);
  assert.equal(r.count, 5);
  const count = async f => (await svc.audience(f)).people.length;
  assert.equal(await count({ mode: "customers" }), 5);
  assert.equal(await count({ mode: "customers", groups: ["ladies"] }), 1);
  assert.equal(await count({ mode: "customers", groups: ["ladies", "couples"] }), 2);
  assert.equal(await count({ mode: "customers", groups: ["tables"] }), 1);
  assert.equal(await count({ mode: "customers", period: "30" }), 4);
  assert.equal(await count({ mode: "customers", eventId: "ev_aaa" }), 2);
  assert.equal(await count({ mode: "customers", period: "range", from: "2026-08-01", to: "2026-08-31" }), 1);
  const list = await svc.audience({ mode: "list", numbers: "9000000001\n+91 98765 43210, 98765 43210\nabc" });
  assert.deepEqual([list.people.length, list.duplicates, list.invalid], [2, 1, 1]);
  assert.equal(list.people[0].name, "Priya S");
});

test("STOP opt-outs (club list and the bot's academy list) are always excluded", async () => {
  const { db, svc, caller } = setup({ sources: SOURCES });
  await svc.refreshIndex(caller);
  await db.collection("privateClubPromoSuppression").doc(P.hash("919000000001")).set({ x: 1 });
  await db.collection("privateAcademySuppression").doc(P.hash("919000000003")).set({ x: 1 });
  const a = await svc.audience({ mode: "customers" });
  assert.equal(a.people.length, 3); assert.equal(a.optedOut, 2);
});

test("refuses to run from the operational number", async () => {
  const { svc } = setup({ phoneId: P.OPERATIONAL_PHONE_ID });
  await assert.rejects(svc.sender(), /wrong_sender/);
});

test("full send: preview → launch → batch sends with first name → receipts and replies counted", async () => {
  const { db, svc, sends, caller } = setup({ sources: SOURCES });
  await svc.refreshIndex(caller);
  const templateId = await approvedTemplate(svc, caller);
  const pv = await svc.launchPreview({ name: "Sat promo", templateId, filter: { mode: "customers", groups: ["ladies", "couples"] } }, caller);
  assert.equal(pv.willSend, 2);
  const { campaignId } = await svc.start({ previewId: pv.previewId, confirm: true }, caller);
  await assert.rejects(svc.start({ previewId: pv.previewId, confirm: true }, caller), /launch_preview_expired/);
  const c0 = (await db.collection("privateClubPromoCampaigns").doc(campaignId).get()).data();
  await svc.runTick(campaignId, c0.tick);
  assert.equal(sends.length, 2);
  assert.ok(sends.every(s => s.url.includes(AUTOMATION_ID)));
  assert.equal(sends.find(s => s.body.to === "919000000001").body.template.components[0].parameters[0].text, "Priya");
  const c1 = (await db.collection("privateClubPromoCampaigns").doc(campaignId).get()).data();
  assert.equal(c1.sent, 2);
  await svc.runTick(campaignId, c1.tick);
  assert.equal((await db.collection("privateClubPromoCampaigns").doc(campaignId).get()).data().state, "completed");
  // receipts
  const msgs = await db.collection("whatsappInboxConversations").doc("919000000001").collection("messages").get();
  const m = msgs.docs[0].data();
  await svc.messageChanged({ ...m, status: "read" }, m, "919000000001");
  await svc.messageChanged({ direction: "inbound", text: "STOP", metaTimestampMs: m.createdAtMs + 1000 }, null, "919000000001");
  const c2 = (await db.collection("privateClubPromoCampaigns").doc(campaignId).get()).data();
  assert.deepEqual([c2.delivered, c2.read, c2.replied, c2.optedOut], [1, 1, 1, 1]);
  assert.ok((await db.collection("privateClubPromoSuppression").doc(P.hash("919000000001")).get()).exists);
  // summary is not bumped in the inbox list (no lastActivityAtMs)
  assert.equal((await db.collection("whatsappInboxConversations").doc("919000000001").get()).data().lastActivityAtMs, undefined);
});

test("auto-pause on quality drop, outside send hours waits, and recent-promo guard skips", async () => {
  const s1 = setup({ sources: SOURCES, quality: "YELLOW" });
  await s1.svc.refreshIndex(s1.caller);
  const tid = await approvedTemplate(s1.svc, s1.caller);
  await assert.rejects(s1.svc.launchPreview({ name: "x1", templateId: tid, filter: { mode: "customers" } }, s1.caller), /sender_unhealthy/);

  const s2 = setup({ sources: SOURCES, hourIst: 23 });
  await s2.svc.refreshIndex(s2.caller);
  const t2 = await approvedTemplate(s2.svc, s2.caller);
  const pv = await s2.svc.launchPreview({ name: "late", templateId: t2, filter: { mode: "customers" } }, s2.caller);
  const { campaignId } = await s2.svc.start({ previewId: pv.previewId, confirm: true }, s2.caller);
  const c = (await s2.db.collection("privateClubPromoCampaigns").doc(campaignId).get()).data();
  await s2.svc.runTick(campaignId, c.tick);
  assert.equal(s2.sends.length, 0);
  assert.equal((await s2.db.collection("privateClubPromoCampaigns").doc(campaignId).get()).data().state, "waiting");

  const s3 = setup({ sources: SOURCES });
  await s3.svc.refreshIndex(s3.caller);
  await s3.db.collection("privateClubPromoContacts").doc(P.hash("919000000001")).set({ lastPromoAtMs: Date.UTC(2026, 11, 6) });
  const t3 = await approvedTemplate(s3.svc, s3.caller);
  const pv3 = await s3.svc.launchPreview({ name: "x3", templateId: t3, filter: { mode: "customers", groups: ["ladies"] } }, s3.caller);
  const r3 = await s3.svc.start({ previewId: pv3.previewId, confirm: true }, s3.caller);
  const c3 = (await s3.db.collection("privateClubPromoCampaigns").doc(r3.campaignId).get()).data();
  await s3.svc.runTick(r3.campaignId, c3.tick);
  assert.equal(s3.sends.length, 0);
  assert.equal((await s3.db.collection("privateClubPromoCampaigns").doc(r3.campaignId).get()).data().skipped, 1);
});

test("Meta spam-limit error pauses instead of burning the list", async () => {
  const s = setup({ sources: SOURCES, sendError: 131048 });
  await s.svc.refreshIndex(s.caller);
  const tid = await approvedTemplate(s.svc, s.caller);
  const pv = await s.svc.launchPreview({ name: "spam", templateId: tid, filter: { mode: "customers" } }, s.caller);
  const { campaignId } = await s.svc.start({ previewId: pv.previewId, confirm: true }, s.caller);
  const c = (await s.db.collection("privateClubPromoCampaigns").doc(campaignId).get()).data();
  await s.svc.runTick(campaignId, c.tick);
  assert.equal(s.sends.length, 1);
  assert.equal((await s.db.collection("privateClubPromoCampaigns").doc(campaignId).get()).data().state, "paused");
});

test("daily safe limit starts at 250 and doubles only after a busy, healthy day", async () => {
  const { db, svc, setClock } = setup();
  assert.equal(await svc.preview({ filter: { mode: "list", numbers: "9000000001" } }).then(r => r.dailyCap), 250);
  await db.collection("privateClubPromoState").doc("sender").set({ day: "2026-12-06", cap: 250, sentToday: 240 });
  assert.equal((await svc.preview({ filter: { mode: "list", numbers: "9000000001" } })).dailyCap, 500);
  await db.collection("privateClubPromoState").doc("sender").set({ day: "2026-12-06", cap: 500, sentToday: 100 });
  assert.equal((await svc.preview({ filter: { mode: "list", numbers: "9000000001" } })).dailyCap, 500);
  setClock(Date.UTC(2026, 11, 7, 8));
});

test("event guests: door walk-in covers join that night's event and counts are unique people", () => {
  const b = A.createBuilder();
  const add = (src, d) => b.add(A.classify(src, d));
  // Same person booked twice for the same event → counted once.
  add("bookings", { phoneNorm: "9000000001", name: "Priya", entryType: "female", date: "2026-12-05", eventId: "ev_aaa", eventTitle: "ZIA" });
  add("bookings", { phoneNorm: "9000000001", name: "Priya", entryType: "female", date: "2026-12-05", eventId: "ev_aaa" });
  // Walk-in cover on the event night (no eventId) → joins ev_aaa.
  add("covers", { phone: "9000000007", name: "Walk In", date: "2026-12-05" });
  // Same walk-in also booked → still one person.
  add("covers", { phone: "9000000001", name: "Priya", date: "2026-12-05" });
  // Cover on a night with no event → joins nothing.
  add("covers", { phone: "9000000008", name: "Other Night", date: "2026-12-06" });
  const out = b.finish();
  const ev = out.events.find(e => e.id === "ev_aaa");
  assert.equal(ev.guests, 2);
  const rows = out.chunks.flat();
  const sel = A.select({ mode: "customers", groups: [], from: "", to: "", eventId: "ev_aaa" }, rows, out.events);
  assert.deepEqual(sel.people.map(p => p.phone).sort(), ["919000000001", "919000000007"].sort());
});
