'use strict';

/**
 * Shared listing content: one source of truth for the cover-charge line,
 * tickets, venue facts, description and T&C, rendered per platform format.
 */

const COVER_LINE = 'COVER CHARGES APPLICABLE AT VENUE';
const VENUE_LINE = 'HOD Club, 36, 4th B Cross Rd, 5th Block, Koramangala, Bengaluru, Karnataka 560095';
const PHONE = '9686444906';
const TIME_LINE = '8 PM – 1 AM';

// Guestlist tickets: ₹0, quantity 100 each.
const TICKETS = [
  { key: 'stag', highape: 'Stags', sms: 'STAG', smsType: 'Single', bms: 'STAG', eventbrite: 'Stag' },
  { key: 'couple', highape: 'Couples', sms: 'COUPLE', smsType: 'Couple', bms: 'COUPLE', eventbrite: 'Couple' },
  { key: 'ladies', highape: 'Ladies', sms: 'LADIES', smsType: 'Single', bms: 'LADIES', eventbrite: 'Ladies' },
];
const TICKET_QTY = 100;

const TERMS = [
  COVER_LINE + '. Guestlist entry is free; cover charges are payable at the venue as per venue policy.',
  'Only 21+ allowed. Please carry a valid government photo ID for age verification.',
  'Guestlist entry is subject to capacity and the venue\'s right of admission.',
  'Smart casuals. Men must wear closed footwear and full-length bottoms.',
  'Management reserves the right to refuse entry or to change the event line-up or timings.',
  'Any form of misconduct, harassment or illegal substances will lead to removal without refund.',
  'For table bookings and assistance call ' + PHONE + ' or visit hodclub.in.',
];

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function normName(s) {
  return String(s || '').toLowerCase().replace(/^dj\s+/, '').replace(/[^a-z0-9]+/g, '');
}

function nextDay(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

function prettyDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });
}

function paragraphs(listing) {
  return String(listing.description || '').split(/\n\s*\n/).map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/**
 * Fact lines appended under the AI/owner text on every platform.
 * noContacts: BookMyShow rejects synopses with phone numbers or web links.
 * paid: BookMyShow tickets carry a price (it refuses ₹0), so no "free" wording.
 */
function factLines(listing, { noContacts = false, paid = false } = {}) {
  paid = paid || Number(listing.ticketPrices?.stag) > 0 || Number(listing.ticketPrices?.couple) > 0;
  return [
    'Date: ' + prettyDate(listing.date),
    'Time: ' + TIME_LINE,
    'Venue: ' + VENUE_LINE,
    paid ? `STAG: ₹${listing.ticketPrices?.stag ?? listing.bmsPrices?.stag}. COUPLE: ₹${listing.ticketPrices?.couple ?? listing.bmsPrices?.couple} (admits two).` : 'Guestlist: Stag / Couple / Ladies – free registration. ' + COVER_LINE + '.',
    '21+ only. Valet parking available.',
    ...(noContacts ? [] : ['Tables: book at hodclub.in or call ' + PHONE + '.']),
  ];
}

/** Every description starts with the cover line, then the text, then facts. */
function descriptionBlocks(listing, opts) {
  const text = paragraphs(listing).map(p => (opts && opts.noContacts ? stripContacts(p) : p)).filter(Boolean);
  return [COVER_LINE, ...text, ...factLines(listing, opts)];
}

/** Removes phone numbers, emails, links and @handles (BookMyShow policy). */
function stripContacts(text) {
  return String(text)
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, '')
    .replace(/\bhttps?:\/\/\S+/gi, '')
    .replace(/\b(?:www\.)?[a-z0-9-]+\.(?:com|in|co|net|org|io|club)(?:\/\S*)?\b/gi, '')
    .replace(/(?:\+?91[\s-]?)?\b\d[\d\s-]{8,}\d\b/g, '')
    .replace(/(^|\s)@[A-Za-z0-9_.]+/g, '$1')
    .replace(/\s{2,}/g, ' ').replace(/\s+([.,;:])/g, '$1').trim();
}

/**
 * The owner's listing template (2026-10-26). The saved description IS this
 * full text, so the owner sees and edits exactly what gets listed. A line
 * wrapped in **double stars** is shown bold on the platforms.
 */
const TEMPLATE_TIME = '8 PM onwards';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function templateDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return `${DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}, ${d} ${MONTHS[m - 1]} ${y}`;
}

function featuring(dj) {
  const names = String(dj || '').replace(/\s+/g, ' ').trim();
  if (!names) return 'HOD Resident DJs';
  return /\(live\)\s*$/i.test(names) ? names : names + ' (Live)';
}

function templateDescription({ title, tagline, dj, date }) {
  return [
    `**${String(title).trim()}**`,
    `**${String(tagline).trim()}**`,
    '',
    'Featuring: ' + featuring(dj),
    '',
    'Date: ' + templateDate(date),
    'Time: ' + TEMPLATE_TIME,
    'Venue: ' + VENUE_LINE,
    '',
    COVER_LINE + '.',
    'Entry strictly 21+ only. Valid photo ID required.',
    'Valet parking available.',
    '',
    'Book your guest list, tickets and tables at hodclub.in',
    'For VVIP table bookings and assistance, call ' + PHONE,
  ].join('\n');
}

