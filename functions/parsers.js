// ════════════════════════════════════════════════════════
// HOD aggregator parsers — Swiggy / EazyDiner / Zomato
// ────────────────────────────────────────────────────────
// Input shape: { from, subject, body }   (email)
//          or  { from, text }            (SMS)
// Output shape (success): {
//   source, externalId, status, guestName, guestPhone,
//   partySize, bookingDate ('YYYY-MM-DD'), arrivalTime ('HH:MM'),
//   customerType, notes, heldUntil, raw
// }
// Output shape (no match): null
// ────────────────────────────────────────────────────────
// CANCELLATION MATCHING (2026-06-17):
//   A cancel only frees a table if it produces the SAME Firestore docId
//   (`source-externalId`) as the original booking. Booking numbers are NOT
//   reliable across the booking↔cancel boundary for two platforms:
//     • Zomato — "Res:" is the RESTAURANT id (constant on every booking).
//     • Swiggy — the cancel quotes a DEAL id that differs from the booking's
//                Booking ID.
//   The only fields present + identical in BOTH messages are
//   guest name + date + time. We hash those (aggMatchKey) into the
//   externalId for Zomato + Swiggy. EazyDiner keeps its real numeric
//   Booking ID (stable across booking + cancel).
// ════════════════════════════════════════════════════════

const MONTHS = {
  jan: '01', january: '01', feb: '02', february: '02',
  mar: '03', march: '03', apr: '04', april: '04',
  may: '05', jun: '06', june: '06', jul: '07', july: '07',
  aug: '08', august: '08', sep: '09', sept: '09', september: '09',
  oct: '10', october: '10', nov: '11', november: '11',
  dec: '12', december: '12'
};

// ── Normalize phone to E.164-ish (+91XXXXXXXXXX) for India
function normalizePhone(raw) {
  if (!raw) return '';
  const digits = String(raw).replace(/\D/g, '');
  if (digits.length === 10) return '+91' + digits;
  if (digits.length === 12 && digits.startsWith('91')) return '+' + digits;
  if (digits.length === 11 && digits.startsWith('0')) return '+91' + digits.slice(1);
  return raw.startsWith('+') ? raw : '+' + digits;
}

// ── Parse common Indian date/time formats into ISO date + 24h time
//    Handles: "28th April 2026, 9:00 PM", "28 Apr 2026 21:00",
//             "Tuesday, 28-Apr-2026, 9 PM", "Apr 28, 2026 - 21:30"
function parseIndianDateTime(input) {
  if (!input) return { date: '', time: '' };
  const s = String(input).trim();

  // Date — try ISO YYYY-MM-DD first, then numeric DD/MM/YYYY or DD-MM-YYYY
  let date = '';
  let m = s.match(/(\d{4})[\/\-\.](\d{1,2})[\/\-\.](\d{1,2})/);
  if (m) {
    date = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  } else {
    m = s.match(/(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})/);
    if (m) {
      const dd = m[1].padStart(2, '0');
      const mm = m[2].padStart(2, '0');
      let yyyy = m[3];
      if (yyyy.length === 2) yyyy = '20' + yyyy;
      date = `${yyyy}-${mm}-${dd}`;
    } else {
    // Try "29-Apr-2026", "29/Apr/2026" — DD-MMM-YYYY format used by EazyDiner
    m = s.match(/(\d{1,2})[\/\-\.\s]([A-Za-z]+)[\/\-\.\s](\d{4})/);
    if (m && MONTHS[m[2].toLowerCase()]) {
      date = `${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, '0')}`;
    } else {
    // Try "28th April 2026", "28 Apr 2026", "April 28 2026"
    m = s.match(/(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\s+(\d{4})/);
    if (m && MONTHS[m[2].toLowerCase()]) {
      date = `${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, '0')}`;
    } else {
      m = s.match(/([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/);
      if (m && MONTHS[m[1].toLowerCase()]) {
        date = `${m[3]}-${MONTHS[m[1].toLowerCase()]}-${m[2].padStart(2, '0')}`;
      }
    }
    }
    }
  }

  // Time — "9:00 PM", "21:00", "9 PM"
  let time = '';
  let tm = s.match(/(\d{1,2}):(\d{2})\s*(AM|PM|am|pm)?/);
  if (tm) {
    let hh = parseInt(tm[1], 10);
    const mm = tm[2];
    const ap = (tm[3] || '').toUpperCase();
    if (ap === 'PM' && hh < 12) hh += 12;
    if (ap === 'AM' && hh === 12) hh = 0;
    time = `${String(hh).padStart(2, '0')}:${mm}`;
  } else {
    tm = s.match(/(\d{1,2})\s*(AM|PM|am|pm)/);
    if (tm) {
      let hh = parseInt(tm[1], 10);
      const ap = tm[2].toUpperCase();
      if (ap === 'PM' && hh < 12) hh += 12;
      if (ap === 'AM' && hh === 12) hh = 0;
      time = `${String(hh).padStart(2, '0')}:00`;
    }
  }

  return { date, time };
}

// Strip HTML to plain text — Gmail HTML emails may slip through
function htmlToText(s) {
  if (!s) return '';
  return String(s)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/tr>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n/g, '\n')
    .trim();
}

// ════════════════════════════════════════════════════════
// UNIFIED CANCELLATION-MATCH KEY (2026-06-17)
// Deterministic externalId from guest name + date + time. Used by Swiggy +
// Zomato (both SMS and email) so a cancel lands on the SAME docId as the
// booking and frees the table. Same inputs → same key.
//   name "Nikitha", date "2026-06-19", time "13:00" → "nd-nikitha-20260619-1300"
// ════════════════════════════════════════════════════════
function aggMatchKey(name, date, time) {
  const slug = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 20);
  const d = String(date || '').replace(/[^0-9]/g, '');        // YYYYMMDD
  const t = String(time || '').replace(/[^0-9]/g, '').slice(0, 4); // HHMM
  return `nd-${slug}-${d}-${t}`;
}

