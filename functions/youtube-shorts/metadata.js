'use strict';

// YouTube-only policy. The legacy core.videoText remains unchanged for Pinterest.
const clean = value => String(value || '').replace(/[<>\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
const short = (s, n) => Array.from(s).slice(0, n).join('');
const tags = ['HOD CLUB', 'House Of Dopamine', 'Koramangala', 'Bengaluru', 'Bangalore nightlife'];
function validate(input) {
  if (!input || typeof input.title !== 'string' || typeof input.description !== 'string'
    || !Array.isArray(input.tags) || input.tags.some(t => typeof t !== 'string')) throw new Error('invalid_metadata');
  const out = { title: input.title.trim(), description: input.description, tags: input.tags };
  // Byte budget is deliberately conservative for multilingual descriptions/tags.
  const tagCost = out.tags.reduce((n, t) => n + Buffer.byteLength(t) + (/\s/.test(t) ? 2 : 0), 0) + Math.max(0, out.tags.length - 1);
  if (!out.title || out.title.length > 100 || /[<>\u0000-\u001f]/.test(out.title)
    || Buffer.byteLength(out.description) > 5000 || /[<>\u0000-\u0008\u000b-\u001f]/.test(out.description)
    || out.tags.length > 30 || tagCost > 500 || out.tags.some(t => !t.trim() || /[<>\u0000-\u001f]/.test(t))) throw new Error('invalid_metadata');
  return out;
}
function machineName(name) {
  const s = String(name || '').replace(/\.[a-z0-9]{2,5}$/i, '');
  return !s || /^(?:img|vid|pxl|dsc|mov|mvi|gopr|untitled|screen|whatsapp|video|reel|final|export|copy|promo)[\s_\d-]*|^[a-f0-9-]{16,}$/i.test(s)
    || /^[\w-]{1,8}$/.test(s) || /^[0-9_-]+$/.test(s);
}
function generate({ title = '', context = '', event = null, today = '', isShort = false } = {}) {
  // Filenames and dates alone are NEVER descriptive evidence. Context is owner-attested.
  const detail = clean(context).replace(/\s+/g, ' ');
  const verifiedEvent = event && event.title ? event : null;
  const subject = detail || (verifiedEvent ? `${clean(event.title)}${event.dj ? ' | ' + clean(event.dj) : ''}` : '');
  const suffix = ' | HOD CLUB, Koramangala, Bengaluru';
  const base = subject ? short(subject, 100 - suffix.length) + suffix : 'Inside HOD CLUB | Koramangala, Bengaluru';
  const description = [
    subject || 'HOD CLUB (House Of Dopamine) in Koramangala, Bengaluru.',
    verifiedEvent?.date ? `${verifiedEvent.date < today ? 'Event archive' : 'Event date'}: ${verifiedEvent.date}` : '',
    '', 'HOD CLUB — Koramangala, Bengaluru (Bangalore).',
    'For current events, guest list and table booking information, visit https://hodclub.in',
    'Entry is strictly 21+. Valid photo ID required.',
    '', '#HODClub #Koramangala #Bengaluru' + (isShort ? ' #Shorts' : ''),
  ].filter(x => x !== '').join('\n\n');
  return { ...validate({ title: title || base, description, tags: [...tags, ...(isShort ? ['Shorts'] : [])] }), missingContext: !subject };
}
module.exports = { generate, validate, machineName };
