/**
 * House of Dopamine (HOD) — Firebase Firestore Seed Data
 * -------------------------------------------------------
 * Seeds two collections:
 *   1. posBotKnowledge  (30 FAQ entries)
 *   2. posBotMenu       (8 menu categories, no items)
 * Events are already populated in Firestore — skipped here.
 *
 * Run:  node seed-data.js
 */

const admin = require("firebase-admin");

// ── Firebase Admin SDK init ────────────────────────────────────────
admin.initializeApp();

const db = admin.firestore();

// ═══════════════════════════════════════════════════════════════════
// 1. KNOWLEDGE BASE  (posBotKnowledge) — 30 entries
// ═══════════════════════════════════════════════════════════════════
const knowledgeBase = [
  // ── 1. Opening hours ──
  {
    question: "What are your opening hours?",
    answer:
      "House of Dopamine opens at 7 PM daily, all 7 days a week including Monday and Tuesday. We close at 1:00 AM. Last entry is at 1:30 AM. Table dining and rooftop are available from 12 PM noon. Events and DJ nights start at 7 PM. The rooftop may run later on weekends.",
    tags: ["timing", "hours", "general"],
  },

  // ── 2. Location ──
  {
    question: "Where is House of Dopamine located?",
    answer:
      "House of Dopamine is located at 36, 4th B Cross, 5th Block, Koramangala, Bengaluru — 560095. We are in Koramangala only, near Forum Mall.",
    tags: ["location", "address", "general"],
  },

  // ── 3. Weekday cover prices ──
  {
    question: "What are the cover charges on weekdays?",
    answer:
      "Monday to Thursday: Stag ₹500, Couple ₹999, Ladies FREE. All cover charges are 100% redeemable on food and beverages.",
    tags: ["entry", "pricing", "cover", "weekday"],
  },

  // ── 4. Weekend cover prices ──
  {
    question: "What are the cover charges on weekends?",
    answer:
      "Friday, Saturday, and Sunday: Stag ₹999, Couple ₹1499, Ladies FREE. All cover charges are 100% redeemable on food and beverages.",
    tags: ["entry", "pricing", "cover", "weekend"],
  },

  // ── 5. Ladies entry rules ──
  {
    question: "Is entry free for ladies?",
    answer:
      "Yes, ladies entry is always FREE at House of Dopamine — on both weekdays and weekends. There is no cover charge for ladies any day of the week.",
    tags: ["entry", "pricing", "ladies", "policy"],
  },

  // ── 6. Guestlist rules ──
  {
    question: "What are the guestlist rules?",
    answer:
      "After 9 PM any day, the free guestlist closes and couples must pay the full cover charge. On weekends (Friday, Saturday, Sunday), stags cannot use the guestlist at all and must buy a paid ticket for entry.",
    tags: ["entry", "guestlist", "policy", "timing"],
  },

  // ── 7. Table booking info ──
  {
    question: "How do I book a table?",
    answer:
      "You can book a table by visiting our website hodclub.in or by calling our helpdesk at +91 96864 44906. Table bookings are cancellable up to 4 hours before your reservation time.",
    tags: ["reservation", "table", "booking"],
  },

  // ── 8. Dress code ──
  {
    question: "What is the dress code?",
    answer:
      "Smart casuals. Men: no shorts, sportswear, slippers, or beachwear after 9 PM. Sneakers are OK. Ladies: anything stylish, no athleisure. Management reserves the right to deny entry based on attire.",
    tags: ["dress-code", "entry", "policy"],
  },

  // ── 9. Age limit ──
  {
    question: "What is the age limit for entry?",
    answer:
      "The minimum age for entry is 21+ with a valid original government photo ID. College IDs, photocopies, and digital copies are not accepted. No exceptions.",
    tags: ["age-limit", "entry", "policy"],
  },

  // ── 10. ID requirements ──
  {
    question: "What IDs are accepted at the door?",
    answer:
      "We accept original government-issued photo IDs only: Aadhaar Card, Driving License, Passport, or Voter ID. College IDs, photocopies, and digital copies are NOT accepted.",
    tags: ["id", "entry", "policy"],
  },

  // ── 11. Parking ──
  {
    question: "Is parking available?",
    answer:
      "Yes, valet parking is available at ₹100 per car at the front gate.",
    tags: ["parking", "facilities", "general"],
  },

  // ── 12. Payment methods ──
  {
    question: "What payment methods do you accept?",
    answer:
      "We accept all major credit and debit cards, UPI, and cash. Online payments are also accepted via Razorpay on hodclub.in. A 5% service charge is added to all bills.",
    tags: ["payment", "billing", "general"],
  },

  // ── 13. Rooftop hours ──
  {
    question: "What are the rooftop hours?",
    answer:
      "The rooftop is available from 12 PM noon for table dining. Events and DJ nights start at 7 PM. The rooftop may run later on weekends. House of Dopamine has three floors: Ground Floor, First Floor, and Rooftop.",
    tags: ["rooftop", "timing", "hours", "facilities"],
  },

  // ── 14. Corporate / private events ──
  {
    question: "Do you host corporate or private events?",
    answer:
      "Yes, corporate and private events are available at House of Dopamine. To enquire, call +91 96864 44906.",
    tags: ["corporate", "private-events", "events", "booking"],
  },

  // ── 15. Cancellation policy ──
  {
    question: "What is the cancellation and refund policy?",
    answer:
      "Table bookings can be cancelled up to 4 hours before the reservation time. Cover charges paid at the door are non-refundable. For event cancellations initiated by the venue, refunds are processed within 5–7 business days.",
    tags: ["cancellation", "refund", "policy"],
  },

  // ── 16. Entry redemption ──
  {
    question: "Is the cover charge redeemable?",
    answer:
      "Yes, 100% of the cover charge is redeemable on food and beverages for all ticket types — stag, couple, and ladies (where applicable).",
    tags: ["entry", "pricing", "cover", "redemption"],
  },

  // ── 17. Lost & found ──
  {
    question: "I lost something at the venue. What do I do?",
    answer:
      "If you lost an item at House of Dopamine, contact our helpdesk at +91 96864 44906 as soon as possible. Unclaimed items are held for 30 days, after which they are donated to charity. Phones and wallets are kept in a secure locker.",
    tags: ["lost-and-found", "facilities", "general"],
  },

  // ── 18. Accessibility ──
  {
    question: "Is the venue wheelchair accessible?",
    answer:
      "House of Dopamine has three floors: Ground Floor, First Floor, and Rooftop. Please call ahead at +91 96864 44906 so our team can assist guests with accessibility needs regarding entry, elevator access, and seating arrangements.",
    tags: ["accessibility", "facilities", "general"],
  },

  // ── 19. Pet policy ──
  {
    question: "Do you allow pets?",
    answer:
      "No, pets are not allowed inside House of Dopamine, with the exception of registered service animals. Please inform us in advance if you will be bringing a service animal.",
    tags: ["pet-policy", "policy", "general"],
  },

  // ── 20. Peak hours ──
  {
    question: "What are the peak hours?",
    answer:
      "Peak hours at House of Dopamine are typically from 9 PM onwards, especially on weekends. The free guestlist closes after 9 PM, so we recommend arriving early. Events and DJ nights start at 7 PM daily.",
    tags: ["timing", "peak-hours", "general"],
  },

  // ── 21. Bottle service ──
  {
    question: "Do you offer bottle service?",
    answer:
      "Yes, bottle service is available at House of Dopamine. For VIP packages and bottle service enquiries, contact our helpdesk at +91 96864 44906 or make a reservation via hodclub.in.",
    tags: ["vip", "bottle-service", "pricing", "reservation"],
  },

  // ── 22. Smoking area ──
  {
    question: "Is smoking allowed inside?",
    answer:
      "Smoking is permitted only in designated outdoor areas. It is strictly prohibited on the main dance floor and indoor seating areas. E-cigarettes and vapes follow the same rule. The rooftop may have designated smoking zones.",
    tags: ["smoking", "policy", "etiquette"],
  },

  // ── 23. Group bookings ──
  {
    question: "Can I make a group booking?",
    answer:
      "Yes, group bookings are welcome at House of Dopamine. For large groups, contact our helpdesk at +91 96864 44906 or book via hodclub.in to arrange tables and ensure smooth entry.",
    tags: ["reservation", "group", "booking"],
  },

  // ── 24. Birthday packages ──
  {
    question: "Do you offer birthday packages?",
    answer:
      "Yes, we love hosting birthday celebrations at House of Dopamine! For birthday packages and arrangements, contact our helpdesk at +91 96864 44906 or make a reservation via hodclub.in.",
    tags: ["birthday", "private-events", "booking", "events"],
  },

  // ── 25. First-timer guide ──
  {
    question: "What should a first-timer know before visiting?",
    answer:
      "First-timers should know: arrive before 9 PM for guestlist benefits, carry a valid original government photo ID (21+), dress in smart casuals (no shorts/slippers for men after 9 PM), valet parking is ₹100 at the front gate, all cover charges are 100% redeemable on F&B, and the only phone number you need is +91 96864 44906.",
    tags: ["first-timer", "general", "guide"],
  },

  // ── 26. What to bring ──
  {
    question: "What should I bring to the venue?",
    answer:
      "Bring a valid original government photo ID (Aadhaar, Driving License, Passport, or Voter ID). College IDs, photocopies, and digital copies are not accepted. Carry a payment method — we accept cards, UPI, and cash. A 5% service charge applies to all bills.",
    tags: ["entry", "id", "what-to-bring", "general"],
  },

  // ── 27. Etiquette / rules ──
  {
    question: "What are the house rules and etiquette?",
    answer:
      "House rules at HOD: 21+ with original government ID only, smart casual dress code (no shorts/sportswear/slippers for men after 9 PM), no smoking indoors (designated outdoor areas only), respect fellow guests and staff, re-entry may be allowed with a stamp (check at the door), and management reserves the right to deny entry or ask guests to leave for inappropriate behaviour.",
    tags: ["etiquette", "rules", "policy", "general"],
  },

  // ── 28. Rain / monsoon policy ──
  {
    question: "What happens during rain or monsoon?",
    answer:
      "House of Dopamine has three floors: Ground Floor, First Floor, and Rooftop. During rain or monsoon, the rooftop may be partially or fully closed for safety reasons. Indoor floors remain fully operational. Check with our helpdesk at +91 96864 44906 for real-time updates on rooftop availability during bad weather.",
    tags: ["weather", "rain", "monsoon", "policy", "rooftop"],
  },

  // ── 29. Weekday vs weekend difference ──
  {
    question: "What is the difference between weekday and weekend?",
    answer:
      "Weekdays (Mon–Thu): Stag ₹500, Couple ₹999, Ladies FREE. Weekends (Fri–Sun): Stag ₹999, Couple ₹1499, Ladies FREE. On weekends, stags cannot use the guestlist and must buy a paid ticket. After 9 PM any day, free guestlist closes and couples pay full cover. The rooftop may run later on weekends. All other venue policies remain the same.",
    tags: ["weekday", "weekend", "pricing", "general"],
  },

  // ── 30. Helpdesk contact ──
  {
    question: "How do I contact House of Dopamine?",
    answer:
      "Helpdesk Phone: +91 96864 44906 (for all enquiries). Website: hodclub.in. Instagram: @hodclub. This is the only phone number for everything — reservations, corporate events, lost & found, and general enquiries.",
    tags: ["contact", "helpdesk", "general"],
  },
];