// Deterministic fallback id (idempotent) when name/date/time are incomplete.
function stableHashId(prefix, text) {
  const hash = require('crypto').createHash('sha256').update(String(text || '')).digest('hex').slice(0, 10);
  return `${prefix}-${hash}`;
}

// Parse an aggregator date/time string, INFERRING the year when it is missing.
// Zomato SMS bookings ("15 Jun") and some District cancel-email body formats
// ("Monday 15 June | 9:00 PM") omit the year. We infer the current year unless
// the date is clearly last-season (>120 days behind → early next year), so an
// SMS booking and its cancel email resolve to the SAME YYYY-MM-DD and match.
function parseAggDateTime(raw) {
  if (!raw) return { date: '', time: '' };
  let s = String(raw);
  if (!/\b\d{4}\b/.test(s)) {
    const dm = s.match(/(\d{1,2})\s+([A-Za-z]{3,})/);
    if (dm && MONTHS[dm[2].toLowerCase()]) {
      const now = new Date();
      const cy = now.getFullYear();
      const cand = new Date(`${dm[1]} ${dm[2]} ${cy} 00:00:00`);
      let yr = cy;
      if (!isNaN(cand.getTime())) {
        const graceMs = 120 * 24 * 60 * 60 * 1000;
        if (cand.getTime() < now.getTime() - graceMs) yr = cy + 1;
      }
      s = s.replace(dm[0], `${dm[0]} ${yr}`);
    }
  }
  return parseIndianDateTime(s);
}

