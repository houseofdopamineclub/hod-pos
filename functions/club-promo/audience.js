"use strict";
// Customer list for Club promos. Built from venue records into a compact,
// chunked index so a filter preview costs a few document reads, not 80k.
const P = require("./policy");
const GROUPS = { ladies: "L", couples: "C", stags: "S", tables: "T", covers: "V", chats: "W" };
// Collections scanned (read-only) and the fields each needs.
const SOURCES = {
  bookings: ["phone", "phoneNorm", "name", "entryType", "type", "date", "eventId", "eventTitle", "status"],
  guestlist: ["phone", "phoneNorm", "name", "entryType", "type", "date", "eventId", "status"],
  tableReservations: ["phone", "phoneNorm", "customerName", "date", "eventId", "eventTitle", "status"],
  tableHistory: ["phone", "phoneNorm", "customerName", "date", "eventId", "eventTitle", "status"],
  covers: ["phone", "name", "date"],
  waLeads: ["number", "name", "lastMessageAt"],
  whatsappInboxConversations: ["phone", "customerName", "profileName", "lastInboundMetaTimestampMs"],
};
const MAX_DATES = 12, MAX_EVENTS = 12, MAX_EVENT_TABLE = 400, CHUNK = 1000;
function istDate(ms) {
  const n = Number(ms || 0); if (!(n > 0)) return "";
  return new Date(n + 5.5 * 3600000).toISOString().slice(0, 10);
}
function cleanDate(v) { const s = String(v || "").slice(0, 10); return /^20\d\d-\d\d-\d\d$/.test(s) ? s : ""; }
function guestKind(d) {
  const t = (String(d.entryType || "") + " " + String(d.type || "")).toLowerCase();
  if (/couple/.test(t)) return "C";
  if (/ladies|female|girl/.test(t)) return "L";
  if (/stag|male/.test(t)) return "S";
  return "V";
}
// One source document → one contact sighting (or null).
function classify(source, d) {
  if (!d) return null;
  if (/cancel|void|deleted|pending_payment/i.test(String(d.status || ""))) return null;
  let phone, name = "", kind, date = "", eventId = "", eventTitle = "";
  if (source === "bookings" || source === "guestlist") {
    phone = P.phone(d.phoneNorm || d.phone); name = d.name; kind = guestKind(d);
    date = cleanDate(d.date); eventId = String(d.eventId || ""); eventTitle = String(d.eventTitle || "");
  } else if (source === "tableReservations" || source === "tableHistory") {
    phone = P.phone(d.phoneNorm || d.phone); name = d.customerName; kind = "T";
    date = cleanDate(d.date); eventId = String(d.eventId || ""); eventTitle = String(d.eventTitle || "");
  } else if (source === "covers") {
    phone = P.phone(d.phone); name = d.name; kind = "V"; date = cleanDate(d.date);
  } else if (source === "waLeads") {
    phone = P.phone(d.number); name = d.name; kind = "W"; date = istDate(d.lastMessageAt);
  } else if (source === "whatsappInboxConversations") {
    if (!Number(d.lastInboundMetaTimestampMs || 0)) return null;
    phone = P.phone(d.phone || d.__id); name = d.customerName || d.profileName; kind = "W"; date = istDate(d.lastInboundMetaTimestampMs);
  } else return null;
  if (!phone || phone === P.SENDER || phone === P.OPERATIONAL_SENDER) return null;
  if (!/^\w[\w-]{2,120}$/.test(eventId)) eventId = "";
  return { phone, name: String(name || "").replace(/\s+/g, " ").trim().slice(0, 60), kind, date, eventId, eventTitle: eventTitle.slice(0, 90) };
}
function createBuilder() {
  const people = new Map(), events = new Map();
  return {
    add(s) {
      if (!s) return;
      let c = people.get(s.phone);
      if (!c) people.set(s.phone, c = { p: s.phone, n: "", k: new Set(), ds: new Set(), e: new Set(), cd: new Set() });
      if (s.name && s.name.length > c.n.length) c.n = s.name;
      c.k.add(s.kind);
      if (s.date) c.ds.add(s.date);
      // Door walk-in covers carry only a date (no eventId) — remember the
      // night so finish() can join them to that night's event(s).
      if (s.kind === "V" && !s.eventId && s.date) c.cd.add(s.date);
      if (s.eventId) {
        c.e.add(s.eventId);
        const ev = events.get(s.eventId) || { id: s.eventId, title: "", date: "", count: 0 };
        if (s.eventTitle && !ev.title) ev.title = s.eventTitle;
        if (s.date && s.date > ev.date) ev.date = s.date;
        events.set(s.eventId, ev);
      }
    },
    finish() {
      // Walk-in covers join every event held on their night.
      const byDate = new Map();
      for (const ev of events.values()) if (ev.date) byDate.set(ev.date, [...(byDate.get(ev.date) || []), ev.id]);
      for (const c of people.values()) for (const d of c.cd) for (const id of byDate.get(d) || []) c.e.add(id);
      // Event guest count = UNIQUE people (not sightings).
      for (const c of people.values()) for (const id of c.e) { const ev = events.get(id); if (ev) ev.count++; }
      const table = [...events.values()].filter(e => e.date).sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_EVENT_TABLE);
      const pos = new Map(table.map((e, i) => [e.id, i]));
      const rows = [...people.values()].map(c => {
        const ds = [...c.ds].sort().reverse().slice(0, MAX_DATES);
        const e = [...c.e].filter(id => pos.has(id)).map(id => pos.get(id)).sort((a, b) => a - b).slice(0, MAX_EVENTS);
        return [c.p, c.n, [...c.k].sort().join(""), ds, e];
      }).sort((a, b) => (b[3][0] || "").localeCompare(a[3][0] || ""));
      const chunks = []; for (let i = 0; i < rows.length; i += CHUNK) chunks.push(rows.slice(i, i + CHUNK));
      return { chunks, count: rows.length, events: table.map(e => ({ id: e.id, title: e.title || e.id, date: e.date, guests: e.count })),
        groups: Object.fromEntries(Object.entries(GROUPS).map(([g, k]) => [g, rows.filter(r => r[2].includes(k)).length])) };
    },
  };
}
function addDays(day, n) { const d = new Date(day + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function validateFilter(f, today) {
  if (!f || typeof f !== "object") throw Error("invalid_input");
  const mode = f.mode === "list" ? "list" : "customers";
  if (mode === "list") {
    const numbers = String(f.numbers || "");
    if (!numbers.trim() || numbers.length > 400000) throw Error("invalid_input");
    return { mode, numbers };
  }
  const groups = [...new Set((Array.isArray(f.groups) ? f.groups : []).filter(g => GROUPS[g]))].sort();
  const period = ["all", "30", "90", "range"].includes(f.period) ? f.period : "all";
  let from = "", to = "";
  if (period === "30" || period === "90") { from = addDays(today, -Number(period)); to = today; }
  if (period === "range") {
    from = cleanDate(f.from); to = cleanDate(f.to);
    if (!from || !to || from > to) throw Error("invalid_input");
  }
  const eventId = /^\w[\w-]{2,120}$/.test(String(f.eventId || "")) ? String(f.eventId) : "";
  return { mode, groups, period, from, to, eventId };
}
function parseNumbers(text) {
  const seen = new Set(); let invalid = 0, duplicates = 0;
  for (const raw of String(text || "").split(/[\n,;\t]+/)) {
    const v = raw.trim(); if (!v) continue;
    const digits = v.replace(/^[^+\d]+|[^\d)]+$/g, "");
    const p = P.phone(digits);
    if (!p) { invalid++; continue; }
    if (seen.has(p)) { duplicates++; continue; }
    seen.add(p);
  }
  if (seen.size > 50000) throw Error("audience_too_large");
  return { phones: [...seen], invalid, duplicates };
}
// rows: index rows; events: meta event table. Returns [{phone,name}].
function select(filter, rows, events) {
  if (filter.mode === "list") {
    const parsed = parseNumbers(filter.numbers), names = new Map(rows.map(r => [r[0], r[1]]));
    return { people: parsed.phones.map(p => ({ phone: p, name: names.get(p) || "" })), invalid: parsed.invalid, duplicates: parsed.duplicates };
  }
  const want = filter.groups.map(g => GROUPS[g]);
  const ev = filter.eventId ? events.findIndex(e => e.id === filter.eventId) : -1;
  if (filter.eventId && ev < 0) throw Error("event_not_found");
  const people = rows.filter(r => (!want.length || want.some(k => r[2].includes(k)))
    && (!filter.from || r[3].some(d => d >= filter.from && d <= filter.to))
    && (ev < 0 || r[4].includes(ev))).map(r => ({ phone: r[0], name: r[1] }));
  return { people, invalid: 0, duplicates: 0 };
}
module.exports = { GROUPS, SOURCES, classify, createBuilder, validateFilter, parseNumbers, select, istDate, addDays, CHUNK };
