"use strict";
const crypto = require("node:crypto");
const P = require("./policy");
const A = require("./audience");

const TEMPLATES = "privateClubPromoTemplates";
const CAMPAIGNS = "privateClubPromoCampaigns";
const PREVIEWS = "privateClubPromoPreviews";
const INDEX = "privateClubPromoIndex";
const SUPPRESSION = "privateClubPromoSuppression";
const ACADEMY_SUPPRESSION = "privateAcademySuppression"; // the live bot records every STOP here
const CONTACTS = "privateClubPromoContacts";
const STATE = "privateClubPromoState";
const INBOX = "whatsappInboxConversations";

const BATCH = 25;
const START_DAILY_CAP = 250, MAX_DAILY_CAP = 10000;
const SEND_FROM_HOUR = 11, SEND_TO_HOUR = 21; // IST; never promote late at night
const RECENT_PROMO_MS = 72 * 3600000;
const REPLY_WINDOW_MS = 72 * 3600000;
const MAX_AUDIENCE = 50000;
const DEFAULT_PRICE_INR = 0.86;
const PAUSE_CODES = [4, 10, 190, 200, 368, 80007, 130429, 131031, 131048, 131056];
const mustPause = code => PAUSE_CODES.includes(code) || (code >= 132000 && code <= 132016);
const rank = s => ({ sent: 1, delivered: 2, read: 3 }[s] || 0);