// ════════════════════════════════════════════════════════
// EAZYDINER
// Senders: booking@eazydiner.com (new), recon@eazydiner.com (status updates)
//
// Real email format (per inbox sample):
// New:    Subject "EatOut Reservation Confirmation from EazyDiner [Booking ID - 17785032]"
//         Body: "EazyDiner confirms reservation for {Name} (Prime Guest|Regular Guest)
//                Guest mobile: +91...
//                When: 28-Apr-2026
//                At: 9:00 PM
//                No. of people: 4 ..."
// Cancel: Subject "Reservation Cancellation[18466897]"
//         Body: "EazyDiner confirms cancellation of reservation for: {Name}(+91...)
//                Booking Id(Confirmation No.): 18466897
//                When: 13-Jun-2026   At: 09:30 PM   No. of people: 3"
//
// MATCH: real numeric Booking ID — identical on booking + cancel. (No name/date key needed.)
// ════════════════════════════════════════════════════════
function parseEazyDiner({ from = '', subject = '', body = '' }) {
  const senderMatch = /eazydiner\.com/i.test(from) || /EZDINE|EAZY/i.test(from);
  const subjectHints = /eazydiner|eatout|reservation/i.test(subject);
  if (!senderMatch && !subjectHints) return null;

  const text = htmlToText(body);

  // Status detection
  let status = 'confirmed';
  if (/cancel/i.test(subject)) status = 'cancelled';
  else if (/materializ/i.test(subject)) status = 'materialized';
  else if (/complete/i.test(subject)) status = 'completed';
  else if (/modif|reschedul/i.test(subject)) status = 'modified';

  // Booking ID — required.
  const idFromSubj = subject.match(/\[Booking\s*ID\s*[-:]\s*(\d+)\]/i)
                  || subject.match(/\[ID\s*[:\-]?\s*(\d+)\]/i)
                  || subject.match(/Booking\s*ID\s*[:\-]\s*(\d+)/i)
                  || subject.match(/Cancellation\s*\[(\d+)\]/i)   // EazyDiner cancellation
                  || subject.match(/\[(\d{6,})\]/);                // fallback: any [6+ digit number]
  const idFromBody = text.match(/Booking\s*Id\s*\(Confirmation\s*No\.?\)\s*[:\s]+(\d+)/i)
                  || text.match(/Confirmation\s*Number[:\s]+(\d+)/i)
                  || text.match(/Your\s+confirmation\s+number\s+is[:\s]+(\d+)/i)
                  || text.match(/Booking\s*ID[:\s]+(\d+)/i)
                  || text.match(/Reservation\s*ID[:\s]+(\d+)/i);
  const idM = idFromSubj || idFromBody;
  if (!idM) return null;
  const externalId = String(idM[1]);

  // Customer name — formats seen in real inbox:
  //   "EazyDiner confirms Eatout reservation for Uchita"
  //   "EazyDiner confirms reservation for Amit (Prime Guest)"
  //   "EazyDiner confirms cancellation of reservation for: Siddarth(+91...)"  ← cancel
  //   "Guest Name: Aarsh"  (status updates)
  const nameM = text.match(/confirms?\s+(?:Eatout\s+)?reservation\s+for\s+([A-Za-z][^(\n]*?)(?=\s*\(|\s*\n|$)/i)
            || text.match(/cancellation\s+of\s+reservation\s+for[:\s]+([A-Za-z][^(\n]*?)(?=\s*\(|\s*\n|$)/i)
            || text.match(/Guest\s*Name[:\s]+([^\n]+)/i)
            || text.match(/(?:Customer|Guest)\s*Name[:\s]+([^\n]+)/i);

  // Phone
  const phoneM = text.match(/Guest\s*mobile[:\s]+(\+?\d[\d\s\-]{8,14})/i)
             || text.match(/Mobile[:\s]+(\+?\d[\d\s\-]{8,14})/i)
             || text.match(/for[:\s]+[A-Za-z][^\n(]*\((\+?\d[\d\s\-]{8,14})\)/i)  // "for: Name(+91...)"
             || text.match(/(?:Phone|Contact)[:\s]+(\+?\d[\d\s\-]{8,14})/i);

  // Date — "When: 28-Apr-2026"
  const dateM = text.match(/When[:\s]+(\d{1,2}[-\/\s][A-Za-z]+[-\/\s]\d{4})/i);
  // Time — "At: 9:00 PM"
  const timeM = text.match(/At[:\s]+(\d{1,2}:\d{2}\s*(?:AM|PM))/i);
  // Combined Date/Time fallback
  const dtCombinedM = !dateM && !timeM && (
    text.match(/Date\s*\/\s*Time[:\s]+([^\n]+)/i)
    || text.match(/Reservation\s*Date[:\s]+([^\n]+)/i)
  );

  // Party size
  const psM = text.match(/No\.\s*of\s*people[:\s]+(\d+)/i)
          || text.match(/Party\s*Size[:\s]+(\d+)/i)
          || text.match(/Pax[:\s]+(\d+)/i)
          || text.match(/(\d+)\s+(?:guests?|people|pax)/i);

  // Held until (optional)
  const heldM = text.match(/will\s*be\s*held\s*until\s+([^\n]+)/i);
  const isPrime = /Prime\s+(Member|Guest|Customer)/i.test(text);
  const notesM = text.match(/Special\s*Request[:\s]+([^\n]+)/i)
             || text.match(/Notes[:\s]+([^\n]+)/i);

  const guestName = (nameM && nameM[1] || '').trim().replace(/\s+/g, ' ');
  const phone = (phoneM && phoneM[1] || '').trim();
  const ps = parseInt(psM && psM[1] || '0', 10);
  const heldUntil = (heldM && heldM[1] || '').trim();
  const notes = (notesM && notesM[1] || '').trim();

  // Parse date/time (used by both booking + cancel so the Cancelled tab can show them)
  let date = '', time = '';
  if (dateM) date = parseIndianDateTime(dateM[1]).date;
  if (timeM) time = parseIndianDateTime(timeM[1]).time;
  if (!date && !time && dtCombinedM) {
    const parsed = parseIndianDateTime(dtCombinedM[1]);
    date = parsed.date;
    time = parsed.time;
  }

  // Cancellations need the ID; we now also carry name/date/time for display.
  if (status === 'cancelled' && externalId) {
    return {
      source: 'eazydiner',
      externalId,
      status,
      guestName: guestName || '',
      guestPhone: normalizePhone(phone),
      partySize: ps || 0,
      bookingDate: date,
      arrivalTime: time,
      customerType: isPrime ? 'Prime' : 'Regular',
      notes,
      heldUntil: '',
      raw: { subject, fromAddress: from }
    };
  }

  // Status updates (materialized/completed) — keep what we have
  if (status === 'materialized' || status === 'completed') {
    return {
      source: 'eazydiner',
      externalId,
      status,
      guestName: guestName || '',
      guestPhone: normalizePhone(phone),
      partySize: ps || 0,
      bookingDate: date,
      arrivalTime: time,
      customerType: isPrime ? 'Prime' : 'Regular',
      notes,
      heldUntil: '',
      raw: { subject, fromAddress: from }
    };
  }

  // For new bookings, require name + party size
  if (!guestName || !ps) return null;

  return {
    source: 'eazydiner',
    externalId,
    status,
    guestName,
    guestPhone: normalizePhone(phone),
    partySize: ps,
    bookingDate: date,
    arrivalTime: time,
    customerType: isPrime ? 'Prime' : 'Regular',
    notes,
    heldUntil,
    raw: { subject, fromAddress: from }
  };
}

// ════════════════════════════════════════════════════════
// SWIGGY DINEOUT
// Senders: noreply@swiggy.in, dineout@swiggy.in
//
// Real email format (per inbox sample):
// New:    Subject "Booking request for 2026-06-19 13:00:00 received!"
//         Body: "We've received a booking request from {Name} with contact
//                {10-digit phone} for {YYYY-MM-DD HH:MM:SS} with total {N} PAX.
//                Booking ID: {numeric}. Deal: {offer text}. Restaurant: HOD ..."
// Cancel: Subject "Deal Status Update!" / "Booking Status Update!"
//         Body: "...{Name} canceled their deal {DEAL-id} of {N} PAX at HOD ...
//                for {YYYY-MM-DD HH:MM:SS}."
//
// MATCH: name + date + time (Booking ID ≠ Deal id, so neither number is usable).
// ════════════════════════════════════════════════════════
function parseSwiggy({ from = '', subject = '', body = '' }) {
  const senderMatch = /swiggy\.in|dineout/i.test(from) || /SWGY|SWIGGY/i.test(from);
  if (!senderMatch && !/swiggy|dineout/i.test(subject + body)) return null;

  const text = htmlToText(body);

  // Status detection — cancels say "X canceled their deal …" (American single-L)
  // under subject "Deal Status Update!" (no "cancel" word in the subject).
  let status = 'confirmed';
  if (/cancel(?:l)?ed\s+their\s+deal/i.test(text)
      || /Booking\s*:\s*Cancel/i.test(text)
      || /has\s+been\s+cancel(?:l)?ed/i.test(text)
      || /cancel/i.test(subject)) {
    status = 'cancelled';
  } else if (/modif|reschedul/i.test(subject + ' ' + text)) {
    status = 'modified';
  }

  // Customer name —
  //   booking: "booking request from {Name} with contact …"
  //   cancel:  "...let you know that {Name} canceled their deal …"
  // The cancel pattern is CASE-SENSITIVE: it captures the 1–3 capitalised name
  // tokens immediately before "canceled their deal" so it never swallows the
  // lowercase lead-in ("we just wanted to let you know that ...").
  const nameM = text.match(/from\s+([A-Za-z][A-Za-z\s.'-]{1,60}?)\s+with\s+(?:contact|\d)/i)
            || text.match(/([A-Z][A-Za-z.'\-]+(?:\s+[A-Z][A-Za-z.'\-]+){0,2})\s+cancel(?:l)?ed\s+their\s+deal/)
            || text.match(/\bthat\s+([A-Za-z][A-Za-z.'\-]+(?:\s+[A-Za-z.'\-]+){0,2}?)\s+cancel(?:l)?ed\s+their\s+deal/i)
            || text.match(/(?:Customer|Guest)\s*Name[:\s]+([^\n]+)/i)
            || text.match(/Booked\s*by[:\s]+([^\n]+)/i);

  // Phone — booking only ("with contact 9902597164")
  const phoneM = text.match(/with\s+contact\s+(\+?\d[\d\s\-]{8,14})/i)
             || text.match(/(?:Customer|Guest|Contact)\s*(?:Mobile|Phone|Number)[:\s]+([+\d\s\-]+)/i)
             || text.match(/Mobile[:\s]+([+\d\s\-]+)/i);

  // Party size — booking "with total {N} PAX", cancel "of {N} PAX"
  const psM = text.match(/with\s+total\s+(\d+)\s*PAX/i)
          || text.match(/of\s+(\d+)\s*PAX/i)
          || text.match(/(?:Party\s*Size|No\.\s*of\s*(?:Guests|People|Pax))[:\s]+(\d+)/i)
          || text.match(/(\d+)\s*(?:guests?|people|pax)/i);

  // Date/time — both booking + cancel carry "for YYYY-MM-DD HH:MM:SS"
  const dtCombinedM = text.match(/for\s+(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2}(?::\d{2})?)/i);
  const dateM = !dtCombinedM && (
    text.match(/(?:Booking|Reservation|Visit)\s*Date[:\s]+([^\n]+)/i)
    || text.match(/Date[:\s]+([^\n]+)/i)
  );
  const timeM = !dtCombinedM && (
    text.match(/(?:Booking|Reservation|Visit|Arrival)\s*Time[:\s]+([^\n]+)/i)
    || text.match(/Time[:\s]+([^\n]+)/i)
  );

  // Numeric ids — kept for staff reference only, NOT used for matching.
  const bookingIdM = text.match(/Booking\s*ID[:\s#]+(\d{6,})/i)
                  || subject.match(/(?:Booking\s*ID|#)\s*[:\-]?\s*(\d{6,})/i);
  const dealIdM = text.match(/deal\s+(\d{6,})/i);
  const platformRef = (bookingIdM && bookingIdM[1]) || (dealIdM && dealIdM[1]) || '';

  const guestName = (nameM && nameM[1] || '').trim();
  const phone = (phoneM && phoneM[1] || '').trim();
  const ps = parseInt(psM && psM[1] || '0', 10);

  // Parse date/time
  let date = '', time = '';
  if (dtCombinedM) {
    date = dtCombinedM[1];
    const t = dtCombinedM[2].split(':');
    time = `${String(parseInt(t[0], 10)).padStart(2, '0')}:${t[1]}`;
  } else if (dateM && timeM) {
    date = parseIndianDateTime(dateM[1]).date;
    time = parseIndianDateTime(timeM[1]).time;
  } else {
    const combined = text.match(/(?:Booking|Reservation|Visit)\s*(?:Date(?:\s*&\s*|\s*\/\s*)Time|Slot)[:\s]+([^\n]+)/i);
    if (combined) {
      const dt = parseIndianDateTime(combined[1]);
      date = dt.date;
      time = dt.time;
    }
  }

  // Need name + date + time to build a reliable match key. Without it we cannot
  // safely free the right table on a cancel — skip rather than guess.
  if (!guestName || !date || !time) return null;
  const externalId = aggMatchKey(guestName, date, time);

  const discountM = text.match(/(?:Discount|Offer)[:\s]+([^\n]+)/i)
                 || text.match(/Deal:\s+([^\n.]+)/i);
  const offer = (discountM && discountM[1] || '').trim();
  const notes = [
    platformRef ? `Swiggy ref ${platformRef}` : '',
    offer ? `Offer: ${offer}` : ''
  ].filter(Boolean).join(' · ');

  if (status === 'cancelled') {
    return {
      source: 'swiggy',
      externalId,
      status: 'cancelled',
      guestName,
      guestPhone: normalizePhone(phone),
      partySize: ps || 0,
      bookingDate: date,
      arrivalTime: time,
      customerType: 'Regular',
      notes,
      raw: { subject, fromAddress: from }
    };
  }

  // New bookings need a party size
  if (!ps) return null;

  return {
    source: 'swiggy',
    externalId,
    status,
    guestName,
    guestPhone: normalizePhone(phone),
    partySize: ps,
    bookingDate: date,
    arrivalTime: time,
    customerType: 'Regular',
    notes,
    raw: { subject, fromAddress: from }
  };
}

// ════════════════════════════════════════════════════════
// ZOMATO / DISTRICT (EMAIL)
// Senders: noreply@zomato.com, diningsupport@zomato.com,
//          noreply@district.in, dining@district.in
//
// Real email format (per inbox sample):
// New:    Subject "Table booking from {Name} | {Outlet}"
//         Body: minimal — usually only the customer name (no phone/time/pax)
//         → flagged needsManualEntry. The SMS forwarder carries the real
//           booking details for Zomato new bookings.
// Cancel: Subject "Booking cancellation alert | {TIME}, {DATE} | {Outlet}"
//         Body: "Table booking cancelled ... Booking by {Name} ...
//                Booking date & Time {Day DD Month} | {h:mm AM/PM} ...
//                Number of guest(s) {N} guests"
//
// MATCH: name + date + time (same key the Zomato SMS parser builds), so a
//        District cancel EMAIL frees a table booked via the Zomato SMS.
// ════════════════════════════════════════════════════════
function parseZomato({ from = '', subject = '', body = '' }) {
  const senderMatch = /zomato\.com|district\.in/i.test(from) || /ZOMATO|DISTRICT/i.test(from);
  if (!senderMatch && !/zomato|district/i.test(subject)) return null;

  const text = htmlToText(body);

  let status = 'confirmed';
  if (/cancel/i.test(subject) || /booking\s+cancelled/i.test(text)) status = 'cancelled';

  // 🆕 2026-06-17 — Zomato NEW bookings now come SOLELY from the forwarded SMS
  // (parseZomatoSMS). The District/Zomato EMAIL is used ONLY to CANCEL a booking.
  // A new-booking email previously created either a DUPLICATE of the SMS row
  // (the email carries the FULL name e.g. "Aatish Sah" while the SMS carries the
  // SHORT name "Aatish" → different match key → second row) or a name-only
  // "needs manual review" row (no pax/time) — pure noise that grew as the SMS
  // backlog drained. Drop new-booking emails here; CANCELLATIONS continue below.
  // Fail-open: anything detected as a cancel still flows through and frees a table.
  if (status !== 'cancelled') return null;

  // Try to extract a real reservation ID (rare); else we fall back to name+date+time.
  let externalId = '';
  const idM = text.match(/(?:Reservation|Booking|Confirmation)\s*(?:ID|Number|Code)[:\s]+([A-Z0-9]{6,})/i)
          || subject.match(/#?([A-Z]{1,3}\d{6,})/);
  if (idM) externalId = String(idM[1]);

  // Customer name — subject "Table booking from {Name} | ..." OR body "Booking by\n{Name}"
  let guestName = '';
  const subjNameM = subject.match(/Table\s*booking\s*(?:cancelled\s*)?from\s+([A-Za-z][A-Za-z\s.'-]{1,60}?)\s*[|,—-]/i)
                || subject.match(/Booking\s*from\s+([A-Za-z][A-Za-z\s.'-]{1,60}?)\s*[|,—-]/i);
  const bodyNameM = text.match(/Booking\s*by\s*[\n:]\s*([A-Za-z][^\n]{1,60})/i)
                || text.match(/Booking\s*by[:\s]+([A-Za-z][A-Za-z\s.'-]{1,60})/i)
                || text.match(/(?:Customer|Guest)\s*Name[:\s]+([^\n]+)/i);
  if (subjNameM) guestName = subjNameM[1].trim();
  else if (bodyNameM) guestName = bodyNameM[1].trim();

  // Party size (e.g., "8 guests" / "Number of guest(s) 8")
  const psM = text.match(/Number\s*of\s*guest\(?s?\)?[:\s]*\n?\s*(\d+)/i)
          || text.match(/(?:Party\s*Size|No\.\s*of\s*(?:Guests|People|Pax))[:\s]+(\d+)/i)
          || text.match(/(\d+)\s*(?:guests?|people|pax)/i);
  const ps = parseInt(psM && psM[1] || '0', 10);

  // Phone (rarely present in Zomato emails)
  const phoneM = text.match(/(?:Mobile|Phone|Contact)[:\s]+([+\d\s\-]+)/i);
  const phone = (phoneM && phoneM[1] || '').trim();

  // Date/time — cancellation emails carry:
  //   subject: "...| 09:00PM, 15 Jun 2026 |..."
  //   body: "Booking Date : 09:00PM, 15 Jun 2026" / "Booking date & Time\nMonday 15 June | 9:00 PM"
  let dateRawStr = '';
  const dtSubjM = subject.match(/\|\s*(\d{1,2}:\d{2}\s*(?:AM|PM),?\s*\d{1,2}\s*[A-Za-z]+\s*\d{4})\s*\|/i)
              || subject.match(/(\d{1,2}:\d{2}\s*(?:AM|PM),?\s*\d{1,2}\s*[A-Za-z]+\s*\d{4})/i);
  const dtBodyM = text.match(/Booking\s*date\s*&\s*Time[\s:]+([^\n]+)/i)
              || text.match(/Booking\s*Date[:\s]+([^\n]+)/i)
              || text.match(/(?:Booking|Reservation|Visit)\s*(?:Date|Time|Slot)[:\s]+([^\n]+)/i);
  if (dtSubjM) dateRawStr = dtSubjM[1];
  else if (dtBodyM) dateRawStr = dtBodyM[1];
  const { date, time } = parseAggDateTime(dateRawStr);

  // If we don't even have a name, can't do anything useful
  if (!guestName) return null;

  // Match key — name + date + time, identical to the Zomato SMS booking parser.
  // (A name-only NEW booking email has no date/time → key degrades to name-only;
  //  that's fine — the SMS is the authoritative source for Zomato new bookings.)
  if (!externalId) externalId = aggMatchKey(guestName, date, time);

  const hasMinimumData = guestName && ps && date;

  return {
    source: 'zomato',
    externalId,
    status,
    guestName,
    guestPhone: normalizePhone(phone),
    partySize: ps || 0,
    bookingDate: date,
    arrivalTime: time,
    customerType: 'Regular',
    notes: 'Phone/time/pax: see Zomato/District app',
    needsManualEntry: status !== 'cancelled' && !hasMinimumData,
    raw: { subject, fromAddress: from }
  };
}

// ════════════════════════════════════════════════════════
// ZOMATO SMS PARSER
// SMS forwarder posts SMS as { from: "AD-ZOMATO-S", text: "Zomato Dining: ..." }.
//
// Sample formats observed:
//   "Zomato Dining: Slot booked at 08:00PM, 28 Apr, for 10 people.
//    Customer name: Debangshu|Res:21568665 -ZOMATO"
//   "Zomato Dining: Booking cancelled. Res:21568665 -ZOMATO"
//   "Zomato Dining: Booking modified to 09:00PM, 28 Apr, for 12 people. Res:... -ZOMATO"
//
// NOTE: "Res:" is the RESTAURANT id (constant) — NOT a per-booking id. We key
//       bookings on name + date + time so the District cancel EMAIL can match.
//       A bare cancel SMS ("Booking cancelled. Res:…") has no name/date/time, so
//       it cannot identify a table — we skip it and rely on the cancel email.
// ════════════════════════════════════════════════════════
function parseZomatoSMS({ from = '', text = '' }) {
  if (!/ZOMATO/i.test(from)) return null;
  if (!/^\s*Zomato\s+Dining\s*:/i.test(text)) return null;

  // Reservation number = restaurant id (constant). Kept for reference only.
  const resM = text.match(/Res[:\s]+(\d+)/i);
  const resId = resM ? String(resM[1]) : '';

  let status = 'confirmed';
  if (/cancel/i.test(text)) status = 'cancelled';

  // Booking details (present on new/modified; usually absent on cancel SMS)
  const timeM = text.match(/(?:at|to)\s+(\d{1,2}:\d{2}\s*(?:AM|PM))/i);
  const dateM = text.match(/(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*)/i);
  const psM = text.match(/for\s+(\d+)\s*(?:people|pax|guests?|persons?)/i);
  const nameM = text.match(/Customer\s*name[:\s]+([^|\n\r]+)/i);

  const guestName = (nameM && nameM[1] || '').trim();
  const partySize = parseInt(psM && psM[1] || '0', 10);

  // Zomato SMS omits the year — parseAggDateTime infers it (same 120-day rule the
  // cancel email uses) so an SMS booking and its District cancel email match.
  let dateTimeStr = '';
  if (dateM) {
    dateTimeStr = dateM[1].trim();
    if (timeM) dateTimeStr += ` ${timeM[1]}`;
  } else if (timeM) {
    dateTimeStr = timeM[1];
  }
  const { date, time } = parseAggDateTime(dateTimeStr);

  // CANCEL via SMS — matchable only if it actually carries name + date + time.
  // The common cancel SMS has none of these → skip; the District cancel EMAIL
  // (full details) frees the table.
  if (status === 'cancelled') {
    if (guestName && date && time) {
      return {
        source: 'zomato',
        externalId: aggMatchKey(guestName, date, time),
        status: 'cancelled',
        guestName,
        guestPhone: '',
        partySize: partySize || 0,
        bookingDate: date,
        arrivalTime: time,
        customerType: 'Regular',
        notes: resId ? `Res ${resId}` : '',
        raw: { from, body: text, channel: 'sms' }
      };
    }
    return null; // handled by the District cancellation email
  }

  // NEW / MODIFIED booking — key on name+date+time so the cancel email matches.
  const externalId = (guestName && date && time)
    ? aggMatchKey(guestName, date, time)
    : stableHashId('zsms', text); // deterministic fallback (won't match a cancel, won't duplicate)

  const hasMinimumData = guestName && partySize && date;

  return {
    source: 'zomato',
    externalId,
    status,
    guestName: guestName || '(see Zomato app)',
    guestPhone: '', // Zomato SMS never includes phone
    partySize: partySize || 0,
    bookingDate: date,
    arrivalTime: time,
    customerType: 'Regular',
    notes: ['Phone: see Zomato/District app', resId ? `Res ${resId}` : ''].filter(Boolean).join(' · '),
    needsManualEntry: !hasMinimumData,
    raw: { from, body: text, channel: 'sms' }
  };
}

// ════════════════════════════════════════════════════════
// Try all parsers in order. Returns first match or null.
//
// SMS messages have { from, text } — no subject/body.
// Email messages have { from, subject, body }.
// ════════════════════════════════════════════════════════
function tryAllParsers(msg) {
  // SMS path: { from, text } and no body → route to SMS parsers first
  if (msg.text && !msg.body) {
    return parseZomatoSMS({ from: msg.from || '', text: msg.text }) || null;
  }
  // FORWARDED-SMS-AS-EMAIL path: a phone SMS-forwarder re-sends an aggregator
  // booking SMS into the inbox as an EMAIL. The From is the owner's own gmail,
  // the SMS sender id is in the SUBJECT ("SMS from VA-ZOMATO-S"), and the SMS
  // text is the BODY ("Zomato Dining: Slot booked at …"). Detect that shape and
  // route it to the SMS parsers using the subject sender-id as `from` and the
  // body as `text`. Fail-open: if no SMS parser matches, fall through to the
  // email parsers below (worst case → NeedsReview, never dropped).
  const _subj = msg.subject || '';
  const _smsHdr = _subj.match(/SMS\s+from\s+([A-Za-z0-9._\-]+)/i);
  if (_smsHdr) {
    const _smsFrom = _smsHdr[1]; // e.g. "VA-ZOMATO-S"
    const _smsText = msg.body || '';
    const _smsHit = parseZomatoSMS({ from: _smsFrom, text: _smsText });
    if (_smsHit) return _smsHit;
  }
  // Email path
  return parseEazyDiner(msg) || parseSwiggy(msg) || parseZomato(msg) || null;
}

module.exports = {
  parseEazyDiner,
  parseSwiggy,
  parseZomato,
  parseZomatoSMS,
  tryAllParsers,
  parseIndianDateTime,
  normalizePhone,
  htmlToText,
  aggMatchKey
};