// ═══════════════════════════════════════════════════════════════════
// 2. MENU CATEGORIES  (posBotMenu) — 8 categories, no items
// ═══════════════════════════════════════════════════════════════════
const menuCategories = [
  { category: "Cocktails", price: "TBD" },
  { category: "Mocktails", price: "TBD" },
  { category: "Beer", price: "TBD" },
  { category: "Whisky", price: "TBD" },
  { category: "Vodka", price: "TBD" },
  { category: "Starters", price: "TBD" },
  { category: "Mains", price: "TBD" },
  { category: "Desserts", price: "TBD" },
];

// ═══════════════════════════════════════════════════════════════════
// 3. EVENTS — SKIPPED (already populated in Firestore)
// ═══════════════════════════════════════════════════════════════════
async function seedEvents() {
  // Events are already populated in Firestore — no seeding needed.
  console.log("     → Skipped (events already in Firestore).");
}

// ═══════════════════════════════════════════════════════════════════
// HELPER — clear existing docs in a collection
// ═══════════════════════════════════════════════════════════════════
async function clearCollection(collectionName) {
  const snapshot = await db.collection(collectionName).get();
  const batch = db.batch();
  snapshot.docs.forEach((doc) => batch.delete(doc.ref));
  await batch.commit();
  console.log(`  Cleared ${snapshot.size} existing docs from "${collectionName}"`);
}

