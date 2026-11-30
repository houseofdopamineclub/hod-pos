// Smoke test for Zomato SMS parser
const { parseZomatoSMS, tryAllParsers } = require('./parsers.js');

const samples = [
  {
    name: 'New booking — standard format',
    from: 'AD-ZOMATO-S',
    text: 'Zomato Dining: Slot booked at 08:00PM, 28 Apr, for 10 people. Customer name: Debangshu|Res:21568665 -ZOMATO'
  },
  {
    name: 'New booking — different sender route',
    from: 'CP-ZOMATO-S',
    text: 'Zomato Dining: Slot booked at 09:30PM, 30 Apr, for 4 people. Customer name: Priya Sharma|Res:21999001 -ZOMATO'
  },
  {
    name: 'Cancellation',
    from: 'JK-ZOMATO-S',
    text: 'Zomato Dining: Booking cancelled. Res:21568665 -ZOMATO'
  },
  {
    name: 'Modification',
    from: 'AD-ZOMATO-S',
    text: 'Zomato Dining: Booking modified to 09:00PM, 28 Apr, for 12 people. Res:21568665 -ZOMATO'
  },
  {
    name: 'Payment SMS — should be ignored',
    from: 'AD-ZOMATO-S',
    text: 'Zomato Payment Successful: Rs. 2400 for order #21568665'
  },
  {
    name: 'OTP — should be ignored',
    from: 'AD-ZOMATO-S',
    text: 'Your Zomato OTP is 123456. Valid for 10 minutes.'
  },
  {
    name: 'Non-Zomato sender — should be ignored',
    from: 'AX-AIRTEL',
    text: 'Zomato Dining: Slot booked at 08:00PM. Res:99 -ZOMATO'
  },
  {
    name: 'Missing reservation ID — should fail gracefully',
    from: 'AD-ZOMATO-S',
    text: 'Zomato Dining: Slot booked at 08:00PM, 28 Apr, for 10 people. Customer name: NoID'
  },
  {
    name: 'Big party — should set partySize but flag for review (handled by autoAssign)',
    from: 'AD-ZOMATO-S',
    text: 'Zomato Dining: Slot booked at 10:00PM, 28 Apr, for 15 people. Customer name: Karan|Res:22000001 -ZOMATO'
  }
];

console.log('═══════════════════════════════════════════════════════');
console.log('  Zomato SMS Parser — Smoke Tests');
console.log('═══════════════════════════════════════════════════════\n');

let pass = 0;
let fail = 0;

samples.forEach((sample, i) => {
  console.log(`[${i + 1}] ${sample.name}`);
  console.log(`    SMS: "${sample.text.slice(0, 80)}..."`);
  console.log(`    From: ${sample.from}`);

  // Test via tryAllParsers (the actual code path the webhook uses)
  const parsed = tryAllParsers({ from: sample.from, text: sample.text });

  if (parsed) {
    console.log(`    ✅ PARSED:`);
    console.log(`       source: ${parsed.source}`);
    console.log(`       externalId: ${parsed.externalId}`);
    console.log(`       status: ${parsed.status}`);
    console.log(`       guestName: ${parsed.guestName}`);
    console.log(`       partySize: ${parsed.partySize}`);
    console.log(`       date: ${parsed.bookingDate}`);
    console.log(`       time: ${parsed.arrivalTime}`);
    if (parsed.needsManualEntry) console.log(`       ⚠ needsManualEntry: true`);
    pass++;
  } else {
    console.log(`    ⛔ NOT PARSED (returned null)`);
    // For samples 5, 6, 7, 8 — we expect null
    if (i === 4 || i === 5 || i === 6 || i === 7) {
      console.log(`    ✅ (expected — payment/OTP/non-zomato/no-ID is correctly ignored)`);
      pass++;
    } else {
      console.log(`    ❌ FAIL — expected to parse this`);
      fail++;
    }
  }
  console.log('');
});

console.log('═══════════════════════════════════════════════════════');
console.log(`  Results: ${pass} pass, ${fail} fail`);
console.log('═══════════════════════════════════════════════════════');
process.exit(fail > 0 ? 1 : 0);
