const admin = require("firebase-admin");
admin.initializeApp({ projectId: "hod-tickets" });
const db = admin.firestore();

(async () => {
  const snap = await db.collection("events").get();
  console.log(`📊 Found ${snap.size} event docs total.\n`);
  let added = 0, skipped = 0, noSource = 0;

  for (const doc of snap.docs) {
    const d = doc.data();
    const title = d.title || d.name || "(no title)";
    if (d.date && /^\d{4}-\d{2}-\d{2}$/.test(d.date)) {
      console.log(`✅ SKIP  ${doc.id} — "${title}" already has date=${d.date}`);
      skipped++;
      continue;
    }
    const src = d.lastStockResetDate || d.eventDate || d.whenDate || d.scheduledOn;
    if (!src || !/^\d{4}-\d{2}-\d{2}/.test(String(src))) {
      console.log(`⚠️  NO-SRC ${doc.id} — "${title}" — no usable date field, MANUAL FIX NEEDED`);
      noSource++;
      continue;
    }
    const dateStr = String(src).slice(0, 10);
    await doc.ref.update({ date: dateStr });
    console.log(`➕ ADD   ${doc.id} — "${title}" → date=${dateStr}`);
    added++;
  }

  console.log(`\n━━━━━━━━━━━━━━━━━━━━━━`);
  console.log(`✅ ADDED:    ${added}`);
  console.log(`⏭  SKIPPED:  ${skipped} (already had date)`);
  console.log(`⚠️  MANUAL:   ${noSource} (need you to add date by hand)`);
  process.exit(0);
})().catch((e) => { console.error("❌ ERROR:", e); process.exit(1); });
