"use strict";
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const CAMPAIGN = "hod-dj-academy-waitlist";
const WABA = "26697741056573741";
const SENDER = "919686444906";
const TEMPLATE = "hod_dj_academy_waitlist_v3";
const FORM_URL = "https://hodclub.in/dj-academy";
const BODY = "Hi {{1}}, *you’ve been selected to join HOD DJ Academy’s priority waitlist!*\n\nThank you for expressing your interest in learning to DJ with us.\n\nLearn DJing in *12 weeks* with experienced DJs and hands-on practice at *HOD, Koramangala, Bengaluru.*\n\n*Early-bird course fees start at ₹50,000.*\n\nTell us how soon you’d like to join and whether you’re ready to pay a booking advance if the batch suits you.\n\nTap below to complete your details. Our admissions team will contact you with batch information and next steps.\n\n*This invitation does not confirm admission or reserve a seat.*\nReply STOP to opt out.";
const hash = value => crypto.createHash("sha256").update(String(value)).digest("hex");
const SCOPED_BODY = BODY.replace("Reply STOP to opt out.", "Reply STOP to stop HOD DJ Academy updates.");
function phone(value) {
  let n = String(value || "").trim().replace(/^p:/i, "").replace(/[+\s().-]/g, "");
  if (n.startsWith("00")) n = n.slice(2);
  if (/^[6-9]\d{9}$/.test(n)) n = "91" + n;
  return /^[1-9]\d{9,14}$/.test(n) ? n : null;
}
function category(joining, advance) {
  if (joining === "exploring") return "exploring";
  if (advance !== "yes") return "needs_discussion";
  return joining === "immediately" ? "priority" : "ready";
}
function validateSubmission(body) {
  const name = String(body.name || "").trim();
  const email = String(body.email || "").trim().toLowerCase();
  const number = phone(body.phone);
  if (name.length < 2 || name.length > 120 || /[\x00-\x1f]/.test(name)
      || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !number
      || !["immediately", "week", "exploring"].includes(body.joining)
      || !["yes", "no"].includes(body.advance) || body.consent !== true || body.website) {
    throw new Error("invalid_form");
  }
  return { name, email, phone: number, joining: body.joining, advance: body.advance,
    category: category(body.joining, body.advance) };
}
function csvRows(text) {
  const delimiter = text.split(/\r?\n/, 1)[0].includes("\t") ? "\t" : ",";
  const rows = []; let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; }
      else if (quoted || cell === "") quoted = !quoted;
      else cell += c;
    } else if (!quoted && (c === delimiter || c === "\n" || c === "\r")) {
      row.push(cell); cell = "";
      if (c !== delimiter) {
        if (c === "\r" && text[i + 1] === "\n") i++;
        if (row.some(Boolean)) rows.push(row);
        row = [];
      }
    } else cell += c;
    if (rows.length > 1500 || cell.length > 10000) throw new Error("import_too_large");
  }
  if (quoted) throw new Error("invalid_csv");
  row.push(cell); if (row.some(Boolean)) rows.push(row);
  return rows;
}
// Never extract archives to disk. Enforce compressed AND inflated limits.
function readZip(bytes) {
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error("invalid_zip");
  const count = bytes.readUInt16LE(end + 10);
  if (count > 30 || bytes.readUInt16LE(end + 4)) throw new Error("invalid_zip");
  let offset = bytes.readUInt32LE(end + 16), total = 0;
  const files = [];
  for (let i = 0; i < count; i++) {
    if (offset + 46 > bytes.length || bytes.readUInt32LE(offset) !== 0x02014b50) throw new Error("invalid_zip");
    const flags = bytes.readUInt16LE(offset + 8), method = bytes.readUInt16LE(offset + 10);
    const compressed = bytes.readUInt32LE(offset + 20), size = bytes.readUInt32LE(offset + 24);
    const nameLen = bytes.readUInt16LE(offset + 28);
    const name = bytes.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    const local = bytes.readUInt32LE(offset + 42);
    total += size;
    if (total > 4 * 1024 * 1024 || flags & 1 || ![0, 8].includes(method)
        || local + 30 > bytes.length || bytes.readUInt32LE(local) !== 0x04034b50) throw new Error("invalid_zip");
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    if (start + compressed > bytes.length) throw new Error("invalid_zip");
    if (/\.csv$/i.test(name)) {
      const raw = bytes.subarray(start, start + compressed);
      const data = method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: 4 * 1024 * 1024 }) : raw;
      if (data.length !== size) throw new Error("invalid_zip");
      files.push(data);
    }
    offset += 46 + nameLen + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
  }
  if (!files.length) throw new Error("csv_required");
  return files;
}
function parseImport(filename, base64) {
  if (typeof base64 !== "string" || base64.length > 2800000) throw new Error("import_too_large");
  const bytes = Buffer.from(base64, "base64");
  if (!bytes.length || bytes.length > 2 * 1024 * 1024) throw new Error("import_too_large");
  const files = /\.zip$/i.test(filename) ? readZip(bytes) : /\.csv$/i.test(filename) ? [bytes] : null;
  if (!files) throw new Error("csv_required");
  const leads = [], seen = new Set(); let duplicates = 0, invalid = 0;
  for (const b of files) {
    const text = b.subarray(0, 2).equals(Buffer.from([255,254])) ? b.toString("utf16le") : b.toString("utf8");
    const rows = csvRows(text.replace(/^\uFEFF/, ""));
    const headers = (rows.shift() || []).map(h => h.trim().toLowerCase());
    const p = headers.indexOf("phone_number"), n = headers.indexOf("full_name"), e = headers.indexOf("email");
    if (p < 0 || n < 0 || e < 0) throw new Error("missing_columns");
    for (const row of rows) {
      const number = phone(row[p]);
      if (!number || !String(row[n] || "").trim()) { invalid++; continue; }
      if (seen.has(number)) { duplicates++; continue; }
      seen.add(number);
      leads.push({ phone: number, name: String(row[n]).trim().slice(0,120),
        email: String(row[e] || "").trim().slice(0,254) });
    }
  }
  if (leads.length > 1000) throw new Error("import_too_large");
  return { leads, duplicates, invalid };
}
function isStop(text) {
  return /^(stop|unsubscribe|opt[\s-]?out|stop messages)[.! ]*$/i.test(String(text || "").trim());
}
function templatePayload() {
  return { name: TEMPLATE, language: "en", category: "MARKETING", components: [
    { type: "BODY", text: SCOPED_BODY, example: { body_text: [["Alex"]] } },
    { type: "BUTTONS", buttons: [{ type: "URL", text: "Join the waitlist",
      url: FORM_URL + "?t={{1}}", example: [FORM_URL + "?t=" + "a".repeat(64)] }] },
  ] };
}
module.exports = { CAMPAIGN, WABA, SENDER, TEMPLATE, FORM_URL, BODY:SCOPED_BODY, hash, phone, category,
  validateSubmission, csvRows, readZip, parseImport, isStop, templatePayload };
