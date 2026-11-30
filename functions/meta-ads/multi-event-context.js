"use strict";

// Shared by the read-only POS preview and the real WhatsApp intake.
const FOOTER = "Book tickets and tables at https://hodclub.in. For assistance, call +91 96864 44906.";
const titleKey = value => String(value || "").replace(/\s+/g, " ").trim().toUpperCase();
function starter(text) {
  const m = String(text || "").trim().match(/^I would like to book (?:a )?(table|an event|event)\s*\|\s*([^|\n]{1,40})[.!]?$/i);
  if (m && /^\d/.test(m[2])) return null; // Existing single/range-date starters.
  return m ? { kind: m[1].toLowerCase() === "table" ? "table" : "ticket", title: titleKey(m[2]).replace(/[.!]$/, "") } : null;
}
function eventChoices(group, events, now = Date.now()) {
  const today = new Date(now + 330 * 60000).toISOString().slice(0, 10);
  return events.filter(e => group.eventIds.includes(String(e.id || e.eventId)) && e.published !== false
    && String(e.date) >= today).map(e => ({
    id: String(e.id || e.eventId), title: e.title || e.name || "HOD Event", date: e.date,
    url: `https://hodclub.in/?event=${encodeURIComponent(e.id || e.eventId)}`,
  })).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}
function reply(group, events, kind, now) {
  const choices = eventChoices(group, events, now);
  if (!choices.length) return `These campaign events are no longer available for booking. Please check https://hodclub.in for upcoming events.\n\n${FOOTER}`;
  const lines = choices.map(e => `*${e.date} — ${e.title}*\n${e.url}`).join("\n\n");
  const question = kind === "table" ? "Which date would you like to book a table for?"
    : kind === "ticket" ? "Which date would you like entry tickets for?"
    : "Which date would you like, and would you like entry tickets or a table?";
  return `${group.intro || group.title || group.groupTitle}\n\n${lines}\n\n${question}\n\n${FOOTER}`;
}
// A short date reply must select exactly one of the linked, still-live events.
function select(text, choices) {
  const raw = String(text || "").trim();
  const day = raw.match(/^(?:(?:on|for|the)\s+)?(\d{1,2})(?:st|nd|rd|th)?[.!]?$/i)?.[1];
  const matches = choices.filter(e => raw === e.date || titleKey(raw) === titleKey(e.title)
    || (day && Number(e.date.slice(-2)) === Number(day)));
  return matches.length === 1 ? matches[0] : null;
}
async function resolve(db, text, referral, now = Date.now()) {
  const entry = starter(text);
  if (!entry && !referral?.adId) return null;
  const since = new Date(now + 330 * 60000).toISOString().slice(0, 10);
  // No cached negative lookup: the first enquiry after activation must work.
  const snap = await db.collection("private_meta_ads_live").where("date", ">=", since).limit(200).get();
  const rows = snap.docs.map(d => d.data()).filter(r => r.groupId && Array.isArray(r.eventIds)
    && ["created", "creating"].includes(r.state));
  const exact = referral?.adId ? rows.filter(r => (r.ads || []).some(a => String(a.id) === String(referral.adId))) : [];
  const matches = exact.length ? exact : entry ? rows.filter(r => titleKey(r.groupTitle) === entry.title) : [];
  return matches.length === 1 ? { ...matches[0], title: matches[0].groupTitle, kind: entry?.kind || "" } : null;
}
module.exports = { FOOTER, titleKey, starter, eventChoices, reply, select, resolve };
