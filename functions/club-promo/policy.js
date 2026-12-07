"use strict";
// HOD Club promo templates. Marketing-only, sent from the customer number
// 96864 44906 (never the operational 93536 87198 sender). A fixed footer
// carries the opt-out line so every promo always says how to stop.
const crypto = require("node:crypto");
const WABA = "26697741056573741";
const SENDER = "919686444906";
const OPERATIONAL_SENDER = "919353687198";
const OPERATIONAL_PHONE_ID = "1162356503618908";
const FOOTER = "Reply STOP to stop HOD offers";
const PREFIX = "hod_promo_";
const hash = v => crypto.createHash("sha256").update(String(v)).digest("hex");
function phone(value) {
  let n = String(value || "").trim().replace(/^p:/i, "").replace(/[+\s().-]/g, "");
  if (n.startsWith("00")) n = n.slice(2);
  if (/^0[6-9]\d{9}$/.test(n)) n = n.slice(1);
  if (/^[6-9]\d{9}$/.test(n)) n = "91" + n;
  return /^[1-9]\d{9,14}$/.test(n) ? n : null;
}
function invalid(detail) { throw Object.assign(new Error("template_invalid"), { detail }); }
function variables(body) {
  const ids = [...new Set([...body.matchAll(/\{\{(\d+)\}\}/g)].map(m => Number(m[1])))].sort((a, b) => a - b);
  if (body.replace(/\{\{\d+\}\}/g, "").match(/[{}]/) || ids.length > 1 || ids.some((v, i) => v !== i + 1))
    invalid("Only {{1}} (the customer's first name) can be used.");
  return ids;
}
const defaultDraft = {
  label: "Weekend party offer", category: "MARKETING", language: "en",
  body: "Hi {{1}}, this Saturday at *HOD Koramangala* 🎉\n\nLive DJ, packed dance floor and rooftop vibes. *Ladies free entry* till 10 PM.\n\nBook your table now — limited tables left!",
  examples: ["Alex"], button: { type: "URL", text: "Book now", url: "https://hodclub.in/" },
};
function validate(d) {
  if (!d || typeof d !== "object") invalid("Missing template.");
  const label = String(d.label || "").trim();
  if (label.length < 2 || label.length > 80) invalid("Enter a name of 2–80 characters.");
  if (d.language && d.language !== "en") invalid("This editor supports English only.");
  const body = String(d.body || "").trim();
  if (!body || body.length > 900 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(body)) invalid("Message must contain 1–900 characters.");
  if (/\n{3,}/.test(body)) invalid("Use at most one empty line between paragraphs.");
  if (/^\{\{1\}\}|\{\{1\}\}$/.test(body)) invalid("The message cannot start or end with {{1}}.");
  const ids = variables(body);
  const examples = Array.isArray(d.examples) ? d.examples.map(String).slice(0, ids.length) : [];
  if (examples.length !== ids.length || examples.some(x => !x.trim() || x.length > 40 || /[\r\n{}]/.test(x)))
    invalid("Give an example name for {{1}}.");
  const raw = d.button || { type: "NONE" }, type = raw.type, text = String(raw.text || "").trim();
  if (!["NONE", "URL", "PHONE"].includes(type)) invalid("Unsupported button.");
  if (type !== "NONE" && (!text || text.length > 25 || /[{}\r\n]/.test(text))) invalid("Button label must be 1–25 characters.");
  const button = { type, text: type === "NONE" ? "" : text };
  if (type === "URL") {
    let u; try { u = new URL(String(raw.url || "")); } catch { invalid("Enter a valid https:// link."); }
    if (u.protocol !== "https:" || u.username || u.password || /[{}]/.test(u.href) || u.href.length > 2000)
      invalid("Use a plain https:// link.");
    button.url = u.href;
  }
  if (type === "PHONE") { const p = phone(raw.phone); if (!p) invalid("Enter a valid phone number."); button.phone = p; }
  return { label, category: "MARKETING", language: "en", body, examples: examples.map(x => x.trim()), button };
}
function payload(t) {
  const components = [
    { type: "BODY", text: t.body, ...(t.examples.length ? { example: { body_text: [t.examples] } } : {}) },
    { type: "FOOTER", text: FOOTER },
  ];
  if (t.button.type !== "NONE") components.push({ type: "BUTTONS", buttons: [t.button.type === "PHONE"
    ? { type: "PHONE_NUMBER", text: t.button.text, phone_number: "+" + t.button.phone }
    : { type: "URL", text: t.button.text, url: t.button.url }] });
  return { name: t.name, language: t.language, category: "MARKETING", components };
}
function matches(t, remote) {
  const cs = remote.components || [];
  if (cs.find(c => c.type === "BODY")?.text !== t.body) return false;
  if (cs.find(c => c.type === "FOOTER")?.text !== FOOTER) return false;
  const got = cs.find(c => c.type === "BUTTONS")?.buttons || [];
  const want = payload(t).components.find(c => c.type === "BUTTONS")?.buttons || [];
  return got.length === want.length && got.every((x, i) => ["type", "text", "url", "phone_number"].every(k => (x[k] || "") === (want[i][k] || "")));
}
function firstName(name) {
  const n = String(name || "").replace(/[^\p{L}\p{M} .'-]/gu, " ").replace(/\s+/g, " ").trim().split(" ")[0] || "";
  return n.length >= 2 && n.length <= 30 ? n[0].toUpperCase() + n.slice(1).toLowerCase() : "there";
}
function sendTemplate(t, name) {
  const components = variables(t.body).length ? [{ type: "body", parameters: [{ type: "text", text: firstName(name) }] }] : [];
  return { name: t.name, language: { code: t.language }, components };
}
function render(t, name) {
  return t.body.replace(/\{\{1\}\}/g, firstName(name)) + "\n\n" + FOOTER + (t.button.type === "NONE" ? "" :
    "\n[" + t.button.text + "] " + (t.button.type === "URL" ? t.button.url : "+" + t.button.phone));
}
function isStop(text) { return /^(stop|unsubscribe|opt[\s-]?out|stop messages|stop offers)[.! ]*$/i.test(String(text || "").trim()); }
module.exports = { WABA, SENDER, OPERATIONAL_SENDER, OPERATIONAL_PHONE_ID, FOOTER, PREFIX, hash, phone, validate, payload,
  matches, sendTemplate, render, firstName, variables, isStop, defaultDraft };
