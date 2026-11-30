// ════════════════════════════════════════════════════════
// HOD aggregator parsers — Swiggy / EazyDiner / Zomato
// ────────────────────────────────────────────────────────
// Input shape: { from, subject, body }
// Output shape (success): {
//   source, externalId, status, guestName, guestPhone,
//   partySize, bookingDate ('YYYY-MM-DD'), arrivalTime ('HH:MM'),
//   customerType, notes, heldUntil, raw
// }
// Output shape (no match): null
// ────────────────────────────────────────────────────────
// IMPORTANT: Patterns below are based on samples discussed in prior
// design chats. Tighten regexes against real production emails as
// they come in. Each parser is defensive — returns null on
// unexpected formats so the orchestrator can log + skip.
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
// EAZYDINER
// Senders: booking@eazydiner.com (new), recon@eazydiner.com (status)
// New: subject contains "Reservation Confirmed" or similar
// Status: subject contains "Materialized" / "Complete" / "Cancelled"
// ════════════════════════════════════════════════════════
// ════════════════════════════════════════════════════════
// EAZYDINER
// Senders: booking@eazydiner.com (new), recon@eazydiner.com (status updates)
//
// Real email format (per inbox sample):
// New: Subject "EatOut Reservation Confirmation from EazyDiner [Booking ID - 17785032]"
//      Body: "...confirms reservation for {Name} (Prime Guest|Regular Guest)
//             Guest mobile: +91...
//             When: 28-Apr-2026
//             At: 9:00 PM
//             No. of people: 4
//             Your confirmation number is: 12345
//             ...will be held until 9:30 PM"
//
// Status: Subject "Reservation Materialized | Complete | Cancelled"
//         Body: "Confirmation Number: 12345
//                Guest Name: ...
//                Guest mobile: +91...
//                Date/Time: ...
//                No. of people: 4"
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
  // Subject formats seen in real inbox:
  //   "[Booking ID - 17785032]"  (booking@eazydiner.com)
  //   "[ID: 17776999]"           (recon@eazydiner.com - status update)
  const idFromSubj = subject.match(/\[Booking\s*ID\s*[-:]\s*(\d+)\]/i)
                  || subject.match(/\[ID\s*[:\-]?\s*(\d+)\]/i)
                  || subject.match(/Booking\s*ID\s*[:\-]\s*(\d+)/i)
                  || subject.match(/Cancellation\s*\[(\d+)\]/i)   // 🔴 2026-05-17 — EazyDiner cancellation
                  || subject.match(/\[(\d{6,})\]/);                // 🔴 fallback: any [6+ digit number]
  const idFromBody = text.match(/Confirmation\s*Number[:\s]+(\d+)/i)
                  || text.match(/Your\s+confirmation\s+number\s+is[:\s]+(\d+)/i)
                  || text.match(/Booking\s*ID[:\s]+(\d+)/i)
                  || text.match(/Reservation\s*ID[:\s]+(\d+)/i);
  const idM = idFromSubj || idFromBody;
  if (!idM) return null;
  const externalId = String(idM[1]);

  // Customer name — three formats seen in real inbox:
  // 1. "EazyDiner confirms Eatout reservation for Uchita\n"     (NO parens!)
  // 2. "EazyDiner confirms reservation for Amit (Prime Guest)"  (with parens)
  // 3. "Guest Name: Aarsh"                                       (status updates)
  // The regex captures up until the first "(" or newline, whichever comes first.
  const nameM = text.match(/confirms?\s+(?:Eatout\s+)?reservation\s+for\s+([A-Za-z][^(\n]*?)(?=\s*\(|\s*\n|$)/i)
            || text.match(/Guest\s*Name[:\s]+([^\n]+)/i)
            || text.match(/(?:Customer|Guest)\s*Name[:\s]+([^\n]+)/i);

  // Phone
  const phoneM = text.match(/Guest\s*mobile[:\s]+(\+?\d[\d\s\-]{8,14})/i)
             || text.match(/Mobile[:\s]+(\+?\d[\d\s\-]{8,14})/i)
             || text.match(/(?:Phone|Contact)[:\s]+(\+?\d[\d\s\-]{8,14})/i);

  // Date — formats: "When: 28-Apr-2026" or "Date/Time: ..."
  const dateM = text.match(/When[:\s]+(\d{1,2}[-\/\s][A-Za-z]+[-\/\s]\d{4})/i);

  // Time — formats: "At: 9:00 PM" or part of Date/Time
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

  // Held until (optional, shows reservation grace period)
  const heldM = text.match(/will\s*be\s*held\s*until\s+([^\n]+)/i);

  // Prime status detection
  const isPrime = /Prime\s+(Member|Guest|Customer)/i.test(text);

  // Special requests (optional)
  const notesM = text.match(/Special\s*Request[:\s]+([^\n]+)/i)
             || text.match(/Notes[:\s]+([^\n]+)/i);

  const guestName = (nameM && nameM[1] || '').trim().replace(/\s+/g, ' ');
  const phone = (phoneM && phoneM[1] || '').trim();
  const ps = parseInt(psM && psM[1] || '0', 10);
  const heldUntil = (heldM && heldM[1] || '').trim();
  const notes = (notesM && notesM[1] || '').trim();

  // Cancellations only need the ID
  if (status === 'cancelled' && externalId) {
    return {
      source: 'eazydiner',
      externalId,
      status,
      guestName: guestName || '',
      guestPhone: normalizePhone(phone),
      partySize: ps || 0,
      bookingDate: '',
      arrivalTime: '',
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
      bookingDate: '',
      arrivalTime: '',
      customerType: isPrime ? 'Prime' : 'Regular',
      notes,
      heldUntil: '',
      raw: { subject, fromAddress: from }
    };
  }

  // For new bookings, require name + party size
  if (!guestName || !ps) return null;

  // Parse date/time
  let date = '', time = '';
  if (dateM) {
    const parsed = parseIndianDateTime(dateM[1]);
    date = parsed.date;
  }
  if (timeM) {
    const parsed = parseIndianDateTime(timeM[1]);
    time = parsed.time;
  }
  if (!date && !time && dtCombinedM) {
    const parsed = parseIndianDateTime(dtCombinedM[1]);
    date = parsed.date;
    time = parsed.time;
  }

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
// Subject: "Booking request for [Restaurant]"
//          OR "Booking Status Update!" (for cancel)
// Body: "...from {NAME} with contact {10-digit phone}
//        for {YYYY-MM-DD HH:MM:SS} with total {N} PAX
//        Booking ID: {numeric ID}
//        Booking:Confirmed | Booking:Cancelled
//        Discount: {text}"
// ════════════════════════════════════════════════════════
function parseSwiggy({ from = '', subject = '', body = '' }) {
  const senderMatch = /swiggy\.in|dineout/i.test(from) || /SWGY|SWIGGY/i.test(from);
  if (!senderMatch && !/swiggy|dineout/i.test(subject + body)) return null;

  const text = htmlToText(body);

  // Booking ID — required
  const idM = text.match(/Booking\s*ID[:\s#]+(\d{6,})/i)
          || subject.match(/(?:Booking\s*ID|#)\s*[:\-]?\s*(\d{6,})/i);
  if (!idM) return null;
  const externalId = String(idM[1]);

  // Status detection
  let status = 'confirmed';
  if (/Booking\s*:\s*Cancel/i.test(text) || /cancel/i.test(subject) || /has been cancelled/i.test(text)) {
    status = 'cancelled';
  } else if (/modif|reschedul/i.test(subject + ' ' + text)) {
    status = 'modified';
  }

  // Customer name — Swiggy format: "from {Name} with contact"
  // Also fallback to "Name:" key-value form
  const nameM = text.match(/from\s+([A-Za-z][A-Za-z\s.'-]{1,60}?)\s+with\s+(?:contact|\d)/i)
            || text.match(/(?:Customer|Guest)\s*Name[:\s]+([^\n]+)/i)
            || text.match(/Booked\s*by[:\s]+([^\n]+)/i);

  // Phone — Swiggy format: "with contact {10digits}"
  const phoneM = text.match(/with\s+contact\s+(\+?\d[\d\s\-]{8,14})/i)
             || text.match(/(?:Customer|Guest|Contact)\s*(?:Mobile|Phone|Number)[:\s]+([+\d\s\-]+)/i)
             || text.match(/Mobile[:\s]+([+\d\s\-]+)/i);

  // Party size — Swiggy format: "with total {N} PAX"
  const psM = text.match(/with\s+total\s+(\d+)\s*PAX/i)
          || text.match(/(?:Party\s*Size|No\.\s*of\s*(?:Guests|People|Pax))[:\s]+(\d+)/i)
          || text.match(/(\d+)\s*(?:guests?|people|pax)/i);

  // Date/time — Swiggy format: "for YYYY-MM-DD HH:MM:SS"
  const dtCombinedM = text.match(/for\s+(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2}(?::\d{2})?)/i);
  const dateM = !dtCombinedM && (
    text.match(/(?:Booking|Reservation|Visit)\s*Date[:\s]+([^\n]+)/i)
    || text.match(/Date[:\s]+([^\n]+)/i)
  );
  const timeM = !dtCombinedM && (
    text.match(/(?:Booking|Reservation|Visit|Arrival)\s*Time[:\s]+([^\n]+)/i)
    || text.match(/Time[:\s]+([^\n]+)/i)
  );

  const guestName = (nameM && nameM[1] || '').trim();
  const phone = (phoneM && phoneM[1] || '').trim();
  const ps = parseInt(psM && psM[1] || '0', 10);

  // For cancellations, ID alone is enough
  if (status === 'cancelled' && externalId) {
    return {
      source: 'swiggy',
      externalId,
      status,
      guestName: guestName || '',
      guestPhone: normalizePhone(phone),
      partySize: ps || 0,
      bookingDate: '',
      arrivalTime: '',
      customerType: 'Regular',
      notes: '',
      raw: { subject, fromAddress: from }
    };
  }

  // For new bookings, require name + party size
  if (!guestName || !ps) return null;

  // Parse date/time
  let date = '', time = '';
  if (dtCombinedM) {
    date = dtCombinedM[1];
    // Convert HH:MM:SS to HH:MM, handle 24h format
    const t = dtCombinedM[2].split(':');
    let hh = parseInt(t[0], 10);
    time = `${String(hh).padStart(2, '0')}:${t[1]}`;
  } else if (dateM && timeM) {
    const d = parseIndianDateTime(dateM[1]);
    const t = parseIndianDateTime(timeM[1]);
    date = d.date;
    time = t.time;
  } else {
    const combined = text.match(/(?:Booking|Reservation|Visit)\s*(?:Date(?:\s*&\s*|\s*\/\s*)Time|Slot)[:\s]+([^\n]+)/i);
    if (combined) {
      const dt = parseIndianDateTime(combined[1]);
      date = dt.date;
      time = dt.time;
    }
  }

  // Discount/offer extraction (optional)
  const discountM = text.match(/(?:Discount|Offer)[:\s]+([^\n]+)/i);
  const notes = (discountM && discountM[1] || '').trim();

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
    notes: notes ? `Offer: ${notes}` : '',
    raw: { subject, fromAddress: from }
  };
}

// ════════════════════════════════════════════════════════
// ZOMATO / DISTRICT
// Senders: noreply@zomato.com, diningsupport@zomato.com,
//          noreply@district.in, dining@district.in
// Reality (per prior research): Zomato strips details from emails —
// only cancellations have parseable data. New booking emails just
// say "Table booking from X" → we mark needsManualEntry:true so
// door staff fills in details from District app.
// ════════════════════════════════════════════════════════
// ════════════════════════════════════════════════════════
// ZOMATO / DISTRICT (EMAIL)
// Senders: noreply@zomato.com, diningsupport@zomato.com,
//          noreply@district.in, dining@district.in
//
// Real email format (per inbox sample):
// New: Subject "Table booking from {Name} | {Outlet location}"
//      Body: minimal — only customer name, no phone/time/party size
//      → Cloud Function flags needsManualEntry: true
//      → Door staff fills in details from Zomato Partner / District app
//
// Cancel: Subject "Booking cancellation alert" or "...cancelled..."
//         Body: Has more detail (name, date/time, party size)
//
// SMS forwarder will provide full details for new bookings (separate parser).
// ════════════════════════════════════════════════════════
function parseZomato({ from = '', subject = '', body = '' }) {
  const senderMatch = /zomato\.com|district\.in/i.test(from) || /ZOMATO|DISTRICT/i.test(from);
  if (!senderMatch && !/zomato|district/i.test(subject)) return null;

  const text = htmlToText(body);

  let status = 'confirmed';
  if (/cancel/i.test(subject)) status = 'cancelled';

  // Try to extract a reservation ID — formats vary widely
  // For NEW Zomato emails: usually no ID in subject — generate from name+timestamp hash
  let externalId = '';
  const idM = text.match(/(?:Reservation|Booking|Confirmation)\s*(?:ID|Number|Code)[:\s]+([A-Z0-9]+)/i)
          || text.match(/Res(?:ervation)?[:\s]+([A-Z0-9]+)/i)
          || subject.match(/#?([A-Z]{1,3}\d{6,})/);
  if (idM) {
    externalId = String(idM[1]);
  }

  // Customer name — from subject line "Table booking from {Name} | ..."
  // or body "Booking by {Name}" / "Customer Name: {Name}"
  // Note: Zomato/District puts label and value on separate lines:
  //   "Booking by\nVenkatesh Lalam\nBooking date & Time\n..."
  // The \s+ in regex matches newlines.
  let guestName = '';
  const subjNameM = subject.match(/Table\s*booking\s*(?:cancelled\s*)?from\s+([A-Za-z][A-Za-z\s.'-]{1,60}?)\s*[|,—-]/i)
                || subject.match(/Booking\s*from\s+([A-Za-z][A-Za-z\s.'-]{1,60}?)\s*[|,—-]/i);
  // For body match, "Booking by\nVenkatesh Lalam\nBooking date..." we want just "Venkatesh Lalam".
  // Use [^\n] (anything except newline) so we stop at the next line break, not just whitespace.
  const bodyNameM = text.match(/Booking\s*by\s*[\n:]\s*([A-Za-z][^\n]{1,60})/i)
                || text.match(/Booking\s*by[:\s]+([A-Za-z][A-Za-z\s.'-]{1,60})/i)
                || text.match(/(?:Customer|Guest)\s*Name[:\s]+([^\n]+)/i);
  if (subjNameM) guestName = subjNameM[1].trim();
  else if (bodyNameM) guestName = bodyNameM[1].trim();

  // Party size (e.g., "2 guests")
  const psM = text.match(/Number\s*of\s*guest\(?s?\)?[:\s]*\n?\s*(\d+)/i)
          || text.match(/(?:Party\s*Size|No\.\s*of\s*(?:Guests|People|Pax))[:\s]+(\d+)/i)
          || text.match(/(\d+)\s*(?:guests?|people|pax)/i);
  const ps = parseInt(psM && psM[1] || '0', 10);

  // Phone (rarely present in Zomato emails)
  const phoneM = text.match(/(?:Mobile|Phone|Contact)[:\s]+([+\d\s\-]+)/i);
  const phone = (phoneM && phoneM[1] || '').trim();

  // Date/time — cancellation emails have:
  //   "Booking Date : 07:00PM, 19 Apr 2026"
  //   "Booking date & Time\nSunday 19 April | 7:00 PM"
  //   subject: "...| 07:00PM, 19 Apr 2026 |..."
  let dateRawStr = '';
  const dtSubjM = subject.match(/\|\s*(\d{1,2}:\d{2}\s*(?:AM|PM),?\s*\d{1,2}\s*[A-Za-z]+\s*\d{4})\s*\|/i)
              || subject.match(/(\d{1,2}:\d{2}\s*(?:AM|PM),?\s*\d{1,2}\s*[A-Za-z]+\s*\d{4})/i);
  const dtBodyM = text.match(/Booking\s*Date\s*[:\s]+([^\n]+)/i)
              || text.match(/Booking\s*date\s*&\s*Time\s*[\n:]\s*([^\n]+)/i)
              || text.match(/(?:Booking|Reservation|Visit)\s*(?:Date|Time|Slot)[:\s]+([^\n]+)/i);
  if (dtSubjM) dateRawStr = dtSubjM[1];
  else if (dtBodyM) dateRawStr = dtBodyM[1];
  const { date, time } = parseIndianDateTime(dateRawStr);

  // Synthetic external ID generation:
  // Zomato emails (both new bookings and cancellations) usually have NO booking ID.
  // We generate a stable hash so cancellations can be cross-referenced manually
  // by door staff using the Zomato/District app (Zomato's own UI shows the IDs).
  if (!externalId && guestName) {
    const slug = guestName.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 16);
    const hashInput = (status === 'cancelled')
      ? `cancel|${guestName}|${dateRawStr}`              // cancellation: name+date
      : (subject + '|' + (text || '')).slice(0, 500);    // new booking: subject+body
    const hash = require('crypto').createHash('sha256').update(hashInput).digest('hex').slice(0, 8);
    externalId = `synth-${slug}-${hash}`;
  }

  // If we don't even have a name, can't do anything useful
  if (!guestName) return null;

  // For new Zomato bookings: we usually only have a name.
  // Mark needsManualEntry so door staff knows to look in District/Zomato app.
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
// SMS Forwarder app posts SMS as { from: "AD-ZOMATO-S", text: "Zomato Dining: ..." }
// to our webhook. This parser reads that text directly.
//
// Sample formats observed:
//   "Zomato Dining: Slot booked at 08:00PM, 28 Apr, for 10 people.
//    Customer name: Debangshu|Res:21568665 -ZOMATO"
//   "Zomato Dining: Booking cancelled. Res:21568665 -ZOMATO"
//   "Zomato Dining: Booking modified to 09:00PM, 28 Apr, for 12 people.
//    Res:21568665 -ZOMATO"
//
// Sender ID always ends with ZOMATO-S (CP, JK, JD, AD, JM... all telecom routes).
// We accept any sender containing ZOMATO and only act on "Zomato Dining:" body.
// ════════════════════════════════════════════════════════
function parseZomatoSMS({ from = '', text = '' }) {
  // Sender check: must contain ZOMATO (case-insensitive)
  if (!/ZOMATO/i.test(from)) return null;

  // Body check: must start with "Zomato Dining:" — ignores payment SMS, OTPs, etc.
  if (!/^\s*Zomato\s+Dining\s*:/i.test(text)) return null;

  // Extract reservation ID — required
  // Format: "Res:21568665" or "Res: 21568665"
  const idM = text.match(/Res[:\s]+(\d+)/i);
  if (!idM) return null;
  const externalId = String(idM[1]);

  // Detect message type
  let status = 'confirmed';
  if (/cancel/i.test(text)) status = 'cancelled';
  // "Booking modified" — treat as confirmed (overwrites previous)

  // For cancellations, ID alone is enough — return early
  if (status === 'cancelled') {
    return {
      source: 'zomato',
      externalId,
      status: 'cancelled',
      guestName: '',
      guestPhone: '',
      partySize: 0,
      bookingDate: '',
      arrivalTime: '',
      customerType: 'Regular',
      notes: '',
      raw: { from, body: text, channel: 'sms' }
    };
  }

  // Extract booking details for new/modified
  // Time: "at 08:00PM" or "to 09:00PM"
  const timeM = text.match(/(?:at|to)\s+(\d{1,2}:\d{2}\s*(?:AM|PM))/i);
  // Date: "28 Apr" — full year inferred from current date
  const dateM = text.match(/(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*)/i);
  // Party size: "for 10 people" or "for 10 pax" or "for 10 guests"
  const psM = text.match(/for\s+(\d+)\s*(?:people|pax|guests?|persons?)/i);
  // Customer name: "Customer name: Debangshu" — stops at | or end of line
  const nameM = text.match(/Customer\s*name[:\s]+([^|\n\r]+)/i);

  const guestName = (nameM && nameM[1] || '').trim();
  const partySize = parseInt(psM && psM[1] || '0', 10);

  // Build a date string the existing parser understands.
  // Zomato SMS sends "28 Apr" without a year — infer it: if the date has
  // already passed this year, it must mean next year.
  let dateTimeStr = '';
  if (dateM) {
    const dayMonth = dateM[1].trim(); // "28 Apr"
    const now = new Date();
    const currentYear = now.getFullYear();

    // Try current year first
    const candidate = new Date(`${dayMonth} ${currentYear} 00:00:00`);
    let inferredYear = currentYear;
    if (!isNaN(candidate.getTime())) {
      // If candidate is more than 1 day in the past, roll to next year
      const oneDayMs = 24 * 60 * 60 * 1000;
      if (candidate.getTime() < now.getTime() - oneDayMs) {
        inferredYear = currentYear + 1;
      }
    }
    dateTimeStr = `${dayMonth} ${inferredYear}`;
    if (timeM) dateTimeStr += ` ${timeM[1]}`;
  } else if (timeM) {
    dateTimeStr = timeM[1];
  }
  const { date, time } = parseIndianDateTime(dateTimeStr);

  // Phone is NOT in SMS — door staff looks up in Zomato/District app at arrival
  // We mark needsManualEntry only if critical fields missing
  const hasMinimumData = guestName && partySize && date;

  return {
    source: 'zomato',
    externalId,
    status,
    guestName: guestName || '(see Zomato app)',
    guestPhone: '', // Always empty — Zomato SMS doesn't include phone
    partySize: partySize || 0,
    bookingDate: date,
    arrivalTime: time,
    customerType: 'Regular',
    notes: 'Phone: see Zomato/District app',
    needsManualEntry: !hasMinimumData,
    raw: { from, body: text, channel: 'sms' }
  };
}

// ════════════════════════════════════════════════════════
// Try all parsers in order. Returns first match or null.
//
// SMS messages have { from, text } — no subject, no body field.
// Email messages have { from, subject, body }.
// We pass both shapes through; each parser checks what it needs.
// ════════════════════════════════════════════════════════
function tryAllParsers(msg) {
  // SMS path: if msg has `text` but no `body`, route to SMS parsers first
  if (msg.text && !msg.body) {
    return parseZomatoSMS({ from: msg.from || '', text: msg.text }) || null;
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
  htmlToText
};