function createService({ db, admin, fetchImpl = fetch, now = Date.now, env = process.env, inc, scan }) {
  inc = inc || (n => admin.firestore.FieldValue.increment(n));
  const campaigns = db.collection(CAMPAIGNS);
  const stateRef = db.collection(STATE).doc("sender");
  const settingsRef = db.collection(STATE).doc("settings");
  const metaRef = db.collection(INDEX).doc("meta");

  async function meta(path, body) {
    if (!env.WHATSAPP_TOKEN || !env.WHATSAPP_AUTOMATION_PHONE_ID) throw Error("sender_not_configured");
    let r, data;
    try {
      r = await fetchImpl(`https://graph.facebook.com/v21.0/${path}`, {
        method: body ? "POST" : "GET",
        headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000),
      });
      data = await r.json();
    } catch { throw Object.assign(Error("meta_outcome_unknown"), { unknown: true }); }
    if (!r.ok || data.error) throw Object.assign(Error("meta_rejected"), {
      code: Number(data.error?.code || r.status), unknown: r.status >= 500,
      detail: String(data.error?.error_user_msg || data.error?.message || "").replace(/\bEAA[A-Za-z0-9_-]+\b/g, "[redacted]").slice(0, 300),
    });
    return data;
  }

  // ── Sender: must be 96864 44906 on Cloud API. Never the operational number.
  async function sender() {
    const id = String(env.WHATSAPP_AUTOMATION_PHONE_ID || "");
    if (!id) throw Error("sender_not_configured");
    if (id === P.OPERATIONAL_PHONE_ID) throw Error("wrong_sender");
    const r = await meta(`${P.WABA}/phone_numbers?fields=id,display_phone_number,platform_type,quality_rating,status,whatsapp_business_manager_messaging_limit`);
    const row = (r.data || []).find(p => p.id === id);
    if (!row || P.phone(row.display_phone_number) !== P.SENDER || row.platform_type !== "CLOUD_API") throw Error("wrong_sender");
    const health = { phoneNumber: row.display_phone_number, quality: row.quality_rating || "UNKNOWN", status: row.status || "",
      limit: row.whatsapp_business_manager_messaging_limit || "", checkedAtMs: now() };
    health.healthy = health.quality === "GREEN" && health.status === "CONNECTED";
    return health;
  }

  async function boss(req) {
    const m = String(req.headers.authorization || "").match(/^Bearer (.+)$/);
    if (!m) return null;
    try {
      const c = await admin.auth().verifyIdToken(m[1]);
      if (typeof c.staffId !== "string" || c.uid !== c.staffId) return null;
      const snap = await db.collection("posStaff").doc(c.staffId).get(), row = snap.data();
      if (!snap.exists || row.active === false || !Number.isInteger(row.authVersion) || c.authVersion !== row.authVersion) return null;
      if (!(Array.isArray(row.roles) ? row.roles : [row.role]).includes("admin")) return null;
      if (c.boss !== true && !(Array.isArray(c.roles) ? c.roles : [c.role]).includes("admin")) return null;
      return c;
    } catch { return null; }
  }

  // ── Templates
  const tref = id => { if (!/^[a-f0-9]{24}$/.test(String(id))) throw Error("invalid_input"); return db.collection(TEMPLATES).doc(id); };
  async function getTemplate(id) { const d = await tref(id).get(); if (!d.exists) throw Error("not_found"); return { ...d.data(), id: d.id }; }
  async function listTemplates() {
    const q = await db.collection(TEMPLATES).limit(301).get();
    if (q.docs.length > 300) throw Error("template_capacity");
    return q.docs.map(d => ({ ...d.data(), id: d.id })).sort((a, b) => b.createdAtMs - a.createdAtMs);
  }
  async function saveTemplate(b, caller) {
    const draft = P.validate(b.draft);
    const id = crypto.randomBytes(12).toString("hex");
    const t = { ...draft, id, name: P.PREFIX + id, status: "DRAFT", reason: "", actualCategory: "", createdAtMs: now(), createdBy: caller.uid };
    await tref(id).create(t);
    return { template: t };
  }
  async function submitTemplate(b, caller) {
    const ref = tref(b.templateId); let t;
    await sender();
    await db.runTransaction(async tx => {
      const d = await tx.get(ref);
      if (!d.exists) throw Error("not_found");
      if (d.data().status !== "DRAFT") throw Error("template_immutable");
      t = { ...d.data(), id: d.id }; P.validate(t);
      tx.update(ref, { status: "SUBMITTING", submittedBy: caller.uid, submittedAtMs: now() });
    });
    try {
      const r = await meta(`${P.WABA}/message_templates`, P.payload(t));
      await ref.update({ status: r.status || "PENDING", metaId: r.id || "", actualCategory: r.category || "", reason: "" });
    } catch (e) {
      await ref.update({ status: e.unknown ? "SUBMISSION_UNKNOWN" : "REJECTED",
        reason: e.unknown ? "Meta did not confirm. Tap Refresh status; do not submit again." : `Meta refused (${e.code || e.message}). ${e.detail || "Make a corrected copy."}` });
    }
    return { template: await getTemplate(b.templateId) };
  }
  async function templateStatus(id) {
    const t = await getTemplate(id);
    if (t.status === "DRAFT") return t;
    const r = await meta(`${P.WABA}/message_templates?name=${encodeURIComponent(t.name)}&fields=id,name,status,language,category,components,rejected_reason&limit=50`);
    const remote = (r.data || []).find(x => x.name === t.name && x.language === t.language);
    const update = remote ? { status: remote.status, actualCategory: remote.category || "", metaId: remote.id,
      reason: String(remote.rejected_reason && remote.rejected_reason !== "NONE" ? remote.rejected_reason : "").slice(0, 300), matches: P.matches(t, remote), checkedAtMs: now() }
      : { status: ["SUBMITTING", "SUBMISSION_UNKNOWN", "PENDING"].includes(t.status) ? "SUBMISSION_UNKNOWN" : t.status, checkedAtMs: now(), matches: false };
    await tref(id).set(update, { merge: true });
    return { ...t, ...update };
  }
  async function refreshTemplates() {
    const all = await listTemplates(), out = [];
    for (const t of all) out.push(["PENDING", "SUBMITTING", "SUBMISSION_UNKNOWN", "IN_APPEAL", "APPROVED", "PAUSED"].includes(t.status)
      ? await templateStatus(t.id).catch(() => t) : t);
    return out;
  }
  async function approved(id) {
    const t = await templateStatus(id);
    if (t.status !== "APPROVED" || t.matches !== true || t.actualCategory !== "MARKETING") throw Error("template_not_approved");
    return t;
  }
  async function testTemplate(b, caller) {
    const to = P.phone(b.phone);
    if (!to || b.confirmOwnNumber !== true) throw Error("test_confirmation_required");
    const t = await approved(b.templateId);
    const health = await sender();
    if (!health.healthy) throw Error("sender_unhealthy");
    const limitRef = db.collection(STATE).doc("test_" + P.hash(caller.uid).slice(0, 32));
    await db.runTransaction(async tx => {
      const [l, s1, s2] = await Promise.all([tx.get(limitRef), tx.get(db.collection(SUPPRESSION).doc(P.hash(to))), tx.get(db.collection(ACADEMY_SUPPRESSION).doc(P.hash(to)))]);
      if (s1.exists || s2.exists) throw Error("recipient_opted_out");
      const r = l.data() || {}, fresh = Number(r.until || 0) <= now();
      if (!fresh && r.count >= 10) throw Error("rate_limited");
      tx.set(limitRef, { count: fresh ? 1 : r.count + 1, until: fresh ? now() + 86400000 : r.until });
    });
    const r = await meta(`${env.WHATSAPP_AUTOMATION_PHONE_ID}/messages`, { messaging_product: "whatsapp", to, type: "template", template: P.sendTemplate(t, "") });
    return { sent: !!r.messages?.[0]?.id };
  }

  // ── Customer index (owner taps "Refresh customer list")
  async function refreshIndex(caller) {
    const lease = crypto.randomUUID();
    await db.runTransaction(async tx => {
      const m = (await tx.get(metaRef)).data() || {};
      if (Number(m.buildingUntilMs || 0) > now()) throw Error("index_busy");
      tx.set(metaRef, { buildingUntilMs: now() + 9 * 60000, buildLease: lease }, { merge: true });
    });
    try {
      const builder = A.createBuilder(), scanned = {};
      for (const [source, fields] of Object.entries(A.SOURCES)) {
        scanned[source] = 0;
        for await (const page of scan(source, fields)) for (const d of page) { scanned[source]++; builder.add(A.classify(source, d)); }
      }
      const built = builder.finish(), old = (await metaRef.get()).data() || {};
      const generation = crypto.randomBytes(6).toString("hex");
      for (let i = 0; i < built.chunks.length; i++)
        await db.collection(INDEX).doc(`g_${generation}_${i}`).set({ rows: built.chunks[i].map(r => JSON.stringify(r)) });
      await metaRef.set({ generation, chunks: built.chunks.length, count: built.count, events: built.events, groups: built.groups,
        scanned, builtAtMs: now(), builtBy: caller?.uid || "scheduler", buildingUntilMs: 0, buildLease: "" });
      for (let i = 0; i < Number(old.chunks || 0); i++) if (old.generation) await db.collection(INDEX).doc(`g_${old.generation}_${i}`).delete().catch(() => {});
      return { count: built.count, scanned };
    } catch (e) {
      await metaRef.set({ buildingUntilMs: 0 }, { merge: true });
      throw e;
    }
  }
  async function loadIndex() {
    const m = (await metaRef.get()).data();
    if (!m?.generation) throw Error("index_missing");
    const docs = await Promise.all(Array.from({ length: m.chunks }, (_, i) => db.collection(INDEX).doc(`g_${m.generation}_${i}`).get()));
    const rows = docs.flatMap(d => (d.data()?.rows || []).map(r => JSON.parse(r)));
    return { meta: m, rows };
  }
  function today() { return A.istDate(now()); }

  async function suppressed(phones) {
    const ids = new Set();
    for (const coll of [SUPPRESSION, ACADEMY_SUPPRESSION]) {
      const q = await db.collection(coll).limit(100001).get();
      for (const d of q.docs) ids.add(d.id);
    }
    return new Set(phones.filter(p => ids.has(P.hash(p))));
  }
  async function price() { return Number((await settingsRef.get()).data()?.priceInr || DEFAULT_PRICE_INR); }
  async function audience(rawFilter) {
    const filter = A.validateFilter(rawFilter, today());
    const { meta: m, rows } = filter.mode === "list" ? await loadIndex().catch(() => ({ meta: {}, rows: [] })) : await loadIndex();
    const picked = A.select(filter, rows, m.events || []);
    if (picked.people.length > MAX_AUDIENCE) throw Error("audience_too_large");
    const blocked = await suppressed(picked.people.map(p => p.phone));
    const people = picked.people.filter(p => !blocked.has(p.phone));
    return { filter, people, matched: picked.people.length, optedOut: blocked.size, invalid: picked.invalid, duplicates: picked.duplicates };
  }
  function mask(p) { return "+" + p.slice(0, 4) + "•••••" + p.slice(-3); }
  async function preview(b) {
    const a = await audience(b.filter), each = await price();
    return { matched: a.matched, optedOut: a.optedOut, invalid: a.invalid, duplicates: a.duplicates, willSend: a.people.length,
      priceInr: each, approxCostInr: Math.round(a.people.length * each), sample: a.people.slice(0, 8).map(p => ({ phone: mask(p.phone), name: p.name })),
      dailyCap: await currentCap() };
  }
  async function launchPreview(b, caller) {
    const name = String(b.name || "").trim();
    if (name.length < 2 || name.length > 80) throw Error("invalid_input");
    const t = await approved(b.templateId);
    const health = await sender();
    if (!health.healthy) throw Error("sender_unhealthy");
    const a = await audience(b.filter);
    if (!a.people.length) throw Error("no_recipients");
    const id = crypto.randomBytes(16).toString("hex"), each = await price();
    const fingerprint = P.hash(JSON.stringify([t.id, a.filter, a.people.map(p => p.phone).sort()]));
    await db.collection(PREVIEWS).doc(id).create({ name, templateId: t.id, filter: a.filter, fingerprint, createdBy: caller.uid, expiresAtMs: now() + 10 * 60000 });
    return { previewId: id, name, templateLabel: t.label, body: P.render(t, "Alex"), willSend: a.people.length, optedOut: a.optedOut,
      approxCostInr: Math.round(a.people.length * each), priceInr: each, quality: health.quality, dailyCap: await currentCap() };
  }
  async function start(b, caller) {
    if (b.confirm !== true || !/^[a-f0-9]{32}$/.test(String(b.previewId || ""))) throw Error("launch_confirmation_required");
    const pref = db.collection(PREVIEWS).doc(b.previewId), p = (await pref.get()).data();
    if (!p || p.usedAtMs || p.createdBy !== caller.uid || p.expiresAtMs < now()) throw Error("launch_preview_expired");
    const t = await approved(p.templateId);
    const a = await audience(p.filter);
    if (P.hash(JSON.stringify([t.id, a.filter, a.people.map(x => x.phone).sort()])) !== p.fingerprint) throw Error("launch_preview_expired");
    const id = "pc_" + crypto.randomBytes(12).toString("hex"), ref = campaigns.doc(id);
    await db.runTransaction(async tx => {
      const again = await tx.get(pref);
      if (again.data()?.usedAtMs) throw Error("launch_preview_expired");
      tx.update(pref, { usedAtMs: now(), campaignId: id });
      tx.create(ref, { name: p.name, state: "preparing", template: t, filter: a.filter, total: a.people.length, optedOutAtLaunch: a.optedOut,
        createdAtMs: now(), createdBy: caller.uid, lastError: "", leaseUntilMs: 0 });
    });
    for (let i = 0; i < a.people.length; i += 400) {
      const batch = db.batch();
      for (const person of a.people.slice(i, i + 400))
        batch.set(ref.collection("recipients").doc(P.hash(person.phone)), { phone: person.phone, name: person.name, state: "pending" });
      await batch.commit();
    }
    await ref.update({ state: "running", tick: crypto.randomUUID() });
    return { campaignId: id };
  }

  // ── Daily safe limit, ramping up slowly while quality stays GREEN.
  async function currentCap() {
    const s = (await stateRef.get()).data() || {};
    return s.day === today() ? Number(s.cap || START_DAILY_CAP) : nextCap(s);
  }
  function nextCap(s) {
    const cap = Number(s.cap || START_DAILY_CAP);
    if (!s.day) return START_DAILY_CAP;
    if (s.qualityDropped) return START_DAILY_CAP;
    return Number(s.sentToday || 0) >= cap * 0.8 ? Math.min(cap * 2, MAX_DAILY_CAP) : cap;
  }
  async function reserveQuota(n) {
    return db.runTransaction(async tx => {
      const s = (await tx.get(stateRef)).data() || {};
      const cur = s.day === today() ? s : { day: today(), cap: nextCap(s), sentToday: 0, qualityDropped: false };
      const allowed = Math.max(0, Math.min(n, Number(cur.cap) - Number(cur.sentToday || 0)));
      tx.set(stateRef, { ...cur, sentToday: Number(cur.sentToday || 0) + allowed });
      return allowed;
    });
  }
  function istHour() { return new Date(now() + 5.5 * 3600000).getUTCHours(); }
  function nextWindowMs() {
    const ist = new Date(now() + 5.5 * 3600000);
    const d = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), SEND_FROM_HOUR, 0, 0));
    if (istHour() >= SEND_FROM_HOUR) d.setUTCDate(d.getUTCDate() + 1);
    return d.getTime() - 5.5 * 3600000;
  }
  async function pauseAll(reason) {
    const q = await campaigns.where("state", "in", ["running", "waiting"]).get();
    for (const d of q.docs) await d.ref.set({ state: "paused", lastError: reason, pausedAtMs: now() }, { merge: true });
  }

  async function sendOne(ref, rref, lease, t) {
    const r0 = (await rref.get()).data(); if (!r0) return "gone";
    const ph = r0.phone, h = P.hash(ph), summaryRef = db.collection(INBOX).doc(ph), contactRef = db.collection(CONTACTS).doc(h);
    const ok = await db.runTransaction(async tx => {
      const [c, r, s1, s2, conv, contact] = await Promise.all([tx.get(ref), tx.get(rref), tx.get(db.collection(SUPPRESSION).doc(h)),
        tx.get(db.collection(ACADEMY_SUPPRESSION).doc(h)), tx.get(summaryRef), tx.get(contactRef)]);
      if (c.data()?.state !== "running" || c.data()?.lease !== lease || r.data()?.state !== "pending") return "skip";
      if (s1.exists || s2.exists || (conv.data()?.lastMessageDirection === "inbound" && P.isStop(conv.data()?.lastMessageText))) {
        tx.update(rref, { state: "opted_out" }); tx.update(ref, { skipped: inc(1) }); return "skip";
      }
      if (Number(contact.data()?.lastPromoAtMs || 0) > now() - RECENT_PROMO_MS) {
        tx.update(rref, { state: "skipped_recent" }); tx.update(ref, { skipped: inc(1) }); return "skip";
      }
      tx.set(contactRef, { lastPromoAtMs: now(), campaignId: ref.id });
      tx.update(rref, { state: "dispatching", dispatchAtMs: now() });
      return "send";
    });
    if (ok !== "send") return ok;
    let data;
    try {
      data = await meta(`${env.WHATSAPP_AUTOMATION_PHONE_ID}/messages`, { messaging_product: "whatsapp", to: ph, type: "template", template: P.sendTemplate(t, r0.name) });
      if (!data.messages?.[0]?.id) throw Object.assign(Error("meta_outcome_unknown"), { unknown: true });
    } catch (e) {
      await rref.update({ state: e.unknown ? "unknown" : "failed", errorCode: String(e.code || e.message).slice(0, 40), finishedAtMs: now() });
      await ref.update({ failed: inc(1) });
      if (e.unknown || mustPause(e.code)) {
        await ref.set({ state: "paused", lastError: e.unknown ? "Meta did not confirm one send. Paused for safety; nothing is resent automatically."
          : `Meta blocked sending (code ${e.code}). Paused to protect the number.` }, { merge: true });
        return "stop";
      }
      return "failed";
    }
    const metaId = data.messages[0].id, mid = P.hash(metaId), at = now();
    const messageRef = summaryRef.collection("messages").doc(mid), orphanRef = summaryRef.collection("statusOrphans").doc(mid);
    await db.runTransaction(async tx => {
      const orphan = await tx.get(orphanRef);
      const early = orphan.data()?.status;
      const status = early === "failed" ? "failed" : rank(early) > 1 ? early : "sent";
      // Promo rows live inside the thread but do NOT bump the conversation in
      // the Club inbox list (no lastActivity change) — replies do that.
      tx.set(messageRef, { workspace: "club", direction: "outbound", senderType: "staff", type: "text", text: P.render(t, r0.name),
        metaMessageId: metaId, status, createdAtMs: at, createdAt: admin.firestore.FieldValue.serverTimestamp(),
        clubPromoCampaignId: ref.id, clubPromoRecipientId: rref.id, clubPromoTemplate: t.name });
      tx.set(summaryRef.collection("statusMap").doc(mid), { messageId: mid, createdAtMs: at, expiresAtMs: at + 90 * 86400000 });
      if (orphan.exists) tx.delete(orphanRef);
      tx.set(summaryRef, { conversationId: ph, phone: ph, clubPromo: { campaignId: ref.id, recipientId: rref.id, sentAtMs: at } }, { merge: true });
      tx.update(rref, { state: "sent", sentAtMs: at, metaMessageId: metaId, deliveryStatus: status, ...(early === "failed" ? { errorCode: String(orphan.data()?.errorCode || "") } : {}) });
      tx.update(ref, { sent: inc(1), ...(rank(status) >= 2 ? { delivered: inc(1) } : {}), ...(rank(status) >= 3 ? { read: inc(1) } : {}), ...(status === "failed" ? { failed: inc(1) } : {}) });
    });
    return "sent";
  }

  async function runTick(id, tick) {
    const ref = campaigns.doc(id), lease = crypto.randomUUID();
    const got = await db.runTransaction(async tx => {
      const c = (await tx.get(ref)).data();
      if (!c || c.state !== "running" || c.tick !== tick || Number(c.leaseUntilMs || 0) > now()) return null;
      tx.update(ref, { lease, leaseUntilMs: now() + 240000 }); return c;
    });
    if (!got) return;
    const finish = async patch => db.runTransaction(async tx => {
      const c = (await tx.get(ref)).data();
      if (c?.lease !== lease) return;
      tx.update(ref, { leaseUntilMs: 0, lastBatchAtMs: now(), ...(c.state === "running" ? patch : {}) });
    });
    try {
      if (istHour() < SEND_FROM_HOUR || istHour() >= SEND_TO_HOUR)
        return await finish({ state: "waiting", resumeAtMs: nextWindowMs(), lastError: "Outside 11 AM–9 PM. Continues automatically at 11 AM." });
      const health = await sender();
      await ref.set({ quality: health.quality, qualityCheckedAtMs: now() }, { merge: true });
      if (!health.healthy) {
        await stateRef.set({ qualityDropped: true }, { merge: true });
        await pauseAll(`Auto-paused: number quality is ${health.quality} (${health.status}). Wait until Meta shows GREEN again.`);
        return await finish({});
      }
      const t = await approved(got.template.id);
      if (t.name !== got.template.name) throw Error("template_changed");
      const c = (await ref.get()).data();
      const sent = Number(c.sent || 0), failed = Number(c.failed || 0), opted = Number(c.optedOut || 0);
      if (sent >= 50 && failed / sent > 0.10) return await finish({ state: "paused", lastError: `Auto-paused: ${failed} of ${sent} failed (over 10%). Check the list before continuing.` });
      if (sent >= 100 && opted / sent > 0.02) return await finish({ state: "paused", lastError: `Auto-paused: ${opted} people replied STOP (over 2%). Too many opt-outs hurt the number.` });
      const pending = await ref.collection("recipients").where("state", "==", "pending").limit(BATCH).get();
      if (pending.empty) return await finish({ state: "completed", completedAtMs: now(), lastError: "" });
      const allowed = await reserveQuota(pending.docs.length);
      if (!allowed) return await finish({ state: "waiting", resumeAtMs: nextWindowMs(), lastError: "Today's safe limit reached. Continues tomorrow at 11 AM." });
      let used = 0;
      for (const d of pending.docs.slice(0, allowed)) {
        const r = await sendOne(ref, d.ref, lease, t);
        if (r === "sent" || r === "failed") used++;
        if (r === "stop") break;
        await new Promise(res => setTimeout(res, 250));
      }
      if (used < allowed) await stateRef.set({ sentToday: inc(used - allowed) }, { merge: true });
      await finish({ tick: crypto.randomUUID(), lastError: "" });
    } catch (e) {
      await ref.set({ state: "paused", leaseUntilMs: 0, lastError: "Paused: " + String(e.message || "error").slice(0, 120) }, { merge: true });
    }
  }

  // ── Scheduler (every 15 min): resume waiting campaigns; restart stuck ones.
  async function scheduled() {
    const q = await campaigns.where("state", "in", ["running", "waiting"]).get();
    for (const d of q.docs) {
      const c = d.data();
      if (c.state === "waiting" && Number(c.resumeAtMs || 0) <= now())
        await d.ref.update({ state: "running", tick: crypto.randomUUID(), lastError: "" });
      else if (c.state === "running" && Number(c.leaseUntilMs || 0) < now() && Number(c.lastBatchAtMs || c.createdAtMs || 0) < now() - 10 * 60000)
        await d.ref.update({ tick: crypto.randomUUID(), leaseUntilMs: 0 });
    }
  }

  // ── Receipts: delivery status, replies and STOP.
  async function messageChanged(after, before, phone) {
    if (!after) return;
    if (after.direction === "inbound" && !before) {
      const h = P.hash(phone);
      if (P.isStop(after.text)) await db.collection(SUPPRESSION).doc(h).set({ optedOutAtMs: now(), source: "whatsapp_stop" }, { merge: true });
      const promo = (await db.collection(INBOX).doc(phone).get()).data()?.clubPromo;
      const at = Number(after.metaTimestampMs || after.createdAtMs || 0);
      if (!promo || !/^pc_[a-f0-9]{24}$/.test(promo.campaignId) || at < promo.sentAtMs || at > promo.sentAtMs + REPLY_WINDOW_MS) return;
      const ref = campaigns.doc(promo.campaignId), rref = ref.collection("recipients").doc(promo.recipientId);
      await db.runTransaction(async tx => {
        const r = (await tx.get(rref)).data();
        if (!r) return;
        const stop = P.isStop(after.text), patch = {}, counts = {};
        if (!r.replied) { patch.replied = true; patch.repliedAtMs = at; counts.replied = inc(1); }
        if (stop && !r.optedOutAfter) { patch.optedOutAfter = true; counts.optedOut = inc(1); }
        if (Object.keys(patch).length) { tx.update(rref, patch); tx.update(ref, counts); }
      });
      return;
    }
    if (after.direction !== "outbound" || !/^pc_[a-f0-9]{24}$/.test(after.clubPromoCampaignId || "") || !/^[a-f0-9]{64}$/.test(after.clubPromoRecipientId || "")) return;
    if (after.status === before?.status) return;
    const ref = campaigns.doc(after.clubPromoCampaignId), rref = ref.collection("recipients").doc(after.clubPromoRecipientId);
    await db.runTransaction(async tx => {
      const r = (await tx.get(rref)).data();
      if (!r || r.state !== "sent") return;
      const old = r.deliveryStatus || "sent";
      if (old === "failed") return;
      if (after.status === "failed") {
        tx.update(rref, { deliveryStatus: "failed", errorCode: String(after.errorCode || "").slice(0, 40) });
        tx.update(ref, { failed: inc(1) }); return;
      }
      if (rank(after.status) <= rank(old)) return;
      const counts = {};
      if (rank(old) < 2 && rank(after.status) >= 2) counts.delivered = inc(1);
      if (rank(old) < 3 && rank(after.status) >= 3) counts.read = inc(1);
      tx.update(rref, { deliveryStatus: after.status }); tx.update(ref, counts);
    });
  }

  // ── Dashboard reads / controls
  function view(d) {
    const c = d.data();
    return { id: d.id, name: c.name, state: c.state, templateLabel: c.template?.label || "", total: c.total || 0,
      sent: c.sent || 0, delivered: c.delivered || 0, read: c.read || 0, failed: c.failed || 0, replied: c.replied || 0,
      optedOut: c.optedOut || 0, skipped: c.skipped || 0, lastError: c.lastError || "", createdAtMs: c.createdAtMs || 0,
      resumeAtMs: c.resumeAtMs || 0, quality: c.quality || "", filter: c.filter?.mode === "list" ? { mode: "list" } : c.filter || null };
  }
  async function workspace() {
    const [templates, list, m, s, cap, each] = await Promise.all([listTemplates(), campaigns.limit(200).get(), metaRef.get(), stateRef.get(), currentCap(), price()]);
    let health; try { health = await sender(); } catch (e) { health = { error: e.message }; }
    const md = m.data() || {};
    return { templates, campaigns: list.docs.map(view).sort((a, b) => b.createdAtMs - a.createdAtMs).slice(0, 50),
      sender: health, index: { count: md.count || 0, builtAtMs: md.builtAtMs || 0, building: Number(md.buildingUntilMs || 0) > now(),
        groups: md.groups || {}, events: (md.events || []).slice(0, 150) },
      daily: { cap, sentToday: s.data()?.day === today() ? Number(s.data().sentToday || 0) : 0 }, priceInr: each, defaultDraft: P.defaultDraft,
      rules: { sendHours: `${SEND_FROM_HOUR}:00–${SEND_TO_HOUR}:00`, skipRecentHours: RECENT_PROMO_MS / 3600000 } };
  }
  async function campaignDetail(id) {
    if (!/^pc_[a-f0-9]{24}$/.test(String(id))) throw Error("invalid_input");
    const d = await campaigns.doc(id).get(); if (!d.exists) throw Error("not_found");
    const failed = await campaigns.doc(id).collection("recipients").where("deliveryStatus", "==", "failed").limit(30).get();
    const failedSend = await campaigns.doc(id).collection("recipients").where("state", "==", "failed").limit(30).get();
    return { campaign: view(d), failures: [...failed.docs, ...failedSend.docs].slice(0, 40).map(x => ({ phone: mask(x.data().phone), name: x.data().name || "", code: x.data().errorCode || "" })) };
  }
  async function setState(id, action) {
    if (!/^pc_[a-f0-9]{24}$/.test(String(id))) throw Error("invalid_input");
    const ref = campaigns.doc(id);
    if (action === "pause") { await ref.set({ state: "paused", lastError: "Paused by Boss." }, { merge: true }); return {}; }
    const c = (await ref.get()).data();
    if (!c || !["paused", "waiting"].includes(c.state)) throw Error("invalid_input");
    await approved(c.template.id);
    const h = await sender(); if (!h.healthy) throw Error("sender_unhealthy");
    if (h.quality === "GREEN") await stateRef.set({ qualityDropped: false }, { merge: true });
    await ref.update({ state: "running", tick: crypto.randomUUID(), leaseUntilMs: 0, lastError: "" });
    return {};
  }
  async function addOptOuts(text) {
    const { phones } = A.parseNumbers(text);
    if (!phones.length || phones.length > 2000) throw Error("invalid_input");
    for (let i = 0; i < phones.length; i += 400) {
      const b = db.batch();
      phones.slice(i, i + 400).forEach(p => b.set(db.collection(SUPPRESSION).doc(P.hash(p)), { optedOutAtMs: now(), source: "boss_manual" }, { merge: true }));
      await b.commit();
    }
    return { added: phones.length };
  }
  async function setPrice(v) {
    const n = Number(v); if (!(n > 0 && n < 10)) throw Error("invalid_input");
    await settingsRef.set({ priceInr: Math.round(n * 100) / 100 }, { merge: true }); return {};
  }
  return { boss, sender, workspace, saveTemplate, submitTemplate, templateStatus, refreshTemplates, testTemplate, refreshIndex, loadIndex,
    preview, launchPreview, start, runTick, scheduled, messageChanged, campaignDetail, setState, addOptOuts, setPrice, audience };
}
module.exports = { createService, CAMPAIGNS, SUPPRESSION, INDEX, START_DAILY_CAP };
