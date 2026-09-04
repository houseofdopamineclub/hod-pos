// ════════════════════════════════════════════════════════
// HOD auto-assign table logic
// Rules (from prior architecture decisions):
//   • Best-fit (smallest table that fits party size)
//   • Dining + Rooftop only — skip Dance Floor
//   • VIP tables only for Prime customers OR parties of 7+
//   • Parties of 9+ → needsManualReview (no auto-assign)
//   • Prefer dining over rooftop when both fit
// ════════════════════════════════════════════════════════
const admin = require('firebase-admin');

// Mirror of _HOD_TABLES from index.html (dining + rooftop only).
// Keep this list in sync if floor layout changes.
const HOD_TABLES = {
  dining: {
    label: 'Dining',
    tables: [
      { id: 'FD1',  seats: 4 }, { id: 'FD2',  seats: 4 }, { id: 'FD3',  seats: 3 },
      { id: 'FD4',  seats: 6 }, { id: 'FD5',  seats: 4 }, { id: 'FD6',  seats: 6 },
      { id: 'FD7',  seats: 3 }, { id: 'FD8',  seats: 2 }, { id: 'FD9',  seats: 2 },
      { id: 'FD10', seats: 2 }, { id: 'FD11', seats: 2 },
      { id: 'FD12', seats: 4 }, { id: 'FD14', seats: 4 }, { id: 'FD15', seats: 4 },
      { id: 'FD16', seats: 3 }, { id: 'FD17', seats: 3 }, { id: 'FD18', seats: 3 },
      { id: 'SMK1', seats: 4 }, { id: 'SMK2', seats: 8 },
      { id: 'SMK4', seats: 2 }, { id: 'SMK5', seats: 2 },
      { id: 'SMK6', seats: 2 }, { id: 'SMK7', seats: 2 }, { id: 'SMK8', seats: 4 }
    ]
  },
  rooftop: {
    label: 'Rooftop',
    tables: [
      { id: 'T1',  seats: 2 }, { id: 'T2',  seats: 2 }, { id: 'T3',  seats: 2 },
      { id: 'T4',  seats: 4 }, { id: 'T5',  seats: 4 }, { id: 'T6',  seats: 4 },
      { id: 'T7',  seats: 4 },
      { id: 'T8',  seats: 5 }, { id: 'T9',  seats: 5 },
      { id: 'T10', seats: 6 }, { id: 'T11', seats: 6 },
      { id: 'TVIP1', seats: 6, vip: true }, { id: 'TVIP2', seats: 6, vip: true },
      { id: 'TVIP3', seats: 7, vip: true }, { id: 'TVIP4', seats: 7, vip: true },
      { id: 'TVIP5', seats: 6, vip: true }, { id: 'TVIP6', seats: 6, vip: true },
      { id: 'TVIP7', seats: 2, vip: true },
      { id: 'TEX1', seats: 2 }
    ]
  }
};

/**
 * @param {object} booking - aggregator booking with partySize, bookingDate, customerType
 * @returns {Promise<{needsManualReview:boolean, reason?:string, table?:object}>}
 */
async function autoAssignTable(booking) {
  const partySize = parseInt(booking.partySize || 0, 10);
  const date = booking.bookingDate;

  if (!partySize || !date) {
    return { needsManualReview: true, reason: 'Missing party size or date' };
  }

  // Manual review only for VERY large parties (10+) — needs floor manager attention
  // Lowered from 9 to 10 because 8-9 should still auto-assign to SMK2/TVIP tables.
  if (partySize >= 10) {
    return { needsManualReview: true, reason: `Party size ${partySize} (10+ requires manager assignment)` };
  }

  const isPrime = booking.customerType === 'Prime';
  // VIP tables eligible for: Prime customers, OR parties of 6+ (was 7+ — relaxed
  // because parties of 6 often book VIP and we have more VIPs than non-VIP large tables)
  const allowVip = isPrime || partySize >= 6;

  // Pull all non-cancelled reservations for that date
  const db = admin.firestore();
  const snap = await db.collection('tableReservations')
    .where('date', '==', date)
    .get();

  const bookedIds = new Set();
  snap.forEach(d => {
    const data = d.data();
    if (data.status !== 'cancelled' && data.tableId) bookedIds.add(data.tableId);
  });

  // Build candidate list — first pass: exact-fit (table.seats >= partySize)
  function buildCandidates(minSeatsAllowed) {
    const out = [];
    for (const floorKey of ['dining', 'rooftop']) {
      const fd = HOD_TABLES[floorKey];
      for (const tbl of fd.tables) {
        if (bookedIds.has(tbl.id)) continue;
        if (tbl.seats < minSeatsAllowed) continue;
        if (tbl.vip && !allowVip) continue;
        out.push({
          id: tbl.id,
          seats: tbl.seats,
          vip: !!tbl.vip,
          floor: floorKey,
          floorLabel: fd.label
        });
      }
    }
    return out;
  }

  let candidates = buildCandidates(partySize);

  // OVERFLOW FALLBACK: if no exact-fit tables AND party is 7-9, allow tables
  // that seat 1 less (e.g. fit 8 pax into 7-seat TVIP3, fit 9 into 8-seat SMK2).
  // This is what door staff would do manually anyway — squeeze one extra chair.
  // Only allow up to -1 from required size to avoid badly cramped seating.
  if (candidates.length === 0 && partySize >= 7) {
    candidates = buildCandidates(partySize - 1);
    if (candidates.length > 0) {
      console.log(`[autoAssign] Using overflow seating: party of ${partySize} into ${candidates[0].seats}-seat table (one extra chair)`);
    }
  }

  if (candidates.length === 0) {
    return { needsManualReview: true, reason: `No table available for ${partySize} pax on ${date}` };
  }

  // Sort: best-fit (smallest seats first), prefer dining, VIP only when sensible
  candidates.sort((a, b) => {
    // For Prime customers booking 4+: prefer VIP
    if (isPrime && partySize >= 4) {
      if (a.vip !== b.vip) return a.vip ? -1 : 1;
    } else {
      // Otherwise: non-VIP first (save VIPs for who actually wants them)
      if (a.vip !== b.vip) return a.vip ? 1 : -1;
    }
    // Smallest fit wins (best-fit)
    if (a.seats !== b.seats) return a.seats - b.seats;
    // Prefer dining over rooftop (more central, easier service)
    if (a.floor !== b.floor) return a.floor === 'dining' ? -1 : 1;
    return 0;
  });

  return { needsManualReview: false, table: candidates[0] };
}

module.exports = { autoAssignTable, HOD_TABLES };