const TEMPLATE_RE = /^\s*Venue:/m;
const isTemplate = listing => TEMPLATE_RE.test(String(listing.description || ''));

/**
 * The description as lines [{text, bold}] ('' = paragraph break), shared by
 * every platform. Template text is used exactly as written; older free-text
 * drafts keep the previous layout (cover line + text + fact lines).
 * noContacts (BookMyShow): lines with the website or a phone number go.
 */
function richLines(listing, opts = {}) {
  let out = [];
  if (!isTemplate(listing)) {
    descriptionBlocks(listing, opts).forEach((p, i) => { if (i) out.push({ text: '', bold: false }); out.push({ text: p, bold: i === 0 }); });
    return out;
  }
  for (const raw of String(listing.description).replace(/\r/g, '').split('\n')) {
    let line = raw.trim();
    if (opts.noContacts && line && (/hodclub\.in|https?:|www\.|\bcall\b|@/i.test(line) || /\d{10}/.test(line.replace(/[\s-]/g, '')))) continue;
    const m = line.match(/^\*\*(.+)\*\*$/);
    line = (m ? m[1] : line).replace(/\*\*/g, '').trim();
    out.push({ text: line, bold: !!m });
  }
  if (!out.some(l => l.text.toUpperCase().includes(COVER_LINE))) out.push({ text: '', bold: false }, { text: COVER_LINE + '.', bold: true });
  // No leading/trailing/double blank lines.
  out = out.filter((l, i, a) => l.text || (i > 0 && a[i - 1].text));
  while (out.length && !out[out.length - 1].text) out.pop();
  return out;
}

function descriptionHtml(listing, opts) {
  const paras = [[]];
  for (const l of richLines(listing, opts)) {
    if (!l.text) { paras.push([]); continue; }
    paras[paras.length - 1].push(l.bold ? `<strong>${esc(l.text)}</strong>` : esc(l.text));
  }
  return paras.filter(p => p.length).map(p => `<p>${p.join('<br>')}</p>`).join('');
}

/** One short line for summary fields: the tagline (template) or first paragraph. */
function tagline(listing) {
  if (!isTemplate(listing)) return paragraphs(listing)[0] || '';
  const bold = richLines(listing).filter(l => l.bold && l.text && !l.text.toUpperCase().includes(COVER_LINE));
  return (bold[1] || bold[0] || { text: '' }).text;
}

function descriptionText(listing) {
  return richLines(listing).map(l => l.text).join('\n');
}

function termsHtml() {
  return '<ul>' + TERMS.map(t => `<li>${esc(t)}</li>`).join('') + '</ul>';
}

function termsOl({ noContacts = false, paid = false } = {}) {
  let list = noContacts ? TERMS.filter(t => !t.includes(PHONE)) : TERMS;
  if (paid) {
    list = [COVER_LINE + '. The ticket price does not include the cover charge payable at the venue as per venue policy.', ...list.slice(1)]
      .map(t => t.replace(/^Guestlist entry is/, 'Entry is'));
  }
  return '<ol>' + list.map(t => `<li>${esc(t)}</li>`).join('') + '</ol>';
}

/**
 * BookMyShow rejects titles over 50 characters (MISSING_FIELDS, sandbox-
 * verified 50 ok / 51 refused). Drop the "Live at HOD" tail first, then cut
 * at a word boundary.
 */
const BMS_TITLE_MAX = 50;
function bmsTitle(title) {
  let t = String(title || '').replace(/\s+/g, ' ').trim();
  if (t.length <= BMS_TITLE_MAX) return t;
  t = t.replace(/\s*[—–|:-]?\s*(?:live )?(?:at|@) hod(?: club)?\s*$/i, '').trim();
  if (t.length <= BMS_TITLE_MAX) return t;
  const cut = t.slice(0, BMS_TITLE_MAX + 1);
  const sp = cut.lastIndexOf(' ');
  t = (sp > 20 ? cut.slice(0, sp) : t.slice(0, BMS_TITLE_MAX)).replace(/[\s—–|:,-]+$/, '');
  return t;
}

function shortError(x) {
  const s = typeof x === 'string' ? x : JSON.stringify(x || '');
  return s.replace(/eyJ[A-Za-z0-9._-]{20,}/g, '[token]').slice(0, 300);
}

module.exports = {
  BMS_TITLE_MAX, bmsTitle, COVER_LINE, VENUE_LINE, PHONE, TIME_LINE, TICKETS, TICKET_QTY, TERMS,
  esc, normName, nextDay, prettyDate, paragraphs, factLines, descriptionBlocks,
  descriptionHtml, descriptionText, richLines, tagline, isTemplate, templateDescription, templateDate, featuring, TEMPLATE_TIME,
  termsHtml, termsOl, stripContacts, shortError,
};