// ═══════════════════════════════════════════════════════════════════
// SEED FUNCTIONS
// ═══════════════════════════════════════════════════════════════════

async function seedKnowledgeBase() {
  console.log("📚  Seeding posBotKnowledge...");
  await clearCollection("posBotKnowledge");
  const batch = db.batch();
  knowledgeBase.forEach((entry, idx) => {
    const docRef = db.collection("posBotKnowledge").doc(`faq_${String(idx + 1).padStart(3, "0")}`);
    batch.set(docRef, {
      ...entry,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });
  await batch.commit();
  console.log(`     → ${knowledgeBase.length} FAQ entries written.`);
}

async function seedMenuCategories() {
  console.log("🍸  Seeding posBotMenu...");
  await clearCollection("posBotMenu");
  const batch = db.batch();
  menuCategories.forEach((cat, idx) => {
    const docRef = db.collection("posBotMenu").doc(`cat_${String(idx + 1).padStart(3, "0")}`);
    batch.set(docRef, {
      ...cat,
      currency: "INR",
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });
  await batch.commit();
  console.log(`     → ${menuCategories.length} menu categories written.`);
}

// ═══════════════════════════════════════════════════════════════════
// MAIN SEED FUNCTION
// ═══════════════════════════════════════════════════════════════════
async function main() {
  console.log("\n🏠  House of Dopamine (HOD) — Firestore Seed Script\n");

  await seedKnowledgeBase();
  await seedMenuCategories();
  await seedEvents();

  // ── Summary ──
  console.log("\n✅  Seed complete!\n");
  console.log("═══════════════════════════════════════════");
  console.log(`  posBotKnowledge : ${knowledgeBase.length} entries`);
  console.log(`  posBotMenu      : ${menuCategories.length} categories`);
  console.log(`  events          : SKIPPED (already in Firestore)`);
  console.log("═══════════════════════════════════════════\n");

  process.exit(0);
}

// Run
main().catch((err) => {
  console.error("\n❌  Seed failed:\n", err);
  process.exit(1);
});
