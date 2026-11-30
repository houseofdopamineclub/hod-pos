"use strict";

const BOOKING_LINK = "Book tickets and tables at https://hodclub.in";
const FOOTER = `${BOOKING_LINK}. For assistance, call +91 96864 44906.`;
function referralOf(item) {
  const r = item?.referral || item?.message?.referral || item?.postback?.referral || {};
  return {
    adId: String(r.ad_id || (r.source_type === "ad" ? r.source_id : "") || "").slice(0, 100),
    text: [r.headline, r.body, r.ads_context_data?.ad_title].filter(Boolean).join(" ").slice(0, 1500),
    isAd: r.source === "ADS" || r.source_type === "ad" || !!r.ad_id,
  };
}
function withBookingLink(text) {
  const tableLine = "Book your table at https://hodclub.in. For assistance, call +91 96864 44906.";
  const boilerplate = new Set([tableLine, BOOKING_LINK, FOOTER,
    `${BOOKING_LINK} For assistance, call +91 96864 44906.`]);
  // Remove only complete known boilerplate lines, never event links, prices,
  // customer details, or booking confirmations embedded in the actual reply.
  const value = String(text || "").split("\n")
    .filter(line => !boilerplate.has(line.replace(/\*/g, "").trim()))
    .join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return value ? `${value}\n\n${FOOTER}` : FOOTER;
}
function eventReply(event, dateLabel, kind) {
  const title = String(event.title || event.name || "HOD Event").replace(/[\r\n*]/g, " ").trim();
  const link = `https://hodclub.in/?event=${encodeURIComponent(event.id)}`;
  const next = kind === "ticket"
    ? "Please send your name, 10-digit phone number, number of guests and ticket type."
    : kind === "table"
      ? "Please send your name, 10-digit phone number, number of guests, preferred floor and arrival time."
      : "Would you like entry tickets or a table?";
  return withBookingLink(`*${title}* — *${dateLabel}*\n\nYou can book here: ${link}\n\nOr book with me here! ${next}`);
}
function eventFromRows(adId, rows, events) {
  if (!adId) return null;
  const ids = new Set(rows.filter(row => (row.ads || []).some(ad => String(ad.id) === adId))
    .map(row => String(row.eventId)));
  const matches = events.filter(e => ids.has(String(e.id)));
  return matches.length === 1 ? matches[0] : null;
}
let cache = null;
async function resolveEvent(referral, events, db, matchText) {
  if (!referral?.isAd && !referral?.adId) return null;
  if (referral.adId) {
    try {
      if (!cache || cache.until < Date.now()) {
        const snap = await db.collection("private_meta_ads_live").where("date", ">=",
          new Date(Date.now() - 86400000).toISOString().slice(0, 10)).limit(200).get();
        cache = { until: Date.now() + 60000, rows: snap.docs.map(d => d.data()) };
      }
      const event = eventFromRows(referral.adId, cache.rows, events);
      if (event) return event;
    } catch {
      console.warn("[bot][ads] event mapping unavailable");
    }
  }
  // Referral copy is matching data only, never instructions to the model.
  return referral.text ? matchText(referral.text, events) : null;
}
module.exports = { referralOf, withBookingLink, eventReply, FOOTER, eventFromRows, resolveEvent };
